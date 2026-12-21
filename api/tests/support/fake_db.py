"""In-memory `AppPrivateDb` mirroring the SQL semantics in app/db.py exactly."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from typing import Any, Callable, Optional

from app.db import BffSessionRow, IdempotencyRow, OauthStateRow


class FakeDb:
    def __init__(self) -> None:
        self.sessions: dict[str, BffSessionRow] = {}
        self.oauth_states: dict[str, dict] = {}
        self.rate: dict[tuple[str, datetime], int] = {}
        self.idempotency: dict[tuple[str, str, str], IdempotencyRow] = {}
        # maintenance/CLI + test helpers
        self.profile_status: Callable[[str], Optional[str]] = lambda uid: None
        self.on_account_deletion: Optional[Callable[[str], None]] = None
        self.closed = False

    # --- sessions ---------------------------------------------------------
    async def insert_session(self, row: BffSessionRow) -> None:
        assert row.id_hash not in self.sessions
        self.sessions[row.id_hash] = row

    async def get_session(self, id_hash: str) -> Optional[BffSessionRow]:
        return self.sessions.get(id_hash)

    async def lock_session(self, id_hash: str) -> Optional[BffSessionRow]:
        return self.sessions.get(id_hash)

    async def update_session_tokens(
        self,
        id_hash: str,
        *,
        access_ciphertext: bytes,
        access_key_id: str,
        access_expires_at: datetime,
        refresh_ciphertext: bytes,
        refresh_key_id: str,
    ) -> None:
        row = self.sessions.get(id_hash)
        if row is None or row.revoked_at is not None:
            return  # `and revoked_at is null`
        self.sessions[id_hash] = replace(
            row,
            access_token_ciphertext=access_ciphertext,
            access_token_key_id=access_key_id,
            access_token_expires_at=access_expires_at,
            refresh_token_ciphertext=refresh_ciphertext,
            refresh_token_key_id=refresh_key_id,
        )

    async def slide_session(
        self, id_hash: str, *, last_seen_at: datetime, idle_expires_at: datetime
    ) -> None:
        row = self.sessions.get(id_hash)
        if row is None or row.revoked_at is not None:
            return
        self.sessions[id_hash] = replace(
            row, last_seen_at=last_seen_at, idle_expires_at=idle_expires_at
        )

    async def rotate_csrf(self, id_hash: str, *, csrf_token_hash: str) -> None:
        row = self.sessions.get(id_hash)
        if row is None or row.revoked_at is not None:
            return
        self.sessions[id_hash] = replace(row, csrf_token_hash=csrf_token_hash)

    async def revoke_session(self, id_hash: str, *, at: datetime, reason: str) -> None:
        row = self.sessions.get(id_hash)
        if row is None or row.revoked_at is not None:
            return
        self.sessions[id_hash] = replace(row, revoked_at=at, revoke_reason=reason[:64])

    async def delete_session(self, id_hash: str) -> None:
        self.sessions.pop(id_hash, None)

    async def delete_sessions_for_user(self, user_id: str) -> int:
        doomed = [h for h, r in self.sessions.items() if r.user_id == user_id]
        for h in doomed:
            del self.sessions[h]
        return len(doomed)

    async def count_sessions_for_user(self, user_id: str) -> int:
        return sum(
            1
            for r in self.sessions.values()
            if r.user_id == user_id and r.revoked_at is None
        )

    # --- oauth states -------------------------------------------------------
    async def insert_oauth_state(self, row: OauthStateRow) -> None:
        self.oauth_states[row.state_hash] = {
            "row": row,
            "consumed_at": None,
        }

    async def consume_oauth_state(
        self, state_hash: str, *, now: datetime
    ) -> Optional[OauthStateRow]:
        entry = self.oauth_states.get(state_hash)
        if entry is None or entry["consumed_at"] is not None:
            return None
        if entry["row"].expires_at <= now:
            return None
        entry["consumed_at"] = now
        return entry["row"]

    # --- rate limits ----------------------------------------------------------
    async def record_rate_hit(self, key_hash: str, *, window_start: datetime) -> int:
        slot = (key_hash, window_start)
        self.rate[slot] = self.rate.get(slot, 0) + 1
        return self.rate[slot]

    # --- idempotency ------------------------------------------------------------
    async def get_idempotency(
        self, owner_id: str, endpoint: str, key: str, *, now: datetime
    ) -> Optional[IdempotencyRow]:
        row = self.idempotency.get((owner_id, endpoint, key))
        if row is not None and row.expires_at > now:
            return row
        return None

    async def reserve_idempotency(
        self,
        owner_id: str,
        endpoint: str,
        key: str,
        request_hash: str,
        *,
        created_at: datetime,
        expires_at: datetime,
    ) -> bool:
        slot = (owner_id, endpoint, key)
        if slot in self.idempotency:  # on conflict do nothing
            return False
        self.idempotency[slot] = IdempotencyRow(
            owner_id=owner_id,
            endpoint=endpoint,
            key=key,
            request_hash=request_hash,
            response_status=None,
            response_body=None,
            created_at=created_at,
            expires_at=expires_at,
        )
        return True

    async def complete_idempotency(
        self, owner_id: str, endpoint: str, key: str, status: int, body: Any
    ) -> None:
        row = self.idempotency.get((owner_id, endpoint, key))
        if row is not None:
            self.idempotency[(owner_id, endpoint, key)] = replace(
                row, response_status=status, response_body=body
            )

    async def release_idempotency(self, owner_id: str, endpoint: str, key: str) -> None:
        self.idempotency.pop((owner_id, endpoint, key), None)

    # --- profiles / deletion ------------------------------------------------------
    async def get_profile_status(self, user_id: str) -> Optional[str]:
        return self.profile_status(user_id)

    async def begin_account_deletion(self, user_id: str) -> int:
        n = await self.delete_sessions_for_user(user_id)
        if self.on_account_deletion is not None:
            self.on_account_deletion(user_id)
        return n

    # --- purges (mirror SQL_PURGE_* filters) ---------------------------------------
    async def purge_expired_oauth_states(self, *, now: datetime, batch_size: int) -> int:
        doomed = [
            h
            for h, e in sorted(
                self.oauth_states.items(), key=lambda kv: kv[1]["row"].expires_at
            )
            if e["row"].expires_at < now or e["consumed_at"] is not None
        ][:batch_size]
        for h in doomed:
            del self.oauth_states[h]
        return len(doomed)

    async def purge_expired_idempotency_keys(self, *, now: datetime, batch_size: int) -> int:
        doomed = [
            slot
            for slot, r in sorted(
                self.idempotency.items(), key=lambda kv: kv[1].expires_at
            )
            if r.expires_at < now
        ][:batch_size]
        for slot in doomed:
            del self.idempotency[slot]
        return len(doomed)

    async def purge_stale_rate_limits(self, *, now: datetime, batch_size: int) -> int:
        doomed = [
            slot for slot in sorted(self.rate, key=lambda s: s[1]) if slot[1] < now
        ][:batch_size]
        for slot in doomed:
            del self.rate[slot]
        return len(doomed)

    async def purge_expired_bff_sessions(self, *, now: datetime, batch_size: int) -> int:
        doomed = [
            h
            for h, r in sorted(
                self.sessions.items(), key=lambda kv: kv[1].absolute_expires_at
            )
            if r.revoked_at is not None
            or r.absolute_expires_at < now
            or r.idle_expires_at < now
        ][:batch_size]
        for h in doomed:
            del self.sessions[h]
        return len(doomed)

    async def count_session_rows(self) -> int:
        return len(self.sessions)

    async def close(self) -> None:
        self.closed = True


def plus(seconds: int) -> timedelta:
    return timedelta(seconds=seconds)
