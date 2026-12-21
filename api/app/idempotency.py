"""Idempotency-Key replay guard for PUT /sessions and POST .../complete.

Scoped ``(owner, endpoint, key)`` in ``app_private.idempotency_keys`` with the
approved 72 h retention:

* same key + same request fingerprint -> stored result is REPLAYED verbatim
  (no second write ever reaches the RPC);
* same key + different body -> 409 ``IDEMPOTENCY_CONFLICT``;
* same key still in flight -> 409 ``IDEMPOTENCY_CONFLICT`` + ``Retry-After``;
* the key is also forwarded to the RPCs (DB unique (owner_id, session_id) on
  completed_games is the final double-completion backstop).
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Optional

from lib.config import LIMITS
from .db import AppPrivateDb
from .errors import ApiError
from .session import SystemClock

MAX_KEY_CHARS = 200  # DB CHECK bound


@dataclass(frozen=True)
class Replay:
    status: int
    body: Any


def request_fingerprint(payload: dict) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def validate_key(raw: Optional[str]) -> str:
    if not raw or len(raw) > MAX_KEY_CHARS or raw != raw.strip():
        raise ApiError("VALIDATION_FAILED", detail="IDEMPOTENCY_KEY")
    return raw


class IdempotencyService:
    def __init__(self, db: AppPrivateDb, *, clock: SystemClock, limits=LIMITS) -> None:
        self._db = db
        self._clock = clock
        self._limits = limits

    async def acquire(self, owner_id: str, endpoint: str, key: str,
                      fingerprint: str) -> Optional[Replay]:
        """None = proceed with the operation; Replay = return stored result."""
        now = self._clock.now()
        existing = await self._db.get_idempotency(owner_id, endpoint, key, now=now)
        if existing is None:
            reserved = await self._db.reserve_idempotency(
                owner_id, endpoint, key, fingerprint,
                created_at=now,
                expires_at=now + timedelta(seconds=self._limits.IDEMPOTENCY_TTL_SECONDS),
            )
            if reserved:
                return None
            # slot exists: either a live twin (conflict) or a dead row whose
            # 72 h retention elapsed but has not been purged yet — reclaim it
            # once so expired keys never wedge the endpoint.
            existing = await self._db.get_idempotency(owner_id, endpoint, key, now=now)
            if existing is None:
                await self._db.release_idempotency(owner_id, endpoint, key)
                if await self._db.reserve_idempotency(
                    owner_id, endpoint, key, fingerprint,
                    created_at=now,
                    expires_at=now + timedelta(seconds=self._limits.IDEMPOTENCY_TTL_SECONDS),
                ):
                    return None
                raise ApiError("IDEMPOTENCY_CONFLICT")
        if existing.request_hash != fingerprint:
            raise ApiError("IDEMPOTENCY_CONFLICT", detail="ARGS")
        if existing.response_status is not None:
            return Replay(existing.response_status, existing.response_body)
        # reserved but not completed: another request owns the in-flight slot
        raise ApiError("IDEMPOTENCY_CONFLICT", detail="IN_FLIGHT", retry_after=2)

    async def complete(self, owner_id: str, endpoint: str, key: str,
                       status: int, body: Any) -> None:
        await self._db.complete_idempotency(owner_id, endpoint, key, status, body)

    async def release(self, owner_id: str, endpoint: str, key: str) -> None:
        """Free the slot after a failed attempt so a retry can reuse the key."""
        await self._db.release_idempotency(owner_id, endpoint, key)
