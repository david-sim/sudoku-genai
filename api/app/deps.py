"""Composition root: per-request guards + injected adapters.

Order of checks on `/api/v1` (contract §16.4.3/§16.10.3): session (401) →
profile status (403) → Origin (403) → CSRF (403) → rate bucket (429) → payload
size (413, middleware) → schema (400/422) → ownership (404) → conflicts (409).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from lib.config import LIMITS, Config
from lib.crypto import TokenCipher
from .db import AppPrivateDb
from .errors import ApiError
from .idempotency import IdempotencyService
from .ratelimit import RateLimiter
from .security import (
    check_csrf_token,
    check_origin,
    content_type_is_json,
    resolve_client_ip,
)
from .session import AuthContext, SessionService, SystemClock
from .supabase import DataPlane, SupabaseGateway


@dataclass
class AppContext:
    config: Config
    limits: object
    db: AppPrivateDb
    cipher: TokenCipher
    gateway: SupabaseGateway
    plane: DataPlane
    sessions: SessionService
    ratelimit: RateLimiter
    idempotency: IdempotencyService
    clock: SystemClock
    jwks: "JwksProvider"


class JwksProvider:
    """Cached Supabase signing keys; refresh once on unknown kid (fail-closed)."""

    def __init__(self, gateway: SupabaseGateway, *, clock: SystemClock,
                 ttl_seconds: int = 3600) -> None:
        self._gateway = gateway
        self._clock = clock
        self._ttl = ttl_seconds
        self._keys: list[dict] = []
        self._fetched_at: Optional[float] = None

    async def keys(self, *, force_refresh: bool = False) -> list[dict]:
        now_epoch = self._clock.now().timestamp()
        if (
            force_refresh
            or not self._keys
            or self._fetched_at is None
            or now_epoch - self._fetched_at > self._ttl
        ):
            self._keys = await self._gateway.fetch_jwks()
            self._fetched_at = now_epoch
        return self._keys


def ctx_of(request) -> AppContext:
    return request.app.state.ctx


async def authenticate(request, *, rate_class: str) -> AuthContext:
    """Resolve the S1 session, gate profile status, charge the rate bucket."""
    ctx = ctx_of(request)
    ac = await ctx.sessions.resolve(request)
    status = await ctx.db.get_profile_status(ac.user_id)
    if status != "active":
        # 'deleting' blocks every data call; a vanished identity cannot play.
        if status is None:
            raise ApiError("AUTH_REQUIRED")
        raise ApiError("ACCOUNT_DELETING")
    if rate_class == "write":
        await ctx.ratelimit.user_writes(ac.user_id)
    else:
        await ctx.ratelimit.user_reads(ac.user_id)
    return ac


def guard_mutation(request, ctx: AppContext, ac: AuthContext) -> None:
    """Origin + Content-Type + CSRF for every POST/PUT/DELETE (§16.10.3.3)."""
    reason = check_origin(request, ctx.config)
    if reason is not None:
        raise ApiError("CSRF_FAILED", detail=reason)
    if not content_type_is_json(request):
        raise ApiError("UNSUPPORTED_MEDIA_TYPE")
    if not check_csrf_token(request, ac.row.csrf_token_hash):
        raise ApiError("CSRF_FAILED")


async def guard_auth_ip(request, ctx: AppContext, bucket: str) -> None:
    client_ip = resolve_client_ip(request)
    if bucket == "start":
        await ctx.ratelimit.auth_start(client_ip)
    elif bucket == "callback":
        await ctx.ratelimit.auth_callback(client_ip)
    else:
        await ctx.ratelimit.session_bootstrap(client_ip)


def validate_session_id(raw: str) -> str:
    """Path parameter must be a UUID(v4); malformed -> 400 VALIDATION_FAILED."""
    import uuid as _uuid

    try:
        parsed = _uuid.UUID(raw)
    except (ValueError, AttributeError, TypeError):
        raise ApiError("VALIDATION_FAILED", detail="SESSION_ID") from None
    if parsed.version != 4:
        raise ApiError("VALIDATION_FAILED", detail="SESSION_ID")
    return str(parsed)
