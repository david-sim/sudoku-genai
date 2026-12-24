"""S1 cookie handling, CSRF/Origin gate, TrustedHost gate (SA-03 residual),
response security-header policy (§6.5/REQ-021), trusted client-IP hashing
(§5.1/§5.3, SA-10).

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
import os
import re
from typing import Optional, Protocol
from urllib.parse import urlsplit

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
# parity tests. Byte-identical to the approved string in docs/ARCHITECTURE.md
# §6.5; since the single-service fallback (T-052) the app itself applies it to
# every response, API **and** SPA — there is no separate static-service header
# rule anymore. `worker-src`/`child-src` are intentionally absent: same-origin
# module workers fall back to `script-src 'self'`, which is exactly how Vite
# emits the production puzzle-generation worker chunk (`new Worker(new URL(...))`).
CSP_POLICY = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' "
    "data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
    "form-action 'self'; base-uri 'self'; object-src 'none'; "
    "upgrade-insecure-requests"
)

# Baseline headers on **every** BFF response (success, redirect, error). Since
# the single-service fallback (T-052/T-053, §16.10.2.2) this app also serves
# the SPA, so `app.main.api_guard` overrides the cache class per path:
# /api/* keeps these `no-store`/`Pragma` values unchanged; SPA documents and
# assets get SPA_DOC/ASSET_CACHE_CONTROL below. ``Referrer-Policy`` here is
# ``no-referrer``, strictly stronger than the §6.5 document baseline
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

# --- SPA cache classes (single-service fallback, T-052/T-053) ------------------
# Byte-identical to the retired static-service blueprint rules (index.html
# no-cache; content-hashed /assets/* immutable one year). api_guard applies
# them by request path: documents/shell -> SPA_DOC_CACHE_CONTROL (revalidate
# every load so deploys land immediately), real hashed assets ->
# SPA_ASSET_CACHE_CONTROL (+ Pragma removed — it is an API-compat header with
# no meaning for cacheable documents). /api/* keeps no-store + Pragma above.
SPA_DOC_CACHE_CONTROL = "no-cache"
SPA_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable"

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


# --- TrustedHost gate (SA-03 residual, REQ-021/REQ-083) -----------------------

# Only the single approved app-origin authority is a valid Host. A mismatched
# Host never reaches routing/logging/`request.url` consumers: it would poison
# ``request.url`` and the access log (SA-03 residual). This gate is Host-only;
# the exact-Origin mutation check above is deliberately unchanged, and the
# posture stays same-origin / no-CORS.
_MAX_HOST_LEN = 253  # RFC 1035 total FQDN length bound (log-poisoning guard)
_DEFAULT_PORTS = {"http": 80, "https": 443}
_AUTHORITY_SHAPE_RE = re.compile(
    r"^\[[0-9a-f:.]+\]$|^[a-z0-9]([a-z0-9._-]{0,251}[a-z0-9])?$"
)


def _normalize_authority(value: str, *, default_port: Optional[int]) -> str | None:
    """Canonical ``host[:port]`` for a Host/origin authority; ``None`` if malformed.

    Rejects control characters, userinfo, path/query/fragment remnants,
    over-length values and invalid ports; lowercases the host, strips one
    trailing root dot, brackets IPv6 literals, and drops an explicit port that
    equals the scheme's default.
    """
    stripped = value.strip()
    if (
        not stripped
        or len(stripped) > _MAX_HOST_LEN
        or any(ord(ch) <= 32 or ord(ch) == 127 for ch in stripped)
        or "@" in stripped
        or "\\" in stripped
    ):
        return None
    try:
        parts = urlsplit("//" + stripped)
        host = parts.hostname  # lowercased, IPv6 brackets stripped
        port = parts.port      # raises ValueError on a malformed port
    except ValueError:
        return None
    if host is None or parts.path != "" or parts.query or parts.fragment:
        return None
    host = host.rstrip(".").lower()
    if not host:
        return None
    if ":" in host:  # IPv6 literal
        host = "[" + host + "]"
    if not _AUTHORITY_SHAPE_RE.match(host):
        return None
    if port is None or port == default_port:
        return host
    return f"{host}:{port}"


def approved_host_authority(app_origin: str) -> str | None:
    """Canonical host[:port] of the approved app origin; ``None`` if unusable.

    Fail-closed: an empty, non-http(s) or malformed origin yields no approved
    authority, so every request is rejected until the deployment is fixed.
    """
    if not app_origin:
        return None
    try:
        origin = urlsplit(app_origin)
    except ValueError:
        return None
    if origin.scheme not in ("http", "https") or not origin.netloc:
        return None
    return _normalize_authority(
        origin.netloc, default_port=_DEFAULT_PORTS[origin.scheme]
    )


def check_trusted_host(request: Request, config: Config) -> str | None:
    """Single-host TrustedHost check. ``None`` = accepted, else reject reason.

    Exactly one ``Host`` header must be present (missing or duplicated — the
    request-smuggling shape — is rejected) and it must canonicalize to the
    approved app-origin authority. The caller answers 400 VALIDATION_FAILED
    with detail ``HOST``.
    """
    if not config.app_origin:
        return "HOST"
    approved = approved_host_authority(config.app_origin)
    if approved is None:
        return "HOST"
    presented = request.headers.getlist("host")
    if len(presented) != 1:
        return "HOST"
    scheme = urlsplit(config.app_origin).scheme
    normalized = _normalize_authority(
        presented[0], default_port=_DEFAULT_PORTS.get(scheme)
    )
    if normalized is None or normalized != approved:
        return "HOST"
    return None


# --- trusted client IP (§16.10.3.4, SA-10 forged-XFF remediation) ------------

# Trust model — **one** upstream proxy hop, explicitly configured:
#
# * ``TRUSTED_PROXY_IP`` (environment) names the single address of the
#   provider-managed proxy that connects to this service. X-Forwarded-For is
#   consulted **only** when the socket peer equals that address; client-
#   supplied XFF from any other peer is ignored.
# * Fail-closed: unset, empty, ambiguous (lists, CIDR ranges, wildcards,
#   whitespace) or non-IP values mean "no trusted proxy" — the socket peer is
#   used and XFF never influences a bucket key.
# * When trusted, only the **right-most** XFF entry is used: that is the
#   address the trusted proxy itself appended. Earlier entries are
#   attacker-controlled (a spoofed "first hop") and can never rotate or poison
#   a bucket.
#
# The resolved value is only ever HMAC-hashed into rate-bucket keys — never
# logged or stored raw.
_UNKNOWN_IP = "unknown"
TRUSTED_PROXY_ENV = "TRUSTED_PROXY_IP"
# Synthetic local peers used by the dev server / Starlette TestClient; mirrors
# the ASGI test peer so the trusted path is exercisable without a real proxy.
_LOCAL_TEST_PEERS = ("localhost", "testclient")


def _is_ip_literal(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return False
    return True


def _parse_trusted_proxy(raw: str) -> str | None:
    """Validate one trusted-proxy value; ``None`` (fail-closed) unless it is a
    single IP literal (or the synthetic local test peer)."""
    value = (raw or "").strip().lower()
    if (
        not value
        or "," in value          # multiple hops — ambiguous
        or any(ch.isspace() for ch in value)
        or "*" in value          # wildcard — unbounded trust
        or "/" in value          # CIDR/range — not a single hop
        or "%" in value          # IPv6 scope-id — never a socket-peer form
    ):
        return None
    if _is_ip_literal(value) or value in _LOCAL_TEST_PEERS:
        return value
    return None


def trusted_proxy_peer(env: dict[str, str] | None = None) -> str | None:
    """The configured trusted-proxy peer address from the environment.

    Reads :data:`TRUSTED_PROXY_ENV`; returns ``None`` when unset/ambiguous
    (SA-10 fail-closed). No secrets are involved; nothing hardcoded.
    """
    source = os.environ if env is None else env
    return _parse_trusted_proxy(source.get(TRUSTED_PROXY_ENV, ""))


def resolve_client_ip(
    request: Request, *, trusted_proxy: Optional[str] = None
) -> str:
    """Client IP for HMAC-hashed rate buckets, from the trusted hop only.

    ``trusted_proxy`` overrides the environment knob for direct unit use;
    it passes through the same fail-closed validation. See the trust model
    above — the first XFF entry is never trusted (SA-10).
    """
    peer = request.client.host if request.client is not None else None
    if not peer:
        return _UNKNOWN_IP
    proxy = (
        trusted_proxy_peer() if trusted_proxy is None
        else _parse_trusted_proxy(trusted_proxy)
    )
    if proxy is None or peer.lower() != proxy:
        # No trusted proxy configured, or the socket peer is not it: any
        # X-Forwarded-For present is attacker-supplied — ignore it entirely.
        return peer
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        entries = [entry.strip() for entry in forwarded.split(",") if entry.strip()]
        if entries and _is_ip_literal(entries[-1]):
            return entries[-1]  # right-most = appended by the trusted proxy
    return peer


def ip_bucket_key(ip_hash_key: bytes, route: str, client_ip: str) -> str:
    """HMAC-SHA-256 bucket key (64 hex chars, as app_private.rate_limits CHECK)."""
    from lib.crypto import hmac_sha256_hex

    return hmac_sha256_hex(ip_hash_key, f"{route}|{client_ip}")


def user_bucket_key(ip_hash_key: bytes, route_class: str, user_id: str) -> str:
    """HMAC key for per-user buckets — the raw user id is never a DB key."""
    from lib.crypto import hmac_sha256_hex

    return hmac_sha256_hex(ip_hash_key, f"{route_class}|{user_id}")
