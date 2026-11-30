from __future__ import annotations

import json
import threading
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer

from fastapi.testclient import TestClient

from backend.clock import ManualClock
from backend.config import Settings
from backend.database import KVDatabase
from backend.main import create_app


class _FakeUpstashHandler(BaseHTTPRequestHandler):
    store: dict[str, str] = {}

    def log_message(self, format: str, *args) -> None:  # pragma: no cover
        return None

    def do_POST(self) -> None:
        auth = self.headers.get("Authorization", "")
        if auth != "Bearer test-kv-token":
            self.send_response(401)
            self.end_headers()
            self.wfile.write(b'{"error":"unauthorized"}')
            return
        length = int(self.headers.get("Content-Length", "0"))
        cmd = json.loads(self.rfile.read(length).decode("utf-8"))
        op = str(cmd[0]).upper()
        result: object = None
        if op == "SET":
            key, val = str(cmd[1]), str(cmd[2])
            nx = "NX" in [str(x).upper() for x in cmd[3:]]
            if nx and key in self.store:
                result = None
            else:
                self.store[key] = val
                result = "OK"
        elif op == "GET":
            result = self.store.get(str(cmd[1]))
        elif op == "DEL":
            existed = str(cmd[1]) in self.store
            self.store.pop(str(cmd[1]), None)
            result = 1 if existed else 0
        elif op == "SCAN":
            prefix = str(cmd[3]).rstrip("*")
            keys = [k for k in self.store if k.startswith(prefix)]
            result = ["0", keys]
        body = json.dumps({"result": result}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)


def test_vercel_resolved_db_path_preserves_docker_and_local(monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    assert Settings(zubaan_db_path="./data/zubaan.db").resolved_db_path() == "./data/zubaan.db"
    assert Settings(zubaan_db_path="/data/zubaan.db").resolved_db_path() == "/data/zubaan.db"

    monkeypatch.setenv("VERCEL", "1")
    assert Settings(zubaan_db_path="./data/zubaan.db").resolved_db_path() == "/tmp/zubaan.db"
    assert Settings(zubaan_db_path="/data/zubaan.db").resolved_db_path() == "/data/zubaan.db"


def test_vercel_tmp_ephemeral_health_disclosure(monkeypatch, tmp_path):
    monkeypatch.setenv("VERCEL", "1")
    app = create_app(settings=Settings(zubaan_db_path=str(tmp_path / "zubaan.db"), gemini_api_key=""))
    # Simulate /tmp path check via direct Vercel /tmp default
    monkeypatch.setenv("ZUBAAN_DB_PATH", "/tmp/zubaan_test_ephemeral.db")
    vercel_app = create_app(settings=Settings(zubaan_db_path="/tmp/zubaan_test_ephemeral.db", gemini_api_key=""))
    with TestClient(vercel_app) as client:
        r = client.get("/api/health")
        assert r.status_code == 200
        body = r.json()
        assert body["storage_mode"] == "vercel_tmp_ephemeral"
        assert body["shared_state_persistent"] is False
    assert app is not None


def test_kv_database_round_trip_and_ttl():
    _FakeUpstashHandler.store.clear()
    server = HTTPServer(("127.0.0.1", 0), _FakeUpstashHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        clk = ManualClock()
        url = f"http://127.0.0.1:{port}"
        kv = KVDatabase(url, "test-kv-token", clock=clk, ttl_days=7)

        app = create_app(
            settings=Settings(
                gemini_api_key="",
                kv_rest_api_url=url,
                kv_rest_api_token="test-kv-token",
            ),
            clock=clk,
            db=kv,
        )
        with TestClient(app) as client:
            health = client.get("/api/health").json()
            assert health["storage_mode"] == "redis_rest_persistent"
            assert health["shared_state_persistent"] is True

            created = client.post(
                "/api/agreements",
                json={"role": "worker", "language": "hi", "consent_accepted": True},
            )
            assert created.status_code == 200
            code = created.json()["code"]
            worker_token = created.json()["role_token"]

            joined = client.post(
                "/api/agreements/join",
                json={"code": code, "role": "employer", "language": "en", "consent_accepted": True},
            )
            assert joined.status_code == 200
            employer_token = joined.json()["role_token"]

            assert (
                client.post(
                    f"/api/agreements/{code}/freedom-check",
                    headers={"Authorization": f"Bearer {worker_token}"},
                    json={"status": "free"},
                ).status_code
                == 200
            )
            assert (
                client.post(
                    f"/api/agreements/{code}/freedom-check",
                    headers={"Authorization": f"Bearer {employer_token}"},
                    json={"status": "free"},
                ).status_code
                == 200
            )

            add_res = client.post(
                f"/api/agreements/{code}/additional-terms",
                headers={"Authorization": f"Bearer {worker_token}"},
                json={"text": "1 month Diwali bonus", "explicit_confirmed": True},
            )
            assert add_res.status_code == 200

            # Pre-disclosure privacy preserved across KV storage before both finish
            state_emp_before = client.get(
                f"/api/agreements/{code}/state",
                headers={"Authorization": f"Bearer {employer_token}"},
            )
            assert state_emp_before.status_code == 200
            assert state_emp_before.json()["disclosure_allowed"] is False
            assert state_emp_before.json()["my_additional_terms"] == []
            assert state_emp_before.json()["comparison_additional_terms"] is None

            # Both complete -> additional term disclosed
            assert (
                client.post(
                    f"/api/agreements/{code}/complete-collection",
                    headers={"Authorization": f"Bearer {worker_token}"},
                ).status_code
                == 200
            )
            assert (
                client.post(
                    f"/api/agreements/{code}/complete-collection",
                    headers={"Authorization": f"Bearer {employer_token}"},
                ).status_code
                == 200
            )
            state_emp_after = client.get(
                f"/api/agreements/{code}/state",
                headers={"Authorization": f"Bearer {employer_token}"},
            )
            assert state_emp_after.status_code == 200
            assert state_emp_after.json()["disclosure_allowed"] is True
            assert len(state_emp_after.json()["comparison_additional_terms"]) == 1
            assert health["storage_mode"] == "redis_rest_persistent"
            assert client.get("/api/health").json()["active_agreements"] == 1

            clk.advance(days=8)
            expired = client.get(
                f"/api/agreements/{code}/state",
                headers={"Authorization": f"Bearer {worker_token}"},
            )
            assert expired.status_code == 404
            assert client.get("/api/health").json()["active_agreements"] == 0
    finally:
        server.shutdown()
        server.server_close()
