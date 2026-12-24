"""REQ-021/REQ-083 (T-017, updated T-053): CSP & security headers and cache policy.

Single-service reality (T-052/T-053): the FastAPI app is the ONE delivery
surface. Every response — /api/* JSON/redirects and the mounted SPA
(documents, shell fallback, hashed assets) — carries the exact approved §6.5
CSP, nosniff, X-Frame-Options, Permissions-Policy, COOP/CORP same-origin,
with the cache-class split applied by path in `api_guard`:
/api/* strict no-store + Pragma (unchanged), SPA documents no-cache, and
/assets/* one-year immutable (Pragma dropped, per the design constants below).
HSTS only in production; no CORS headers anywhere; no second service, no
rewrite routes and no CDN header rules exist in render.yaml anymore — the app
owns the policy, and `test_spa_serving.py` proves it on real SPA responses.

Deterministic; no network/DB/external calls (fakes from support.app_factory).
"""

from __future__ import annotations

from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
import yaml

from app.security import (
    API_SECURITY_HEADERS,
    CSP_POLICY,
    HSTS_VALUE,
    SPA_ASSET_CACHE_CONTROL,
    SPA_DOC_CACHE_CONTROL,
)
from lib.config import LIMITS
from support.app_factory import APP_ORIGIN, build_bundle, state_from_authorize

REPO_ROOT = Path(__file__).resolve().parents[2]

# --- approved values (docs/ARCHITECTURE.md §6.5, verbatim) --------------------
APPROVED_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' "
    "data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
    "form-action 'self'; base-uri 'self'; object-src 'none'; "
    "upgrade-insecure-requests"
)
APPROVED_PERMISSIONS = "camera=(), microphone=(), geolocation=()"
# The §6.5 document baseline; the API may only match it or be stricter.
DOC_REFERRER_BASELINE = "strict-origin-when-cross-origin"
STRICTER_REFERRERS = {DOC_REFERRER_BASELINE, "no-referrer"}


def parse_csp(csp: str) -> dict[str, str]:
    directives: dict[str, str] = {}
    for part in csp.split(";"):
        tokens = part.split()
        if tokens:
            directives[tokens[0]] = " ".join(tokens[1:])
    return directives


@pytest.fixture(scope="module")
def render_raw() -> str:
    return (REPO_ROOT / "render.yaml").read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def render(render_raw: str) -> dict:
    return yaml.safe_load(render_raw)


# ---------------------------------------------------------------------------
# BFF: CSP on every response shape
# ---------------------------------------------------------------------------


def _assert_full_policy(resp, *, environment: str = "test") -> None:
    h = resp.headers
    assert h["content-security-policy"] == CSP_POLICY
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"
    assert h["referrer-policy"] in STRICTER_REFERRERS
    assert h["permissions-policy"] == APPROVED_PERMISSIONS
    assert h["cross-origin-opener-policy"] == "same-origin"
    assert h["cross-origin-resource-policy"] == "same-origin"
    assert h["cache-control"] == "no-store"
    assert h["pragma"] == "no-cache"
    hsts = h.get("strict-transport-security")
    if environment == "production":
        assert hsts == HSTS_VALUE
    else:
        assert hsts is None


def test_csp_constant_equals_approved_design_string():
    assert CSP_POLICY == APPROVED_CSP
    assert API_SECURITY_HEADERS["Content-Security-Policy"] == APPROVED_CSP


def test_csp_forbids_unsafe_tokens_wildcards_and_external_sources():
    d = parse_csp(CSP_POLICY)
    assert "unsafe-inline" not in CSP_POLICY
    assert "unsafe-eval" not in CSP_POLICY
    assert d["default-src"] == "'self'"
    assert d["script-src"] == "'self'"
    assert d["style-src"] == "'self'"
    assert d["connect-src"] == "'self'"          # no external API hosts
    assert d["img-src"] == "'self' data:"        # data: only for images
    assert d["font-src"] == "'self'"
    assert d["frame-ancestors"] == "'none'"
    assert d["form-action"] == "'self'"
    assert d["base-uri"] == "'self'"
    assert d["object-src"] == "'none'"
    for name, sources in d.items():
        assert "*" not in sources, f"{name}: wildcard source"
        assert "http://" not in sources and "https://" not in sources, name
        assert "blob:" not in sources and "filesystem:" not in sources, name


