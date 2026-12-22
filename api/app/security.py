"""S1 cookie handling, CSRF/Origin gate, response security-header policy
(§6.5/REQ-021), trusted client-IP hashing (§5.1/§5.3).

Approved session model S1 (§4.2/§5, ADR-2/ADR-8): the browser holds **only** an
opaque ``__Host-session`` cookie — ``HttpOnly; Secure; SameSite=Lax; Path=/``
with **no** ``Domain`` attribute — plus a ``__Host-oauth-state`` cookie during
sign-in. Access/refresh tokens never reach the browser, and the CSRF token is
returned only by the authenticated session-bootstrap response (memory-only).

There is deliberately **no CORS middleware** anywhere in this app: the SPA is
same-origin (§16.10.3.3).
"""

from __future__ import annotations

import hmac
import ipaddress
import re
from typing import Protocol

from starlette.requests import Request
from starlette.responses import Response

from lib.config import Config
from lib.crypto import new_opaque_token, sha256_hex

# --- cookie names / attributes (§5.1) ----------------------------------------

SESSION_COOKIE_NAME = "__Host-session"
OAUTH_STATE_COOKIE_NAME = "__Host-oauth-state"
CSRF_HEADER = "x-csrf-token"
SESSION_COOKIE_MAX_AGE = 30 * 24 * 3600   # 2,592,000 s — absolute lifetime
OAUTH_STATE_COOKIE_MAX_AGE = 600          # 10 minutes

# base64url of 32 bytes (43 chars); OAuth state and PKCE verifier share the shape.
_OPAQUE_RE = re.compile(r"^[A-Za-z0-9_\-]{32,128}$")


def new_opaque_value() -> str:
    """32 CSPRNG bytes, base64url — session id, CSRF token, OAuth state."""
    return new_opaque_token()


def is_wellformed_opaque(value: object) -> bool:
    return isinstance(value, str) and bool(_OPAQUE_RE.match(value))


def set_host_cookie(
    response: Response, name: str, value: str, *, max_age: int, http_only: bool = True
) -> None:
    """Host-only cookie: no ``Domain``, ``Path=/``, ``Secure``, ``SameSite=Lax``.

    The ``__Host-`` prefix is required by §5.1; passing ``domain=None`` keeps the
    cookie host-only (a ``Domain`` attribute would invalidate the prefix).
    """
    response.set_cookie(
        key=name,
        value=value,
        max_age=max_age,
        path="/",
        secure=True,
        httponly=http_only,
        samesite="lax",
        domain=None,
    )


def set_session_cookie(response: Response, session_id: str) -> None:
    set_host_cookie(
        response, SESSION_COOKIE_NAME, session_id, max_age=SESSION_COOKIE_MAX_AGE
    )


def set_oauth_state_cookie(response: Response, state: str) -> None:
    set_host_cookie(
        response, OAUTH_STATE_COOKIE_NAME, state, max_age=OAUTH_STATE_COOKIE_MAX_AGE
    )


def clear_cookie(response: Response, name: str) -> None:
    """Clearing uses ``Max-Age=0`` (§5.1) with identical attributes."""
    set_host_cookie(response, name, "", max_age=0)


def read_cookie(request: Request, name: str) -> str | None:
    value = request.cookies.get(name)
    if not value or not is_wellformed_opaque(value):
        return None
    return value


# --- response security-header policy (§6.5, REQ-021/REQ-083) ------------------

# Single source of truth for the BFF middleware (app.main) and the blueprint
# parity test. Byte-identical to the approved string in docs/ARCHITECTURE.md
# §6.5 and the render.yaml static-service rule (test_security_headers asserts
# both). `worker-src`/`child-src` are intentionally absent: same-origin module
# workers fall back to `script-src 'self'`, which is exactly how Vite emits the
# production puzzle-generation worker chunk (`new Worker(new URL(...))`).
CSP_POLICY = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' "
    "data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
    "form-action 'self'; base-uri 'self'; object-src 'none'; "
    "upgrade-insecure-requests"
)

