from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.clock import Clock, SystemClock
from backend.models import FreedomStatus, Language, Role, TERM_KEYS, TermKey
from backend.security import generate_joining_code, generate_role_token, hash_token, verify_token
from backend.state_machine import AdditionalTermRecord, TermRecord


@dataclass
class AgreementRow:
    code: str
    created_at: datetime
    expires_at: datetime
    worker_token_hash: str | None
    employer_token_hash: str | None
    worker_language: Language
    employer_language: Language
    worker_consent_at: str | None
    employer_consent_at: str | None
    worker_freedom: FreedomStatus
    employer_freedom: FreedomStatus
    worker_completed: bool
    employer_completed: bool
    ended_early: bool
    ended_by: Role | None
    is_demo: bool
    terms: dict[TermKey, TermRecord]
    additional_terms: list[AdditionalTermRecord]


class Database:
    """Thread-safe SQLite repository storing ONLY structured terms, consent, and state."""

    def __init__(self, db_path: str, clock: Clock | None = None, ttl_days: int = 7) -> None:
        self.db_path = db_path
        self.clock: Clock = clock or SystemClock()
        self.ttl_days = ttl_days
        self._lock = threading.RLock()
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._persistent_mem_conn: sqlite3.Connection | None = (
            sqlite3.connect(":memory:", timeout=15.0, check_same_thread=False) if db_path == ":memory:" else None
        )
        self.init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            if self._persistent_mem_conn is not None:
                conn = self._persistent_mem_conn
            else:
                conn = sqlite3.connect(self.db_path, timeout=15.0, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA busy_timeout = 10000")
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                if self._persistent_mem_conn is None:
                    conn.close()

    def close(self) -> None:
        with self._lock:
            if self._persistent_mem_conn is not None:
                self._persistent_mem_conn.close()
                self._persistent_mem_conn = None

    def init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS agreements (
                    code TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    worker_token_hash TEXT,
                    employer_token_hash TEXT,
                    worker_language TEXT NOT NULL DEFAULT 'hi',
                    employer_language TEXT NOT NULL DEFAULT 'en',
                    worker_consent_at TEXT,
                    employer_consent_at TEXT,
                    worker_freedom TEXT NOT NULL DEFAULT 'pending',
                    employer_freedom TEXT NOT NULL DEFAULT 'pending',
                    worker_completed INTEGER NOT NULL DEFAULT 0,
                    employer_completed INTEGER NOT NULL DEFAULT 0,
                    ended_early INTEGER NOT NULL DEFAULT 0,
                    ended_by TEXT,
                    is_demo INTEGER NOT NULL DEFAULT 0,
                    additional_terms_json TEXT NOT NULL DEFAULT '[]'
                );

                CREATE TABLE IF NOT EXISTS agreement_terms (
                    agreement_code TEXT NOT NULL,
                    term_key TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    PRIMARY KEY (agreement_code, term_key),
                    FOREIGN KEY (agreement_code) REFERENCES agreements(code) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_agreements_expires_at ON agreements(expires_at);
                """
            )
            cols = {
                r["name"]
                for r in conn.execute("PRAGMA table_info(agreements)").fetchall()
            }
            if "additional_terms_json" not in cols:
                conn.execute(
                    "ALTER TABLE agreements ADD COLUMN additional_terms_json TEXT NOT NULL DEFAULT '[]'"
                )

    def purge_expired(self) -> int:
        """Delete all agreements past their 7-day TTL using the injectable clock."""
        now_iso = self.clock.now().isoformat()
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM agreements WHERE expires_at <= ?", (now_iso,))
            return cur.rowcount

    def _row_to_agreement(self, conn: sqlite3.Connection, row: sqlite3.Row) -> AgreementRow:
        term_rows = conn.execute(
            "SELECT term_key, payload_json FROM agreement_terms WHERE agreement_code = ?",
            (row["code"],),
        ).fetchall()
        terms: dict[TermKey, TermRecord] = {}
        for tr in term_rows:
            t_key: TermKey = tr["term_key"]
            terms[t_key] = TermRecord.from_dict(json.loads(tr["payload_json"]))
        for key in TERM_KEYS:
            k: TermKey = key  # type: ignore[assignment]
            if k not in terms:
                terms[k] = TermRecord(term_key=k)

        raw_add = row["additional_terms_json"] if "additional_terms_json" in row.keys() and row["additional_terms_json"] else "[]"
        additional_terms = [AdditionalTermRecord.from_dict(item) for item in json.loads(raw_add)]

        return AgreementRow(
            code=row["code"],
            created_at=datetime.fromisoformat(row["created_at"]),
            expires_at=datetime.fromisoformat(row["expires_at"]),
            worker_token_hash=row["worker_token_hash"],
            employer_token_hash=row["employer_token_hash"],
            worker_language=row["worker_language"],
            employer_language=row["employer_language"],
            worker_consent_at=row["worker_consent_at"],
            employer_consent_at=row["employer_consent_at"],
            worker_freedom=row["worker_freedom"],
            employer_freedom=row["employer_freedom"],
            worker_completed=bool(row["worker_completed"]),
            employer_completed=bool(row["employer_completed"]),
            ended_early=bool(row["ended_early"]),
            ended_by=row["ended_by"],
            is_demo=bool(row["is_demo"]),
            terms=terms,
            additional_terms=additional_terms,
        )

    def create_agreement(
        self,
        role: Role,
        language: Language,
        *,
        is_demo: bool = False,
    ) -> tuple[AgreementRow, str]:
        self.purge_expired()
        now = self.clock.now()
        expires = now + timedelta(days=self.ttl_days)
        raw_token = generate_role_token()
        token_hash = hash_token(raw_token)

        with self._connect() as conn:
            code = ""
            for _ in range(30):
                candidate = generate_joining_code()
                exists = conn.execute("SELECT 1 FROM agreements WHERE code = ?", (candidate,)).fetchone()
                if not exists:
                    code = candidate
                    break
            if not code:
                raise RuntimeError("Failed to allocate unique 6-digit agreement code")

            worker_hash = token_hash if role == "worker" else None
            employer_hash = token_hash if role == "employer" else None
            worker_lang = language if role == "worker" else "hi"
            employer_lang = language if role == "employer" else "en"
            consent_ts = now.isoformat()
            worker_consent = consent_ts if role == "worker" else None
            employer_consent = consent_ts if role == "employer" else None

            conn.execute(
                """
                INSERT INTO agreements (
                    code, created_at, expires_at,
                    worker_token_hash, employer_token_hash,
                    worker_language, employer_language,
                    worker_consent_at, employer_consent_at,
                    worker_freedom, employer_freedom,
                    worker_completed, employer_completed,
                    ended_early, ended_by, is_demo
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', 0, 0, 0, NULL, ?)
                """,
                (
                    code,
                    now.isoformat(),
                    expires.isoformat(),
                    worker_hash,
                    employer_hash,
                    worker_lang,
                    employer_lang,
                    worker_consent,
                    employer_consent,
                    1 if is_demo else 0,
                ),
            )
            for key in TERM_KEYS:
                t_key: TermKey = key  # type: ignore[assignment]
                rec = TermRecord(term_key=t_key)
                conn.execute(
                    "INSERT INTO agreement_terms (agreement_code, term_key, payload_json) VALUES (?, ?, ?)",
                    (code, key, json.dumps(rec.to_dict())),
                )

            row = conn.execute("SELECT * FROM agreements WHERE code = ?", (code,)).fetchone()
            return self._row_to_agreement(conn, row), raw_token

    def get_agreement(self, code: str) -> AgreementRow | None:
        self.purge_expired()
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM agreements WHERE code = ?", (code,)).fetchone()
            if row is None:
                return None
            expires_at = datetime.fromisoformat(row["expires_at"])
            if expires_at <= self.clock.now():
                conn.execute("DELETE FROM agreements WHERE code = ?", (code,))
                return None
            return self._row_to_agreement(conn, row)

    def join_agreement(self, code: str, role: Role, language: Language) -> tuple[AgreementRow | None, str | None, str | None]:
        """
        Attempt to claim `role` for `code`.
        Returns (agreement, raw_token, error_kind) where error_kind is None | 'not_found' | 'role_taken'.
        """
        self.purge_expired()
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM agreements WHERE code = ?", (code,)).fetchone()
            if row is None:
                return None, None, "not_found"
            if datetime.fromisoformat(row["expires_at"]) <= self.clock.now():
                conn.execute("DELETE FROM agreements WHERE code = ?", (code,))
                return None, None, "not_found"

            hash_col = "worker_token_hash" if role == "worker" else "employer_token_hash"
            if row[hash_col] is not None:
                return None, None, "role_taken"

            raw_token = generate_role_token()
            token_hash = hash_token(raw_token)
            lang_col = "worker_language" if role == "worker" else "employer_language"
            consent_col = "worker_consent_at" if role == "worker" else "employer_consent_at"
            now_iso = self.clock.now().isoformat()

            conn.execute(
                f"UPDATE agreements SET {hash_col} = ?, {lang_col} = ?, {consent_col} = ? WHERE code = ?",
                (token_hash, language, now_iso, code),
            )
            updated = conn.execute("SELECT * FROM agreements WHERE code = ?", (code,)).fetchone()
            return self._row_to_agreement(conn, updated), raw_token, None

    def authenticate_role(self, code: str, raw_token: str | None) -> tuple[AgreementRow | None, Role | None]:
        """Verify token against stored hashes and enforce strict role ownership."""
        if not raw_token:
            return None, None
        agreement = self.get_agreement(code)
        if agreement is None:
            return None, None
        if verify_token(raw_token, agreement.worker_token_hash):
            return agreement, "worker"
        if verify_token(raw_token, agreement.employer_token_hash):
            return agreement, "employer"
        return agreement, None

    def save_agreement(self, agreement: AgreementRow) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE agreements
                SET worker_token_hash = ?,
                    employer_token_hash = ?,
                    worker_language = ?,
                    employer_language = ?,
                    worker_consent_at = ?,
                    employer_consent_at = ?,
                    worker_freedom = ?,
                    employer_freedom = ?,
                    worker_completed = ?,
                    employer_completed = ?,
                    ended_early = ?,
                    ended_by = ?,
                    additional_terms_json = ?
                WHERE code = ?
                """,
                (
                    agreement.worker_token_hash,
                    agreement.employer_token_hash,
                    agreement.worker_language,
                    agreement.employer_language,
                    agreement.worker_consent_at,
                    agreement.employer_consent_at,
                    agreement.worker_freedom,
                    agreement.employer_freedom,
                    1 if agreement.worker_completed else 0,
                    1 if agreement.employer_completed else 0,
                    1 if agreement.ended_early else 0,
                    agreement.ended_by,
                    json.dumps([t.to_dict() for t in agreement.additional_terms], ensure_ascii=False),
                    agreement.code,
                ),
            )
            for key, rec in agreement.terms.items():
                conn.execute(
                    """
                    INSERT INTO agreement_terms (agreement_code, term_key, payload_json)
                    VALUES (?, ?, ?)
                    ON CONFLICT(agreement_code, term_key) DO UPDATE SET payload_json = excluded.payload_json
                    """,
                    (agreement.code, key, json.dumps(rec.to_dict())),
                )

    def delete_agreement(self, code: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM agreements WHERE code = ?", (code,))
            return cur.rowcount > 0

    def count_agreements(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM agreements").fetchone()
            return int(row["cnt"]) if row else 0