def test_csp_permits_vite_module_worker_without_relaxation():
    """Same-origin worker chunk loading must not need unsafe/blob sources.

    Vite emits `new Worker(new URL('../workers/puzzle.worker.ts', ...))` as a
    regular same-origin module chunk; with no worker-src/child-src directive
    the fetch falls back to `script-src 'self'` — allowed. Guard: the directive
    must stay absent (fallback intact) and the source must not switch to an
    inlined blob worker, which strict CSP would block.
    """
    d = parse_csp(CSP_POLICY)
    assert "worker-src" not in d and "child-src" not in d
    hook = REPO_ROOT / "src" / "hooks" / "usePuzzleGeneration.ts"
    src = hook.read_text(encoding="utf-8")
    assert "new Worker(" in src and "new URL(" in src
    offenders = [
        p for p in (REPO_ROOT / "src").rglob("*.ts*")
        if "?worker&inline" in p.read_text(encoding="utf-8")
    ]
    assert offenders == [], f"inlined blob workers would break strict CSP: {offenders}"


def test_success_and_error_and_redirect_responses_all_policy(bundle):
    from fastapi.testclient import TestClient

    csrf = bundle.login("alice")
    ok = bundle.client.get("/api/v1/me")
    assert ok.status_code == 200
    _assert_full_policy(ok)

    anon = TestClient(bundle.app, base_url=APP_ORIGIN)
    unauthorized = anon.get("/api/v1/me")
    assert unauthorized.status_code == 401
    _assert_full_policy(unauthorized)

    not_found = bundle.client.get("/api/nope")
    assert not_found.status_code == 404
    _assert_full_policy(not_found)

    # Method mismatch is deliberately folded into the 400 VALIDATION_FAILED
    # envelope (detail=METHOD) — one safe shape for every failure (§4.1).
    method_not_allowed = bundle.client.post("/api/auth/start")
    assert method_not_allowed.status_code == 400
    assert method_not_allowed.json()["error"]["detail"] == "METHOD"
    _assert_full_policy(method_not_allowed)

    # body over the hard 65,536-byte cap: middleware short-circuit (413)
    oversized = bundle.client.put(
        "/api/v1/sessions/00000000-0000-4000-8000-000000000000",
        content=b"x" * (LIMITS.MAX_PAYLOAD_BYTES + 1),
        headers={**bundle.headers(csrf), "Idempotency-Key": "hdr-413"},
    )
    assert oversized.status_code == 413
    _assert_full_policy(oversized)

    # validation failure via route/exception-handler path
    bad = bundle.client.put(
        "/api/v1/sessions/00000000-0000-4000-8000-000000000000",
        json={"nope": 1},
        headers={**bundle.headers(csrf), "Idempotency-Key": "hdr-400"},
    )
    assert bad.status_code in (400, 401)  # route validation/session order; headers identical
    _assert_full_policy(bad)


# ---------------------------------------------------------------------------
# BFF: no-store on API/auth/session responses; OAuth routes unaffected
# ---------------------------------------------------------------------------


def test_api_auth_session_responses_are_no_store(bundle):
    csrf = bundle.login("alice")
    for resp in (
        bundle.client.get("/api/auth/session"),                    # 200 JSON
        bundle.client.get("/api/v1/me", headers={"Origin": APP_ORIGIN}),
        bundle.client.put("/api/v1/sessions/missing", json={},     # 4xx
                          headers=bundle.headers(csrf)),
    ):
        assert resp.headers["cache-control"] == "no-store"
        assert resp.headers["pragma"] == "no-cache"


def test_oauth_start_and_callback_keep_policy_and_return_route(bundle):
    uid = bundle.sb.create_user("carol")
    start = bundle.client.get(
        "/api/auth/start", headers={"Origin": APP_ORIGIN}, follow_redirects=False
    )
    assert start.status_code == 302
    _assert_full_policy(start)
    loc = urlparse(start.headers["location"])
    assert loc.scheme == "https"  # vendor authorize endpoint (fake host in tests)
    assert loc.path.startswith("/auth/v1/authorize")
    assert "__Host-oauth-state" in ";".join(start.headers.get_list("set-cookie"))

    q = parse_qs(loc.query)
    code = bundle.sb.seed_code(uid, q["code_challenge"][0])
    cb = bundle.client.get(
        "/api/auth/callback",
        params={"code": code, "state": state_from_authorize(start.headers["location"])},
        follow_redirects=False,
    )
    assert cb.status_code == 303
    _assert_full_policy(cb)
    # return route back to the SPA document (same origin since T-053; the 303's
    # own §6.5 headers never block a navigation)
    assert cb.headers["location"] == f"{APP_ORIGIN}/"
    cookies = ";".join(cb.headers.get_list("set-cookie"))
    assert "__Host-session=" in cookies  # cookie flow untouched by header work
    session = bundle.client.get("/api/auth/session")
    assert session.status_code == 200 and session.json()["authenticated"] is True
    _assert_full_policy(session)


def test_oauth_callback_failure_keeps_policy(bundle):
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": "x" * 40, "state": "y" * 40},
        follow_redirects=False,
    )
    assert resp.status_code == 400
    _assert_full_policy(resp)
    assert resp.json()["error"]["code"] == "VALIDATION_FAILED"


