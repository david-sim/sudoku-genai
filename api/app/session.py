"""Session model S1: issuance, resolution, sliding, refresh, revocation.

ARCHITECTURE §5.1 / TECHNICAL_SPEC §16.10.3:

* cookie value = 32 CSPRNG bytes base64url, sent only as ``__Host-session``;
  the database stores only ``SHA-256(cookie value)`` (`id_hash`);
* every sign-in mints a NEW session id (no fixation, no reuse);
* idle expiry 14 days, sliding at most once per 10 minutes; absolute 30 days,
  never extended;
* Supabase access/refresh tokens live only as AES-256-GCM ciphertext bound
  (AAD) to ``(id_hash, token_type)`` — ciphertext cannot move between rows;
* the refresh slot is a rotating credential: a rejected refresh revokes the
  whole session (reuse detection) and the client must sign in again;
* SA-08 (T-036): the refresh decision is made on the row re-read under
  ``SELECT ... FOR UPDATE`` inside :meth:`AppPrivateDb.transaction` when the
  driver provides one, so the FOR UPDATE lock survives the awaited upstream
  call — concurrent requests fence on the rotated token instead of presenting
  the single-use refresh twice. If a refresh is required but no gateway is
  wired, resolution FAILS CLOSED (401 ``REAUTH_REQUIRED``): a near-expired
  stored token is never served;
* missing / revoked / expired cookie → ``401 REAUTH_REQUIRED`` (§16.4.3).
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from typing import Optional, Protocol

from lib.config import LIMITS, Config
from lib.crypto import TokenCipher, aad_for, sha256_hex
from .db import AppPrivateDb, BffSessionRow
from .errors import ApiError
from .security import (
    SESSION_COOKIE_NAME,
    clear_cookie,
    csrf_token_hash,
    new_opaque_value,
    read_cookie,
    set_session_cookie,
)


@dataclass(frozen=True)
class Tokens:
    access_token: str
    refresh_token: str
    expires_in: int
    id_token: Optional[str] = None


class RefreshRejected(Exception):
    """Upstream rejected the stored refresh token (revoked/reused/invalid)."""


class OAuthExchangeFailed(Exception):
    """Supabase refused the auth code / user lookup. Machine reason only."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class TokenGateway(Protocol):
    async def refresh(self, refresh_token: str) -> Tokens: ...
    async def logout(self, access_token: str) -> bool: ...


class SystemClock:
    def now(self) -> datetime:  # pragma: no cover - trivial
        return datetime.now(timezone.utc)


@dataclass
class AuthContext:
    """Everything a request handler needs from the authenticated session."""

    id_hash: str
    user_id: str
    access_token: str
    row: BffSessionRow
    csrf_token: Optional[str] = None  # populated only by bootstrap rotation
    cookie_expired: bool = False       # handler must clear the cookie


