from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
from collections import defaultdict, deque

from backend.clock import Clock, SystemClock


def generate_joining_code() -> str:
    """Generate a cryptographically random 6-digit joining code."""
    return f"{secrets.randbelow(900_000) + 100_000:06d}"


def generate_role_token() -> str:
    """Generate a cryptographically random opaque bearer token for one participant role."""
    return secrets.token_urlsafe(32)


def hash_token(raw_token: str) -> str:
    """Hash a raw role token using SHA-256 so raw tokens are never stored server-side."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def verify_token(raw_token: str, stored_hash: str | None) -> bool:
    """Constant-time verification of a raw token against its stored SHA-256 hex digest."""
    if not raw_token or not stored_hash:
        return False
    candidate = hash_token(raw_token)
    return hmac.compare_digest(candidate, stored_hash)


class JoinRateLimiter:
    """Simple thread-safe sliding-window rate limiter per client IP."""

    def __init__(
        self,
        max_attempts: int = 5,
        window_seconds: int = 60,
        clock: Clock | None = None,
    ) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.clock: Clock = clock or SystemClock()
        self._attempts: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check_and_record(self, client_ip: str) -> bool:
        """Return True if attempt is allowed and record it; False if rate-limited."""
        now_ts = self.clock.now().timestamp()
        cutoff = now_ts - self.window_seconds
        key = client_ip or "unknown"
        with self._lock:
            bucket = self._attempts[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= self.max_attempts:
                return False
            bucket.append(now_ts)
            return True

    def reset(self) -> None:
        with self._lock:
            self._attempts.clear()
