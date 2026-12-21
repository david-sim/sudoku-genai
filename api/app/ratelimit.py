"""Postgres-backed fixed-window rate limiting (§16.10.3.4 / §16.10.8).

Limits come from the single approved source, ``lib.config.LIMITS``:

* authenticated writes  60 / min / user
* authenticated reads  300 / min / user
* GET /api/auth/session bootstrap 120 / min / hashed IP
* GET /api/auth/start  20 / 10 min / hashed IP
* GET /api/auth/callback 10 / 10 min / hashed IP

Keys are HMAC-SHA256 of (route, ip|user) under ``IP_HASH_KEY`` — raw IPs are
never persisted. Over-limit → ``429 RATE_LIMITED`` with ``Retry-After``.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from lib.config import LIMITS, Config
from lib.crypto import hmac_sha256_hex
from .db import AppPrivateDb
from .errors import ApiError
from .session import SystemClock

MINUTE = 60


class RateLimiter:
    def __init__(self, db: AppPrivateDb, config: Config, *, clock: SystemClock,
                 limits=LIMITS) -> None:
        self._db = db
        self._pepper = config.ip_hash_key
        self._clock = clock
        self._limits = limits

    # -- named buckets -------------------------------------------------------
    async def user_writes(self, user_id: str) -> None:
        await self._hit("writes-user", user_id, MINUTE,
                        self._limits.RATE_WRITES_PER_MINUTE_PER_USER)

    async def user_reads(self, user_id: str) -> None:
        await self._hit("reads-user", user_id, MINUTE,
                        self._limits.RATE_READS_PER_MINUTE_PER_USER)

    async def session_bootstrap(self, client_ip: str) -> None:
        await self._hit("session-ip", client_ip, MINUTE,
                        self._limits.RATE_SESSION_BOOTSTRAP_PER_MINUTE_PER_IP)

    async def auth_start(self, client_ip: str) -> None:
        await self._hit("start-ip", client_ip, self._limits.RATE_AUTH_WINDOW_SECONDS,
                        self._limits.RATE_AUTH_START_PER_10MIN_PER_IP)

    async def auth_callback(self, client_ip: str) -> None:
        await self._hit("callback-ip", client_ip, self._limits.RATE_AUTH_WINDOW_SECONDS,
                        self._limits.RATE_AUTH_CALLBACK_PER_10MIN_PER_IP)

    # -- core ------------------------------------------------------------------
    async def _hit(self, route: str, principal: str, window_seconds: int, limit: int) -> None:
        now = self._clock.now()
        window_start = self._window_start(now, window_seconds)
        key = hmac_sha256_hex(self._pepper, f"{route}:{principal}")
        count = await self._db.record_rate_hit(key, window_start=window_start)
        if count > limit:
            retry_after = int(
                (window_start + timedelta(seconds=window_seconds) - now).total_seconds()
            ) + 1
            raise ApiError("RATE_LIMITED", retry_after=max(1, min(retry_after, window_seconds)))

    @staticmethod
    def _window_start(now: datetime, window_seconds: int) -> datetime:
        epoch = int(now.timestamp()) // window_seconds * window_seconds
        return datetime.fromtimestamp(epoch, tz=timezone.utc)
