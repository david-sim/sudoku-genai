"""FastAPI application factory (`app.main:app` — Render startCommand, `--app-dir api`).

Single-service deployment (T-052/T-053, §16.10.2.2): one origin serves `/api/*`
(auth/data routers) and the built SPA (`dist/` via `app.static.mount_spa`,
enabled only when an index.html exists). The 404 handler answers non-API,
non-asset GET/HEAD misses with the SPA shell; every API/asset miss stays the
JSON error envelope.

Middleware (all responses): TrustedHost gate rejecting mismatched ``Host``
headers with 400 before anything else sees the request (SA-03 residual —
``request.url``/access-log poisoning), X-Request-ID assignment/echo, hard
65,536-byte body cap enforced from the actual stream before parsing (413), and
the approved §6.5/REQ-021 header policy from `app.security.api_security_headers`
on **every** response (success, redirect, error): strict CSP (no
`unsafe-inline`/`unsafe-eval`/wildcards), `nosniff`, `X-Frame-Options: DENY`,
`no-referrer` (stricter than the §6.5 document baseline, which the static
origin carries), Permissions-Policy, COOP/CORP `same-origin`,
`Cache-Control: no-store` + `Pragma: no-cache`, and HSTS in production
(https-enforced) only. JSON-only error envelope for every failure including
validation and unexpected exceptions, and a redacted access log line (no query
strings, cookies or bodies). Client-IP buckets resolve from the single trusted
proxy hop only (SA-10, see `app.security`). No CORS middleware exists — the
design is same-origin only (§16.10.2).
"""

from __future__ import annotations

import re
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse

from lib.config import LIMITS, Config, load_config
from lib.crypto import TokenCipher
from . import routes_auth, routes_data
from .db import AppPrivateDb, AsyncpgAppPrivateDb
from .deps import AppContext, JwksProvider
from .errors import ApiError
from .idempotency import IdempotencyService
from .ratelimit import RateLimiter
from .redaction import get_logger, install_logging, safe_fields
from .security import (
    SPA_ASSET_CACHE_CONTROL,
    SPA_DOC_CACHE_CONTROL,
    api_security_headers,
    check_trusted_host,
)
from .session import SessionService, SystemClock
from .static import is_api_path, is_asset_path, mount_spa, resolve_dist_dir
from .supabase import DataPlane, SupabaseGateway