class SessionService:
    def __init__(
        self,
        db: AppPrivateDb,
        cipher: TokenCipher,
        config: Config,
        *,
        gateway: Optional[TokenGateway] = None,
        clock: Optional[SystemClock] = None,
        limits=LIMITS,
    ) -> None:
        self._db = db
        self._cipher = cipher
        self._config = config
        self._gateway = gateway
        self._clock = clock or SystemClock()
        self._limits = limits

    # ------------------------------------------------------------------
    # issuance
    # ------------------------------------------------------------------
    async def issue(self, user_id: str, tokens: Tokens) -> tuple[str, AuthContext]:
        """Create a brand-new session row; returns (cookie value, raw csrf).

        The CSRF token is returned inside the context (`AuthContext.csrf_token`)
        for the bootstrap endpoint; only its SHA-256 hash is persisted.
        """
        now = self._clock.now()
        for _attempt in range(8):
            raw = new_opaque_value()
            id_hash = sha256_hex(raw)
            if await self._db.get_session(id_hash) is None:
                break
        else:  # pragma: no cover - 2^-256 space
            raise ApiError("INTERNAL_ERROR")

        csrf_raw = new_opaque_value()
        row = BffSessionRow(
            id_hash=id_hash,
            user_id=user_id,
            access_token_ciphertext=self._encrypt(id_hash, "access_token", tokens.access_token),
            access_token_key_id=self._cipher.current_key_id,
            access_token_expires_at=now + timedelta(seconds=tokens.expires_in),
            refresh_token_ciphertext=self._encrypt(id_hash, "refresh_token", tokens.refresh_token),
            refresh_token_key_id=self._cipher.current_key_id,
            csrf_token_hash=csrf_token_hash(csrf_raw),
            created_at=now,
            last_seen_at=now,
            idle_expires_at=now + timedelta(seconds=self._limits.SESSION_IDLE_TTL_SECONDS),
            absolute_expires_at=now + timedelta(seconds=self._limits.SESSION_ABSOLUTE_TTL_SECONDS),
            revoked_at=None,
            revoke_reason=None,
        )
        await self._db.insert_session(row)
        return raw, AuthContext(id_hash, user_id, tokens.access_token, row, csrf_token=csrf_raw)

    # ------------------------------------------------------------------
    # resolution on every request (§16.10.3.1 step 4)
    # ------------------------------------------------------------------
    async def resolve(self, request) -> AuthContext:
        raw = read_cookie(request, SESSION_COOKIE_NAME)
        if raw is None:
            raise ApiError("REAUTH_REQUIRED")
        id_hash = sha256_hex(raw)
        row = await self._db.get_session(id_hash)
        now = self._clock.now()
        if row is None:
            raise ApiError("REAUTH_REQUIRED")
        if row.revoked_at is not None:
            ctx = self._context_without_token(row, id_hash)
            ctx.cookie_expired = True
            raise self._reauth(ctx)
        if now >= row.idle_expires_at or now >= row.absolute_expires_at:
            await self._db.revoke_session(id_hash, at=now, reason="expired")
            ctx = self._context_without_token(row, id_hash)
            ctx.cookie_expired = True
            raise self._reauth(ctx)

        # sliding (≤ once per SESSION_SLIDE_MIN_INTERVAL_SECONDS) -----------
        if now - row.last_seen_at >= timedelta(
            seconds=self._limits.SESSION_SLIDE_MIN_INTERVAL_SECONDS
        ):
            new_idle = min(
                now + timedelta(seconds=self._limits.SESSION_IDLE_TTL_SECONDS),
                row.absolute_expires_at,
            )
            await self._db.slide_session(id_hash, last_seen_at=now, idle_expires_at=new_idle)
            row = replace(row, last_seen_at=now, idle_expires_at=new_idle)

        # upstream token refresh (expired or < 60 s remaining) --------------
        remaining = (row.access_token_expires_at - now).total_seconds()
        if remaining < self._limits.AUTH_REFRESH_SLACK_SECONDS:
            access = await self._refresh_locked(id_hash)
        else:
            access = self._decrypt(row, id_hash, "access_token", row.access_token_ciphertext)

        return AuthContext(id_hash, row.user_id, access, row)

    class _ReauthErrorWithCtx(ApiError):
        def __init__(self, ctx: "AuthContext") -> None:
            super().__init__("REAUTH_REQUIRED")
            self.ctx = ctx

    def _reauth(self, ctx: AuthContext) -> "_ReauthErrorWithCtx":
        return SessionService._ReauthErrorWithCtx(ctx)

    async def _refresh_locked(self, id_hash: str) -> str:
        """Rotate the upstream tokens under the FOR UPDATE row lock (SA-08).

        The real driver exposes ``transaction()``; while it is active every
        statement on this task joins the same connection, so the row lock held
        by ``lock_session`` spans the awaited gateway call and the rotation.
        Re-reads happen under the lock; a peer request that already rotated
        serves its token (fencing) instead of presenting the single-use
        refresh twice. Failures inside the lock never fall through to a
        near-expired token: they raise 401 ``REAUTH_REQUIRED`` (or propagate
        the upstream ``DbUnavailable``/``ApiError`` as 503).
        """
        tx_factory = getattr(self._db, "transaction", None)
        if tx_factory is None:
            # Non-locking test seam (FakeDb has no transaction() support).
            status, access = await self._refresh_under_lock(id_hash)
        else:
            async with tx_factory():
                status, access = await self._refresh_under_lock(id_hash)
        if status == "reauth":
            raise ApiError("REAUTH_REQUIRED")
        return access

    async def _refresh_under_lock(self, id_hash: str) -> tuple[str, str]:
        """Decision body for :meth:`_refresh_locked`; returns (status, access).

        ``status`` is ``"served"`` (access token usable) or ``"reauth"``. The
        revocations performed here are plain statements inside the enclosing
        transaction — they commit on normal exit (reuse detection must survive
        the 401 that is raised after the context closes).
        """
        locked = await self._db.lock_session(id_hash)
        now = self._clock.now()
        if locked is None or locked.revoked_at is not None:
            # revoked concurrently (signout / deletion / reuse detection)
            return "reauth", ""
        if now >= locked.idle_expires_at or now >= locked.absolute_expires_at:
            await self._db.revoke_session(id_hash, at=now, reason="expired")
            return "reauth", ""
        remaining = (locked.access_token_expires_at - now).total_seconds()
        if remaining >= self._limits.AUTH_REFRESH_SLACK_SECONDS:
            # Fencing: a concurrent request already rotated while we waited
            # for the row lock — serve the peer's token, skip the upstream.
            return "served", self._decrypt(
                locked, id_hash, "access_token", locked.access_token_ciphertext
            )
        if self._gateway is None:
            # SA-08 fail closed: never hand out a near-expired stored token.
            return "reauth", ""
        refresh = self._decrypt(
            locked, id_hash, "refresh_token", locked.refresh_token_ciphertext
        )
        try:
            tokens = await self._gateway.refresh(refresh)
        except RefreshRejected:
            # rotating-credential reuse / upstream revoke: kill this session (§5.1)
            await self._db.revoke_session(id_hash, at=now, reason="refresh_reuse")
            return "reauth", ""
        await self._db.update_session_tokens(
            id_hash,
            access_ciphertext=self._encrypt(id_hash, "access_token", tokens.access_token),
            access_key_id=self._cipher.current_key_id,
            access_expires_at=now + timedelta(seconds=tokens.expires_in),
            refresh_ciphertext=self._encrypt(id_hash, "refresh_token", tokens.refresh_token),
            refresh_key_id=self._cipher.current_key_id,
        )
        return "served", tokens.access_token

    @staticmethod
    def _context_without_token(row: BffSessionRow, id_hash: str) -> AuthContext:
        return AuthContext(id_hash, row.user_id, "", row)

    # ------------------------------------------------------------------
    # CSRF bootstrap rotation (§16.10.3.4: token returned ONLY by
    # GET /api/auth/session; only the SHA-256 hash is stored — the raw value
    # is unrecoverable, so each authenticated bootstrap rotates the token)
    # ------------------------------------------------------------------
    async def rotate_csrf(self, ctx: AuthContext) -> str:
        token = new_opaque_value()
        await self._db.rotate_csrf(ctx.id_hash, csrf_token_hash=csrf_token_hash(token))
        ctx.csrf_token = token
        return token

    # ------------------------------------------------------------------
    # sign-out / deletion helpers
    # ------------------------------------------------------------------
    async def signout(self, ctx: AuthContext) -> None:
        if self._gateway is not None:
            try:
                await self._gateway.logout(ctx.access_token)
            except Exception:
                pass  # best effort: local revocation is authoritative
        await self._db.revoke_session(
            ctx.id_hash, at=self._clock.now(), reason="signout"
        )

    async def drop_user_sessions(self, user_id: str) -> int:
        return await self._db.delete_sessions_for_user(user_id)

    # ------------------------------------------------------------------
    # crypto helpers
    # ------------------------------------------------------------------
    def _encrypt(self, id_hash: str, token_type: str, value: str) -> bytes:
        return self._cipher.encrypt(
            value, aad=aad_for(row_hash=id_hash, token_type=token_type)
        )

    def _decrypt(self, row: BffSessionRow, id_hash: str, token_type: str, blob: bytes) -> str:
        return self._cipher.decrypt(blob, aad=aad_for(row_hash=id_hash, token_type=token_type))

    @staticmethod
    def apply_cookie(response, raw_session_id: str) -> None:
        set_session_cookie(response, raw_session_id)

    @staticmethod
    def clear(response) -> None:
        clear_cookie(response, SESSION_COOKIE_NAME)
