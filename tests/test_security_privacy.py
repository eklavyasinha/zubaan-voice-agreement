from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from backend.clock import ManualClock
from backend.config import Settings
from backend.database import Database
from backend.main import create_app


def _make_test_env(tmp_path):
    clock = ManualClock(datetime(2026, 11, 1, 10, 0, 0, tzinfo=timezone.utc))
    db_path = str(tmp_path / "test_zubaan.db")
    settings = Settings(
        gemini_api_key="",
        zubaan_db_path=db_path,
        zubaan_ttl_days=7,
        zubaan_join_rate_limit_per_minute=5,
        zubaan_static_dir=str(tmp_path / "no_static"),
    )
    db = Database(db_path, clock=clock, ttl_days=7)
    app = create_app(settings=settings, clock=clock, db=db)
    client = TestClient(app)
    return client, clock, db, db_path


def test_consent_required_before_create_or_join(tmp_path):
    client, _, db, _ = _make_test_env(tmp_path)
    res = client.post("/api/agreements", json={"role": "worker", "language": "hi", "consent_accepted": False})
    assert res.status_code == 400
    assert db.count_agreements() == 0

    ok = client.post("/api/agreements", json={"role": "worker", "language": "hi", "consent_accepted": True})
    assert ok.status_code == 200
    code = ok.json()["code"]

    bad_join = client.post("/api/agreements/join", json={"code": code, "role": "employer", "language": "en", "consent_accepted": False})
    assert bad_join.status_code == 400


def test_role_tokens_hashed_role_ownership_and_no_double_claim(tmp_path):
    client, _, db, db_path = _make_test_env(tmp_path)
    w_res = client.post("/api/agreements", json={"role": "worker", "language": "hi", "consent_accepted": True}).json()
    code = w_res["code"]
    w_token = w_res["role_token"]

    # Raw token is NOT stored in SQLite
    conn = sqlite3.connect(db_path)
    row = conn.execute("SELECT worker_token_hash FROM agreements WHERE code = ?", (code,)).fetchone()
    conn.close()
    assert row is not None
    assert row[0] != w_token
    assert len(row[0]) == 64

    # Cannot claim worker role a second time
    dup = client.post("/api/agreements/join", json={"code": code, "role": "worker", "language": "en", "consent_accepted": True})
    assert dup.status_code == 409

    # Joining code alone cannot access state
    unauth = client.get(f"/api/agreements/{code}/state")
    assert unauth.status_code == 401

    wrong_tok = client.get(f"/api/agreements/{code}/state", headers={"Authorization": "Bearer wrong-token"})
    assert wrong_tok.status_code == 403


def test_disclosure_restriction_before_both_complete(tmp_path):
    client, _, _, _ = _make_test_env(tmp_path)
    w_res = client.post("/api/agreements", json={"role": "worker", "language": "hi", "consent_accepted": True}).json()
    code = w_res["code"]
    w_tok = w_res["role_token"]

    e_res = client.post("/api/agreements/join", json={"code": code, "role": "employer", "language": "en", "consent_accepted": True}).json()
    e_tok = e_res["role_token"]

    client.post(f"/api/agreements/{code}/freedom-check", json={"status": "free"}, headers={"Authorization": f"Bearer {w_tok}"})
    client.post(f"/api/agreements/{code}/freedom-check", json={"status": "free"}, headers={"Authorization": f"Bearer {e_tok}"})

    # Worker submits salary and completes collection; employer has NOT completed yet
    client.post(
        f"/api/agreements/{code}/terms",
        json={
            "term_key": "salary",
            "status": "concrete",
            "value": {"amount_inr": 14000, "explicit_zero": False},
            "explicit_confirmed": True,
        },
        headers={"Authorization": f"Bearer {w_tok}"},
    )
    client.post(f"/api/agreements/{code}/complete-collection", headers={"Authorization": f"Bearer {w_tok}"})

    # Employer inspects state: MUST NOT see worker's salary or comparison or summary!
    e_state = client.get(f"/api/agreements/{code}/state", headers={"Authorization": f"Bearer {e_tok}"}).json()
    assert e_state["disclosure_allowed"] is False
    assert e_state["comparison_terms"] is None
    assert e_state["summary_available"] is False
    assert e_state["other_completed"] is True

    # Worker inspects state: also MUST NOT see comparison/summary until employer finishes!
    w_state = client.get(f"/api/agreements/{code}/state", headers={"Authorization": f"Bearer {w_tok}"}).json()
    assert w_state["disclosure_allowed"] is False
    assert w_state["summary_available"] is False


def test_seven_day_expiration_and_generic_error(tmp_path):
    client, clock, db, _ = _make_test_env(tmp_path)
    w_res = client.post("/api/agreements", json={"role": "worker", "language": "en", "consent_accepted": True}).json()
    code = w_res["code"]
    w_tok = w_res["role_token"]

    # Wrong code error message
    wrong = client.post("/api/agreements/join", json={"code": "999999", "role": "employer", "language": "en", "consent_accepted": True})
    assert wrong.status_code == 404

    # Advance clock past 7 days -> lazy expiry triggers and deletes record
    clock.advance(days=7, seconds=1)
    expired_join = client.post("/api/agreements/join", json={"code": code, "role": "employer", "language": "en", "consent_accepted": True})
    assert expired_join.status_code == 404
    assert expired_join.json()["detail"] == wrong.json()["detail"]
    assert db.count_agreements() == 0

    state_after = client.get(f"/api/agreements/{code}/state", headers={"Authorization": f"Bearer {w_tok}"})
    assert state_after.status_code == 404


def test_deletion_requires_confirmation_and_wipes_completely(tmp_path):
    client, _, db, db_path = _make_test_env(tmp_path)
    w_res = client.post("/api/agreements", json={"role": "worker", "language": "en", "consent_accepted": True}).json()
    code = w_res["code"]
    w_tok = w_res["role_token"]

    # Without confirm_delete=True -> rejected
    no_conf = client.request("DELETE", f"/api/agreements/{code}", json={"confirm_delete": False}, headers={"Authorization": f"Bearer {w_tok}"})
    assert no_conf.status_code == 400
    assert db.count_agreements() == 1

    # With confirm_delete=True -> completely wiped (including cascaded term rows)
    ok_del = client.request("DELETE", f"/api/agreements/{code}", json={"confirm_delete": True}, headers={"Authorization": f"Bearer {w_tok}"})
    assert ok_del.status_code == 200
    assert db.count_agreements() == 0
    conn = sqlite3.connect(db_path)
    term_rows = conn.execute("SELECT COUNT(*) FROM agreement_terms WHERE agreement_code = ?", (code,)).fetchone()[0]
    conn.close()
    assert term_rows == 0


def test_join_rate_limiting(tmp_path):
    client, clock, _, _ = _make_test_env(tmp_path)
    for _ in range(5):
        r = client.post("/api/agreements/join", json={"code": "111111", "role": "employer", "language": "en", "consent_accepted": True})
        assert r.status_code == 404

    # 6th attempt within 1 minute -> 429
    r6 = client.post("/api/agreements/join", json={"code": "111111", "role": "employer", "language": "en", "consent_accepted": True})
    assert r6.status_code == 429

    # Advance 61 seconds -> allowed again
    clock.advance(seconds=61)
    r7 = client.post("/api/agreements/join", json={"code": "111111", "role": "employer", "language": "en", "consent_accepted": True})
    assert r7.status_code == 404
