"""`/api/auth/*` — S1 OAuth (start/callback), bootstrap, sign-out.

Contract (§16.4.3 + §16.10.3.2). The callback query (`code`, `state`) is a
secret: never logged, never stored, never redirected onward — success is a
303 to `/` with a clean URL; failures return the error envelope with the
oauth-state cookie cleared.
"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse

from lib.crypto import aad_for, sha256_hex
from .db import OauthStateRow
from .deps import ctx_of, guard_auth_ip
from .errors import ApiError
from .jwt_verify import (
    TokenVerificationError,
    verify_access_token,
    verify_provider_id_token,
)
from .redaction import get_logger, safe_fields
from .security import (
    OAUTH_STATE_COOKIE_NAME,
    clear_cookie,
    constant_time_equals,
    is_wellformed_opaque,
    new_opaque_value,
    read_cookie,
    set_oauth_state_cookie,
    set_session_cookie,
)
from .session import SessionService
from .supabase import build_authorize_url, pkce_challenge
from . import jwt_verify as jwt_mod  # noqa: F401  (kept for monkeypatch seams)

router = APIRouter(prefix="/api/auth")

AUTH_SUCCESS_REDIRECT = "/"

# SA-09 (T-036): the provider id_token returned by the TLS-trusted GoTrue
# exchange is re-verified here (issuer/audience/exp/nbf/sub). No live JWKS
# fetch is introduced — the token only ever travels over HTTPS from the
# vendor, never from the browser, and the verified ``sub`` must equal the
# server-side identity ``identity_id`` before any session is issued.
GOOGLE_ISSUER = "https://accounts.google.com"
ID_TOKEN_LEEWAY_SECONDS = 30


@router.get("/start")
async def auth_start(request: Request) -> RedirectResponse:
    ctx = ctx_of(request)
    await guard_auth_ip(request, ctx, "start")

    state = new_opaque_value()
    verifier = new_opaque_value()  # 43-char base64url: GoTrue PKCE range 43..128
    state_hash = sha256_hex(state)
    now = ctx.clock.now()
    await ctx.db.insert_oauth_state(
        OauthStateRow(
            state_hash=state_hash,
            code_verifier_ciphertext=ctx.cipher.encrypt(
                verifier, aad=aad_for(row_hash=state_hash, token_type="code_verifier")
            ),
            key_id=ctx.cipher.current_key_id,
            created_at=now,
            expires_at=now + timedelta(seconds=ctx.limits.OAUTH_STATE_TTL_SECONDS),
        )
    )
    url = build_authorize_url(
        supabase_url=ctx.config.supabase_url,
        app_origin=ctx.config.app_origin,
        state=state,
        code_challenge=pkce_challenge(verifier),
    )
    response = RedirectResponse(url, status_code=302)
    set_oauth_state_cookie(response, state)
    get_logger().info("auth.start", extra=safe_fields({"route": "auth.start"}))
    return response


@router.get("/callback")
async def auth_callback(
    request: Request,
    code: str = Query(default=""),
    state: str = Query(default=""),
) -> RedirectResponse:
    ctx = ctx_of(request)
    await guard_auth_ip(request, ctx, "callback")

    try:
        user_id = await _verify_and_resolve_user(request, ctx, code, state)
    except _EnvelopeError as exc:
        response = JSONResponse(
            exc.error.to_body(request.state.request_id), status_code=exc.error.status
        )
        if exc.error.retry_after:
            response.headers["Retry-After"] = str(exc.error.retry_after)
        clear_cookie(response, OAUTH_STATE_COOKIE_NAME)
        return response

    tokens = request.state.oauth_tokens
    raw, _ac = await ctx.sessions.issue(user_id, tokens)
    response = RedirectResponse(
        f"{ctx.config.app_origin.rstrip('/')}{AUTH_SUCCESS_REDIRECT}", status_code=303
    )
    set_session_cookie(response, raw)
    clear_cookie(response, OAUTH_STATE_COOKIE_NAME)
    get_logger().info(
        "auth.callback", extra=safe_fields({"route": "auth.callback", "status": 303})
    )
    return response


class _EnvelopeError(Exception):
    def __init__(self, error: ApiError) -> None:
        super().__init__(error.code)
        self.error = error


def _log_identity_refusal(reason: str) -> None:
    """SA-09 refusals log route + machine reason ONLY (sub/user id are
    FORBIDDEN_LOG_KEYS and must never appear, even hashed, here)."""
    get_logger().warning(
        "auth.callback",
        extra=safe_fields({"route": "auth.callback", "reason": reason}),
    )


async def _read_profile_binding(ctx, user_id: str) -> tuple[str | None, str | None]:
    """Service-role read-back of ``(profiles.google_sub, profiles.status)``.

    SA-09: after every login the stored binding is re-checked against the
    server-verified identity; a missing row or a mismatch fails closed. Only
    the (safe) field values leave this helper; gateway ``ApiError`` becomes an
    envelope error.
    """
    try:
        rows = await ctx.gateway.admin_select(
            "profiles",
            columns="id,google_sub,status",
            filters={"id": f"eq.{user_id}"},
            limit=1,
        )
    except ApiError as exc:
        raise _EnvelopeError(exc) from None
    for row in rows:
        if isinstance(row, dict):
            sub = row.get("google_sub")
            status = row.get("status")
            return (
                str(sub) if sub is not None else None,
                str(status) if status is not None else None,
            )
    return None, None


async def _verify_and_resolve_user(request, ctx, code: str, state: str) -> str:
    """State+PKCE validation, code exchange, server-verified Google identity.

    Returns the auth user id; stores `Tokens` on `request.state.oauth_tokens`.
    Never raises vendor detail upward — only envelope-safe codes.
    """
    from .session import OAuthExchangeFailed

    if not is_wellformed_opaque(state) or not is_wellformed_opaque(code):
        raise _EnvelopeError(ApiError("VALIDATION_FAILED", detail="ARGS"))

    cookie_state = read_cookie(request, OAUTH_STATE_COOKIE_NAME)
    if cookie_state is None or not constant_time_equals(state, cookie_state):
        # missing / mismatched state cookie: never trust the query alone
        raise _EnvelopeError(ApiError("VALIDATION_FAILED", detail="STATE"))

    consumed = await ctx.db.consume_oauth_state(
        sha256_hex(state), now=ctx.clock.now()
    )
    if consumed is None:
        raise _EnvelopeError(ApiError("VALIDATION_FAILED", detail="STATE"))

    try:
        verifier = ctx.cipher.decrypt(
            consumed.code_verifier_ciphertext,
            aad=aad_for(row_hash=consumed.state_hash, token_type="code_verifier"),
        )
    except Exception:
        raise _EnvelopeError(ApiError("INTERNAL_ERROR")) from None

    try:
        tokens = await ctx.gateway.exchange_code(code, verifier)
    except OAuthExchangeFailed:
        raise _EnvelopeError(ApiError("VALIDATION_FAILED", detail="CODE")) from None
    except ApiError as exc:
        raise _EnvelopeError(exc) from None

    # verify the returned access token server-side (sig/iss/aud/exp/role)
    issuer = f"{ctx.config.supabase_url.rstrip('/')}/auth/v1"
    now_epoch = int(ctx.clock.now().timestamp())
    claims = None
    for attempt in (False, True):
        try:
            claims = verify_access_token(
                tokens.access_token,
                jwks=await ctx.jwks.keys(force_refresh=attempt),
                issuer=issuer,
                audience="authenticated",
                now=now_epoch,
            )
            break
        except TokenVerificationError as exc:
            if exc.reason == "unknown_kid" and not attempt:
                continue
            raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="TOKEN")) from None
    assert claims is not None

    try:
        user = await ctx.gateway.fetch_user(tokens.access_token)
    except OAuthExchangeFailed:
        raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="USER")) from None
    except ApiError as exc:
        raise _EnvelopeError(exc) from None

    user_id = str(user.get("id") or "")
    if user_id != claims.subject:  # token<->identity binding, server-side only
        raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="SUBJECT"))

    identities = [
        i
        for i in (user.get("identities") or [])
        if isinstance(i, dict) and i.get("provider") == "google"
    ]
    if len(identities) != 1:
        # exactly one Google identity — never a client-supplied or unverified id
        raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="IDENTITY"))
    google_sub = str(identities[0].get("identity_id") or "")
    if not google_sub:
        raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="IDENTITY"))

    # SA-09: when GoTrue returned the provider id_token, re-verify its claims
    # (iss/aud/exp/nbf/sub; RS256 header enforced) and require that its ``sub``
    # is exactly the server-side identity we bind the session to.
    if tokens.id_token:
        try:
            verified = verify_provider_id_token(
                tokens.id_token,
                issuer=GOOGLE_ISSUER,
                audience=ctx.config.google_client_id,
                now=now_epoch,
                leeway_seconds=ID_TOKEN_LEEWAY_SECONDS,
            )
        except TokenVerificationError:
            _log_identity_refusal("id_token_rejected")
            raise _EnvelopeError(
                ApiError("AUTH_REQUIRED", detail="GOOGLE_SUB")
            ) from None
        if verified.subject != google_sub:
            _log_identity_refusal("id_token_subject_mismatch")
            raise _EnvelopeError(
                ApiError("AUTH_REQUIRED", detail="GOOGLE_SUB")
            ) from None

    status = await ctx.db.get_profile_status(user_id)
    if status == "deleting":
        # deletion in progress: refuse re-login, never leak progress
        raise _EnvelopeError(ApiError("ACCOUNT_DELETING"))
    if status is None:
        try:
            await ctx.gateway.upsert_profile(user_id, google_sub, user.get("email"))
        except ApiError as exc:
            raise _EnvelopeError(exc) from None
        # ``upsert_profile`` swallows a unique-violation 409 (one Google sub
        # may not attach to two users): read the row back and fail closed.
        stored_sub, stored_status = await _read_profile_binding(ctx, user_id)
        if stored_status is None or stored_sub != google_sub:
            _log_identity_refusal("profile_binding_conflict")
            raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="CONFLICT"))
    else:
        # SA-09: relinked/mismatched binding — the stored google_sub must be
        # the identity that just signed in, never a stale or foreign one.
        stored_sub, _ = await _read_profile_binding(ctx, user_id)
        if stored_sub is None or stored_sub != google_sub:
            _log_identity_refusal("profile_binding_mismatch")
            raise _EnvelopeError(ApiError("AUTH_REQUIRED", detail="SUBJECT"))

    request.state.oauth_tokens = tokens
    return user_id


@router.get("/session")
async def auth_session(request: Request) -> JSONResponse:
    ctx = ctx_of(request)
    await guard_auth_ip(request, ctx, "session")

    try:
        ac = await ctx.sessions.resolve(request)
        status = await ctx.db.get_profile_status(ac.user_id)
        if status != "active":
            if status == "deleting":
                await ctx.sessions.drop_user_sessions(ac.user_id)
            raise ApiError("REAUTH_REQUIRED")
        csrf = await ctx.sessions.rotate_csrf(ac)
        await ctx.plane.touch_activity(ac.access_token)
        profile = await ctx.plane.profile(ac.access_token)
        if profile is None:
            raise ApiError("REAUTH_REQUIRED")
        body = {
            "authenticated": True,
            "user": {
                "email": profile.get("email"),
                "name": profile.get("display_name"),
                "createdAt": profile.get("created_at"),
            },
            "csrfToken": csrf,
        }
        return JSONResponse(body)
    except ApiError:
        response = JSONResponse({"authenticated": False})
        SessionService.clear(response)
        return response


@router.post("/signout", status_code=204)
async def auth_signout(request: Request) -> JSONResponse:
    from .security import check_csrf_token

    ctx = ctx_of(request)
    reason = _origin_reason(request, ctx)
    if reason is not None:
        raise ApiError("CSRF_FAILED", detail=reason)

    try:
        ac = await ctx.sessions.resolve(request)
        if not _csrf_ok(request, ac.row.csrf_token_hash):
            raise ApiError("CSRF_FAILED")
        await ctx.sessions.signout(ac)
    except ApiError:
        pass  # idempotent: nothing left to revoke

    response = JSONResponse(status_code=204, content=None)
    SessionService.clear(response)
    return response


def _origin_reason(request, ctx):
    from .security import check_origin

    return check_origin(request, ctx.config)


def _csrf_ok(request, expected_hash: str) -> bool:
    from .security import check_csrf_token

    return check_csrf_token(request, expected_hash)
