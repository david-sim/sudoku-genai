"""REQ-086/REQ-040/REQ-083 (T-053): single-service SPA serving + cache split.

Implements the ten acceptance cases from the T-052 design (§16.10.2.2 fallback,
resolving the SA-13 live rewrite-proxy Host/Origin failure). A fake dist lives
under tmp_path (index.html, assets/app-abc123.js, favicon.ico) and is passed
via the app_factory `static_dir` seam, so the tests never depend on a real
frontend build:

1. GET / serves index.html (200 text/html, no-cache, full §6.5 headers).
2. Unknown client-side routes (/play/abc) fall back to the shell; real files
   (favicon.ico, /index.html) win over the fallback.
3. /api, /api/* misses stay JSON 404 (never the shell), no-store intact.
4. /api/auth/session still serves JSON with the SPA mounted.
5. /assets/* real files: 200, javascript, immutable one year, Pragma dropped.
6. /assets/missing -> JSON 404 (no shell masking).
7. Path traversal (%2f-encoded, and under /assets/) cannot leak files outside
   dist. Design-note: the decoded root-level traversal path is just another
   unknown SPA route, so the approved handler returns the shell (200) — the
   invariant is that the external file's content is never served. The packet
   case list wrote "404"; the leak-guard assertion below holds under either
   reading (asserted no-leak + shell-or-JSON, not a bare 404).
8. Non-GET to an SPA path returns the JSON error envelope, never the shell.
   (Design-note: StaticFiles raises 405, but the repo-wide §4.1 policy folds
   method mismatch into 400 VALIDATION_FAILED detail=METHOD — identical to the
   pinned /api behaviour; the packet's "405" label is superseded by that
   existing envelope, asserted here as its actual 400 shape.)
9. No dist (static_dir points nowhere) -> SPA disabled, GET / is JSON 404,
   startup succeeds.
10. Bad Host is rejected 400 before any SPA serving (SA-03 gate unchanged).

Deterministic; no network/DB (fakes from support.app_factory).
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.security import (
    CSP_POLICY,
    SPA_ASSET_CACHE_CONTROL,
    SPA_DOC_CACHE_CONTROL,
)
from app.static import is_api_path, is_asset_path, resolve_dist_dir
from support.app_factory import APP_ORIGIN, build_bundle

INDEX_HTML = (
    "<!doctype html>\n<html><head><title>sudoku</title></head>"
    "<body>SPA-SHELL</body></html>\n"
)
APP_JS = "console.log('content-hashed-asset');\n"
FAKE_ICO = b"\x00\x00\x10\x00favicon-bytes"
SECRET_CONTENT = "TOP-SECRET-NEVER-SERVE"


@pytest.fixture()
def dist(tmp_path: Path) -> Path:
    """Fake frontend build: index shell, hashed asset, one real loose file.
    Written with newline='' so the bytes are LF on every platform (a real
    Vite dist is LF), making the shell/asset equality assertions portable."""
    d = tmp_path / "dist"
    (d / "assets").mkdir(parents=True)
    (d / "index.html").write_text(INDEX_HTML, encoding="utf-8", newline="")
    (d / "assets" / "app-abc123.js").write_text(APP_JS, encoding="utf-8", newline="")
    (d / "favicon.ico").write_bytes(FAKE_ICO)
    # A file OUTSIDE dist that traversal attempts must never be able to read.
    (tmp_path / "secret").write_text(SECRET_CONTENT, encoding="utf-8", newline="")
    return d


@pytest.fixture()
def spa(dist: Path):
    return build_bundle(static_dir=dist)


def _assert_spa_document_headers(resp, *, cache: str = SPA_DOC_CACHE_CONTROL) -> None:
    h = resp.headers
    assert h["cache-control"] == cache
    assert "pragma" not in h  # Pragma is the /api-compat header; dropped here
    assert h["content-security-policy"] == CSP_POLICY
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"
    assert h["referrer-policy"] in {
        "no-referrer", "strict-origin-when-cross-origin",
    }
    assert h["cross-origin-opener-policy"] == "same-origin"
    assert h["cross-origin-resource-policy"] == "same-origin"
    assert "permissions-policy" in h


# --- case 1: root serves the shell with document-class headers -----------------


def test_root_serves_index_with_doc_headers(spa):
    resp = spa.client.get("/")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/html")
    assert resp.text == INDEX_HTML
    _assert_spa_document_headers(resp)
    assert "x-request-id" in resp.headers


# --- case 2: client-side routes fall back; real files win ----------------------


def test_client_side_route_falls_back_to_shell(spa):
    resp = spa.client.get("/play/abc")
    assert resp.status_code == 200
    assert resp.text == INDEX_HTML
    _assert_spa_document_headers(resp)


def test_real_files_win_over_the_fallback(spa):
    ico = spa.client.get("/favicon.ico")
    assert ico.status_code == 200
    assert ico.content == FAKE_ICO  # not the shell
    page = spa.client.get("/index.html")
    assert page.status_code == 200
    assert page.text == INDEX_HTML


# --- case 3: API misses are JSON, never the shell ------------------------------


@pytest.mark.parametrize("path", ["/api/nope", "/api", "/api/v1/unknown"])
def test_api_misses_are_json_404_not_the_shell(spa, path):
    resp = spa.client.get(path)
    assert resp.status_code == 404
    assert resp.headers["content-type"].startswith("application/json")
    assert resp.json()["error"]["code"] == "NOT_FOUND"
    assert "SPA-SHELL" not in resp.text
    # /api keeps the untouched §6.5 API cache policy
    assert resp.headers["cache-control"] == "no-store"
    assert resp.headers["pragma"] == "no-cache"


# --- case 4: session bootstrap unaffected by the mount --------------------------


def test_api_auth_session_still_serves_json(spa):
    resp = spa.client.get("/api/auth/session")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/json")
    assert resp.json()["authenticated"] is False  # no cookie on this client
    assert resp.headers["cache-control"] == "no-store"
    assert resp.headers["pragma"] == "no-cache"
    assert "SPA-SHELL" not in resp.text


# --- case 5: hashed assets immutable ---------------------------------------------


def test_hashed_asset_served_immutable(spa):
    resp = spa.client.get("/assets/app-abc123.js")
    assert resp.status_code == 200
    assert "javascript" in resp.headers["content-type"]
    assert resp.text == APP_JS
    assert resp.headers["cache-control"] == SPA_ASSET_CACHE_CONTROL
    assert SPA_ASSET_CACHE_CONTROL == "public, max-age=31536000, immutable"
    assert "pragma" not in resp.headers
    # security headers ride on every response regardless of class
    assert resp.headers["content-security-policy"] == CSP_POLICY
    assert resp.headers["x-content-type-options"] == "nosniff"


# --- case 6: missing asset -> JSON 404 --------------------------------------------


def test_missing_asset_is_json_404_not_the_shell(spa):
    resp = spa.client.get("/assets/missing.js")
    assert resp.status_code == 404
    assert resp.headers["content-type"].startswith("application/json")
    assert resp.json()["error"]["code"] == "NOT_FOUND"
    assert "SPA-SHELL" not in resp.text


# --- case 7: traversal cannot escape dist ------------------------------------------


def test_encoded_traversal_leaks_nothing_outside_dist(spa):
    # See module docstring case 7: the decoded path is a normal unknown SPA
    # route under the approved handler rules, so the pinned invariant is
    # "the external file is never served" — 200 here can only mean shell.
    resp = spa.client.get("/..%2fsecret")
    assert resp.status_code in (200, 404)
    assert SECRET_CONTENT not in resp.text
    if resp.status_code == 200:
        assert resp.text == INDEX_HTML  # shell, not an escaped file
        _assert_spa_document_headers(resp)


def test_asset_traversal_is_json_404(spa):
    resp = spa.client.get("/assets/..%2f..%2fetc%2fpasswd")
    assert resp.status_code == 404
    assert resp.headers["content-type"].startswith("application/json")
    assert resp.json()["error"]["code"] == "NOT_FOUND"
    assert SECRET_CONTENT not in resp.text


# --- case 8: mutations never reach the shell ----------------------------------------


def test_post_to_spa_path_is_json_envelope_never_the_shell(spa):
    # Design-note: §4.1 folds method-mismatch into the 400 VALIDATION_FAILED
    # envelope (detail=METHOD) — the same shape pinned for /api routes. The
    # essential invariant: JSON error, never HTML, never the shell.
    resp = spa.client.post("/play", json={})
    assert resp.status_code == 400
    assert resp.headers["content-type"].startswith("application/json")
    body = resp.json()["error"]
    assert body["code"] == "VALIDATION_FAILED"
    assert body["detail"] == "METHOD"
    assert "SPA-SHELL" not in resp.text


# --- case 9: SPA disabled when no build exists ----------------------------------------


def test_spa_disabled_when_dist_missing(tmp_path):
    b = build_bundle(static_dir=tmp_path / "no-such-build")
    assert b.app.state.spa_index is None
    with TestClient(b.app, base_url=APP_ORIGIN) as client:  # startup exercises fine
        miss = client.get("/")
        assert miss.status_code == 404
        assert miss.headers["content-type"].startswith("application/json")
        assert miss.json()["error"]["code"] == "NOT_FOUND"
        api = client.get("/api/auth/session")  # API unchanged
        assert api.status_code == 200 and api.json()["authenticated"] is False


# --- case 10: TrustedHost gate precedes SPA serving ------------------------------------


def test_bad_host_is_rejected_before_any_spa_serving(spa):
    for path in ("/", "/play/abc", "/assets/app-abc123.js"):
        resp = spa.client.get(path, headers={"host": "evil.example"})
        assert resp.status_code == 400
        assert resp.headers["content-type"].startswith("application/json")
        body = resp.json()["error"]
        assert body["code"] == "VALIDATION_FAILED"
        assert body["detail"] == "HOST"
        assert "SPA-SHELL" not in resp.text


# --- static.py helper contracts ----------------------------------------------------------


def test_resolve_dist_dir_precedence(tmp_path, monkeypatch):
    a = tmp_path / "a"
    b = tmp_path / "b"
    c = tmp_path / "c"
    for d in (a, b, c):
        d.mkdir()
        (d / "index.html").write_text("x", encoding="utf-8", newline="")
    monkeypatch.setenv("STATIC_DIR", str(b))
    monkeypatch.setenv("DIST_DIR", str(c))
    assert resolve_dist_dir(a) == a                    # explicit wins
    assert resolve_dist_dir(None) == b                 # STATIC_DIR over DIST_DIR
    monkeypatch.delenv("STATIC_DIR")
    assert resolve_dist_dir(None) == c                 # then DIST_DIR
    monkeypatch.delenv("DIST_DIR")
    # No env, no repo dist (worktree has no build): None = API-only. Repo-root
    # fallback would find dist/ only after `npm run build` — assert the shape.
    repo_dist = resolve_dist_dir(None)
    assert repo_dist is None or repo_dist.name == "dist"


def test_resolve_dist_dir_requires_index_html(tmp_path, monkeypatch):
    empty = tmp_path / "empty"
    empty.mkdir()
    monkeypatch.delenv("STATIC_DIR", raising=False)
    monkeypatch.delenv("DIST_DIR", raising=False)
    assert resolve_dist_dir(empty) is None             # partial build: disabled
    assert resolve_dist_dir(tmp_path / "gone") is None  # missing dir: disabled


def test_namespace_predicates():
    assert is_api_path("/api")
    assert is_api_path("/api/auth/session")
    assert not is_api_path("/")
    assert not is_api_path("/apifoo")   # not the API namespace
    assert not is_api_path("/apiX/y")
    assert is_asset_path("/assets/app-abc.js")
    assert is_asset_path("/assets/../../etc/passwd")  # decoded traversal stays asset-class
    assert not is_asset_path("/assets")               # bare dir is doc-class
    assert not is_asset_path("/")