_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def create_app(
    *,
    config: Optional[Config] = None,
    db: Optional[AppPrivateDb] = None,
    gateway: Optional[SupabaseGateway] = None,
    cipher: Optional[TokenCipher] = None,
    transport=None,
    clock: Optional[SystemClock] = None,
    static_dir: Optional[Path] = None,
) -> FastAPI:
    app = FastAPI(
        title="sudoku-genai BFF",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.ctx = None  # built on startup (or injected immediately for tests)
    app.state.spa_index = None  # set by mount_spa when a dist build is present

    def _build() -> AppContext:
        cfg = config or load_config()
        clk = clock or SystemClock()
        resolved_db: AppPrivateDb = db or AsyncpgAppPrivateDb(cfg.bff_database_url)
        resolved_cipher = cipher or TokenCipher(cfg.session_keys, cfg.session_key_id)
        resolved_gateway = gateway or SupabaseGateway(
            url=cfg.supabase_url,
            anon_key=cfg.supabase_anon_key,
            service_key=cfg.supabase_service_role_key,
            transport=transport,
        )
        sessions = SessionService(
            resolved_db, resolved_cipher, cfg, gateway=resolved_gateway, clock=clk
        )
        return AppContext(
            config=cfg,
            limits=LIMITS,
            db=resolved_db,
            cipher=resolved_cipher,
            gateway=resolved_gateway,
            plane=DataPlane(resolved_gateway),
            sessions=sessions,
            ratelimit=RateLimiter(resolved_db, cfg, clock=clk),
            idempotency=IdempotencyService(resolved_db, clock=clk),
            clock=clk,
            jwks=JwksProvider(resolved_gateway, clock=clk),
        )

    @app.on_event("startup")
    async def _startup() -> None:
        app.state.ctx = _build()
        get_logger().info("bff.startup", extra=safe_fields({"app": "bff"}))

    @app.on_event("shutdown")
    async def _shutdown() -> None:
        ctx: Optional[AppContext] = app.state.ctx
        if ctx is not None:
            try:
                await ctx.gateway.aclose()
            finally:
                close = getattr(ctx.db, "close", None)
                if close is not None:
                    await close()

    # -- immediate injection for tests (no lifespan needed) ---------------
    if config is not None or db is not None:
        app.state.ctx = _build()

    # ------------------------------------------------------------------
    def _current_config() -> Optional[Config]:
        """Resolved config: startup ctx first, injected config second, else None."""
        ctx: Optional[AppContext] = app.state.ctx
        if ctx is not None:
            return ctx.config
        return config

    def _security_headers() -> dict[str, str]:
        """Approved §6.5 header policy, with HSTS gated to production https."""
        cfg = _current_config()
        if cfg is not None:
            environment = cfg.environment
        else:
            environment = "production"  # fail closed before config resolution
        return api_security_headers(environment)

    @app.middleware("http")
    async def api_guard(request: Request, call_next):
        started = time.monotonic()
        rid = request.headers.get("x-request-id") or ""
        if not _REQUEST_ID_RE.match(rid):
            rid = uuid.uuid4().hex
        request.state.request_id = rid

        # SA-03 residual: TrustedHost gate first — a mismatched Host must never
        # reach routing, the access log or any request.url consumer. Fail-closed
        # when no config is resolvable yet.
        cfg = _current_config()
        if cfg is None or check_trusted_host(request, cfg) is not None:
            return _pre_error(
                request, ApiError("VALIDATION_FAILED", detail="HOST"), 400
            )

        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            declared = request.headers.get("content-length")
            if declared is not None:
                try:
                    if int(declared) > LIMITS.MAX_PAYLOAD_BYTES:
                        return _pre_error(request, ApiError("PAYLOAD_TOO_LARGE"), 413)
                except ValueError:
                    return _pre_error(request, ApiError("VALIDATION_FAILED"), 400)
            raw = b""
            overflow = False
            async for chunk in request.stream():
                if overflow:
                    continue  # drain without buffering (keeps the transport clean)
                if len(raw) + len(chunk) > LIMITS.MAX_PAYLOAD_BYTES:
                    overflow = True
                    continue
                raw += chunk
            request.state.body = raw
            if overflow:
                return _pre_error(request, ApiError("PAYLOAD_TOO_LARGE"), 413)
        else:
            request.state.body = b""

        try:
            response = await call_next(request)
        except ApiError as exc:  # pragma: no cover - handlers normally catch
            response = _error_response(request, exc)

        response.headers["X-Request-ID"] = rid
        headers = _security_headers()
        # Cache-class split (T-052/T-053): the same-origin SPA rides on this
        # app. /api/* keeps no-store + Pragma (unchanged §6.5 API policy);
        # /assets/* is content-hashed -> immutable; any other (SPA document /
        # shell fallback) is no-cache revalidation, matching the retired
        # static-service blueprint rules. Pragma stays only on /api responses.
        if is_asset_path(request.url.path):
            headers["Cache-Control"] = SPA_ASSET_CACHE_CONTROL
            headers.pop("Pragma", None)
        elif not is_api_path(request.url.path):
            headers["Cache-Control"] = SPA_DOC_CACHE_CONTROL
            headers.pop("Pragma", None)
        for key, value in headers.items():
            response.headers[key] = value
        get_logger().info(
            "bff.access",
            extra=safe_fields(
                {
                    "method": request.method,
                    "path": request.url.path,  # query string deliberately absent
                    "status": response.status_code,
                    "duration_ms": int((time.monotonic() - started) * 1000),
                }
            ),
        )
        return response

    def _pre_error(request: Request, exc: ApiError, status: int) -> JSONResponse:
        rid = getattr(request.state, "request_id", "") or uuid.uuid4().hex
        response = JSONResponse(exc.to_body(rid), status_code=status)
        response.headers["X-Request-ID"] = rid
        for key, value in _security_headers().items():
            response.headers[key] = value
        return response

    def _error_response(request: Request, exc: ApiError) -> JSONResponse:
        rid = getattr(request.state, "request_id", "") or uuid.uuid4().hex
        response = JSONResponse(exc.to_body(rid), status_code=exc.status)
        if exc.retry_after is not None:
            response.headers["Retry-After"] = str(exc.retry_after)
        if getattr(request.state, "expire_session", False):
            # expired/revoked/unknown cookie: clear __Host-session (§5.1)
            response.set_cookie(
                key="__Host-session", value="", max_age=0, path="/",
                secure=True, httponly=True, samesite="lax", domain=None,
            )
        return response

    @app.exception_handler(ApiError)
    async def _on_api_error(request: Request, exc: ApiError):
        return _error_response(request, exc)

    @app.exception_handler(RequestValidationError)
    async def _on_validation(request: Request, exc: RequestValidationError):
        return _error_response(request, ApiError("VALIDATION_FAILED", detail="BODY"))

    @app.exception_handler(Exception)
    async def _on_unexpected(request: Request, exc: Exception):
        get_logger().error(
            "bff.unhandled", extra=safe_fields({"type": type(exc).__name__})
        )
        return _error_response(request, ApiError("INTERNAL_ERROR"))

    @app.exception_handler(404)
    async def _on_not_found(request: Request, exc):
        # SPA fallback (single-service, §16.10.2.2): an unknown client-side
        # route serves index.html and the router resolves it. API/asset misses
        # and non-GET/HEAD stay the JSON envelope — never the shell.
        spa_index = app.state.spa_index
        if (
            spa_index is not None
            and request.method in ("GET", "HEAD")
            and not is_api_path(request.url.path)
            and not is_asset_path(request.url.path)
        ):
            return FileResponse(str(spa_index))
        return _error_response(request, ApiError("NOT_FOUND"))

    @app.exception_handler(405)
    async def _on_method(request: Request, exc):
        return _error_response(request, ApiError("VALIDATION_FAILED", detail="METHOD"))

    app.include_router(routes_auth.router)
    app.include_router(routes_data.router)

    # -- single-service SPA mount (§16.10.2.2) -------------------------------
    # Registered AFTER the routers: Starlette matches first, so /api/* is never
    # shadowed by the "/" mount. Absent/partial build -> no mount, JSON 404s.
    _dist = resolve_dist_dir(static_dir)
    if _dist is not None:
        mount_spa(app, _dist)
    get_logger().info(
        "bff.spa",
        extra=safe_fields({"dist": str(_dist) if _dist is not None else None}),
    )
    return app


install_logging()
app = create_app()