# Baseline headers on **every** BFF response (success, redirect, error). The BFF
# only ever serves /api/* JSON/redirects — SPA/HTML documents come from the
# static origin with the §6.5 policy via render.yaml. ``Referrer-Policy`` here
# is ``no-referrer``, strictly stronger than the §6.5 document baseline
# (``strict-origin-when-cross-origin``); the stricter value is pinned by the
# existing error-envelope contract (tests/test_error_envelope.py) and never
# weakens the approved posture.
API_SECURITY_HEADERS: dict[str, str] = {
    "Content-Security-Policy": CSP_POLICY,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
}

# HSTS max-age (seconds) — §6.5: prod HTTPS only. In production the config
# loader fail-closes on non-https APP_ORIGIN/SUPABASE_URL, so
# ``environment == "production"`` is the HTTPS guarantee; emitting HSTS on
# plain-HTTP dev/test responses would be ignored by clients anyway.
HSTS_VALUE = "max-age=31536000"   # no includeSubDomains yet (§6.5 subdomain audit open)


def api_security_headers(environment: str) -> dict[str, str]:
    """Full header map for one response given the configured environment."""
    headers = dict(API_SECURITY_HEADERS)
    if environment == "production":
        headers["Strict-Transport-Security"] = HSTS_VALUE
    return headers


# --- CSRF / Origin gate (§5.3, §16.10.3.3) ------------------------------------


class HasHeaders(Protocol):
    headers: dict[str, str]


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def csrf_token_hash(token: str) -> str:
    return sha256_hex(token)


def check_origin(request: Request, config: Config) -> str | None:
    """Exact ``Origin == APP_ORIGIN``; missing/wrong/`Sec-Fetch-Site` mismatch -> reason."""
    origin = request.headers.get("origin")
    if origin is None or origin != config.app_origin:
        return "ORIGIN"
    sec_fetch = request.headers.get("sec-fetch-site")
    if sec_fetch is not None and sec_fetch != "same-origin":
        return "SEC_FETCH_SITE"
    return None


def check_csrf_token(request: Request, expected_hash: str) -> bool:
    token = request.headers.get(CSRF_HEADER)
    if not is_wellformed_opaque(token):
        return False
    assert isinstance(token, str)
    return constant_time_hash(sha256_hex(token), expected_hash)


def constant_time_hash(a: str, b: str) -> bool:
    return hmac.compare_digest(a, b)


def content_type_is_json(request: Request) -> bool:
    value = request.headers.get("content-type") or ""
    media = value.split(";", 1)[0].strip().lower()
    return media == "application/json"


# --- trusted client IP (§16.10.3.4, forged-XFF rule) -------------------------

# Only the immediately-connected, provider-managed proxy hop is trusted. When the
# socket peer is a public address (direct request), X-Forwarded-For is ignored.
_UNKNOWN_IP = "unknown"


def _is_private_peer(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host in ("localhost", "testclient")
    return (
        address.is_loopback
        or address.is_private
        or address.is_link_local
        or address.is_unspecified
    )


def resolve_client_ip(request: Request) -> str:
    """Best-effort client IP for HMAC-hashed buckets. Never logged, never stored raw."""
    peer = request.client.host if request.client is not None else None
    if not peer:
        return _UNKNOWN_IP
    if _is_private_peer(peer):
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            first = forwarded.split(",")[0].strip()
            try:
                ipaddress.ip_address(first)
            except ValueError:
                return peer
            return first
        return peer
    return peer


def ip_bucket_key(ip_hash_key: bytes, route: str, client_ip: str) -> str:
    """HMAC-SHA-256 bucket key (64 hex chars, as app_private.rate_limits CHECK)."""
    from lib.crypto import hmac_sha256_hex

    return hmac_sha256_hex(ip_hash_key, f"{route}|{client_ip}")


def user_bucket_key(ip_hash_key: bytes, route_class: str, user_id: str) -> str:
    """HMAC key for per-user buckets — the raw user id is never a DB key."""
    from lib.crypto import hmac_sha256_hex

    return hmac_sha256_hex(ip_hash_key, f"{route_class}|{user_id}")