# ---------------------------------------------------------------------------
# BFF: HSTS gating (prod HTTPS only)
# ---------------------------------------------------------------------------


def test_hsts_absent_outside_production(bundle):
    resp = bundle.client.get("/api/v1/me")
    assert "strict-transport-security" not in resp.headers


def test_hsts_present_max_age_in_production_https():
    prod = build_bundle(
        environment="production", app_origin="https://sudoku-genai.onrender.com"
    )
    assert prod.config.environment == "production"
    assert prod.config.app_origin.startswith("https://")  # loader fail-closed
    resp = prod.client.get("/api/auth/session")
    _assert_full_policy(resp, environment="production")
    assert resp.headers["strict-transport-security"] == "max-age=31536000"
    assert "includeSubDomains" not in resp.headers["strict-transport-security"]


# ---------------------------------------------------------------------------
# No CORS — same-origin only (§16.10.3.3, REQ-083)
# ---------------------------------------------------------------------------

CORS_PROBE_REQUESTS = [
    ("GET", "/api/v1/me", {}),
    ("GET", "/api/auth/session", {"Origin": "https://evil.example"}),
    ("POST", "/api/auth/signout", {"Origin": "https://evil.example"}),
    ("GET", "/api/nope", {"Origin": "https://evil.example"}),
]


@pytest.mark.parametrize("method,path,headers", CORS_PROBE_REQUESTS)
def test_no_cors_headers_on_any_response(bundle, method, path, headers):
    resp = bundle.client.request(method, path, headers=headers)
    assert not [k for k in resp.headers if k.lower().startswith("access-control-")]


def test_no_cors_middleware_wired():
    source = (REPO_ROOT / "api" / "app" / "main.py").read_text(encoding="utf-8")
    assert "CORSMiddleware" not in source
    assert "add_middleware" not in source


# ---------------------------------------------------------------------------
# Single-service blueprint (render.yaml): one app-owned surface, cache classes
# ---------------------------------------------------------------------------


def test_render_blueprint_is_single_web_service(render: dict):
    """No static service, no routes, no CDN header rules (SA-13 resolution)."""
    services = render["services"]
    assert [s["name"] for s in services] == ["sudoku-genai-api"]
    api = services[0]
    assert api["type"] == "web" and api["runtime"] == "python"
    assert api["region"] == "frankfurt"
    assert api["autoDeployTrigger"] == "off"
    for retired in ("routes", "headers", "staticPublishPath", "rootDir"):
        assert retired not in api, f"{retired}: single-service blueprint owns none"
    assert not [s for s in services if s.get("runtime") == "static"]
    assert not [s for s in services if s.get("type") == "cron"]
    assert render.get("databases") == []


def test_render_app_origin_is_the_single_origin(render: dict):
    api = next(s for s in render["services"] if s["name"] == "sudoku-genai-api")
    env = {e["key"]: e.get("value") for e in api["envVars"]}
    assert env["APP_ORIGIN"] == "https://sudoku-genai.onrender.com"
    # the deployed BFF host IS the origin: SPA + /api from one place, so no
    # rewrite proxy can diverge Host/Origin (SA-13).
    assert "sudoku-genai-nl7w" not in env["APP_ORIGIN"]


def test_render_bff_csp_remains_the_single_approved_string():
    """SPA and API share ONE CSP — now enforced in one place (app.security).

    The retired blueprint carried a byte-identical static rule; with the app
    serving every response, the constant is the only source and test_spa_
    serving proves it lands on HTML/asset responses. No unsafe tokens, no
    wildcards, no external origins in the constant itself.
    """
    assert CSP_POLICY == APPROVED_CSP
    d = parse_csp(CSP_POLICY)
    assert "unsafe-inline" not in CSP_POLICY and "unsafe-eval" not in CSP_POLICY
    for name, sources in d.items():
        assert "*" not in sources, name
        assert not any(
            s.startswith(("http://", "https://", "blob:", "filesystem:"))
            for s in sources.split()
        ), name


def test_render_cache_classes_via_app_constants():
    """The retired blueprint's index-no-cache/assets-immutable rules now live
    as the SPA_DOC/ASSET constants applied by api_guard (behaviour is pinned
    response-by-response in test_spa_serving.py)."""
    assert SPA_DOC_CACHE_CONTROL == "no-cache"
    assert SPA_ASSET_CACHE_CONTROL == "public, max-age=31536000, immutable"
    # /api policy is untouched by the split
    assert API_SECURITY_HEADERS["Cache-Control"] == "no-store"
    assert API_SECURITY_HEADERS["Pragma"] == "no-cache"


def test_render_blueprint_has_no_cors_rules(render: dict):
    for service in render["services"]:
        for header in service.get("headers") or []:
            assert not header["name"].lower().startswith("access-control-"), (
                service.get("name"), header["name"]
            )
