"""Log redaction and encrypted-at-rest token storage (REQ-080, REQ-043).

Production logging is installed at `app.main` import time: a JSON handler on
the `sudoku.bff` logger with RedactingFormatter + RedactingFilter, and
`uvicorn.access` disabled. These tests capture what that pipeline actually
emits (by swapping the managed handler's stream) and drive a real sign-in
flow with known canaries, so a leak anywhere in auth/session/data/signout
fails here — not in a unit test of a hypothetical formatter.
"""

from __future__ import annotations

import io
import logging
from urllib.parse import parse_qs, urlparse

import pytest

from app import routes_auth
from app.errors import ApiError
from app.redaction import redact, safe_fields
from lib.crypto import aad_for, sha256_hex
from support.app_factory import state_from_authorize

STATE_CANARY = "CanaryState0123456789abcdefABCDEF-xyz"      # opaque-format
VERIFIER_CANARY = "CanaryVerifier0123456789abcdefABCDEF9"   # opaque-format


@pytest.fixture()
def logging_capture():
    """Point the managed stdout handler at an in-memory stream (filters kept)."""
    logger = logging.getLogger("sudoku.bff")
    stream = io.StringIO()
    swapped = []
    for handler in logger.handlers:
        if getattr(handler, "_bff_managed", False):
            swapped.append((handler, handler.setStream(stream)))
    assert swapped, "install_logging() must attach a managed handler"
    try:
        yield stream
    finally:
        for handler, old in swapped:
            handler.setStream(old)


def _deterministic_opaque(values):
    it = iter(values)
    return lambda: next(it)


# ---------------------------------------------------------------------------
# primitives
# ---------------------------------------------------------------------------


def test_redact_scrubs_credential_shaped_text():
    jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0." + "s" * 42
    line = (
        f"authorization: Bearer {jwt} password=hunter2secret state=st1 token=tk1 "
        f"refresh_token=rt1 access_token=at1 code_verifier=cv1 sb_secret_AbCdEf123 "
        f"postgres://user:pw@db.test:5432/postgres client 203.0.113.7 "
        f"mail someone@example.org hash " + "A" * 48
    )
    out = redact(line)
    for needle in (
        "hunter2secret", "st1", "tk1", "rt1", "at1", "cv1", jwt,
        "sb_secret_AbCdEf123", "postgres://user:pw", "203.0.113.7",
        "someone@example.org", "A" * 48,
    ):
        assert needle not in out, needle
    # structure survives: only values are replaced
    assert "authorization" in out and "password" in out


def test_safe_fields_drops_forbidden_keys_entirely():
    kept = safe_fields(
        {
            "route": "auth.callback",
            "status": 303,
            "duration_ms": 4.2,
            "email": "someone@example.org",
            "sub": "google-123",
            "user_id": "uid",
            "headers": {"cookie": "x"},
            "body": "{...}",
            "password": "x",
            "query_string": "code=abc",
        }
    )
    assert kept == {"route": "auth.callback", "status": 303, "duration_ms": 4.2}


def test_safe_fields_redacts_values_of_allowed_keys():
    kept = safe_fields({"path": "/api/v1/me", "message": "cookie: session=abc123"})
    assert kept["path"] == "/api/v1/me"
    assert "abc123" not in kept["message"]


# ---------------------------------------------------------------------------
# end-to-end: a real session flow leaves no secrets in the log
# ---------------------------------------------------------------------------


def test_oauth_flow_never_logs_secrets(bundle, monkeypatch, logging_capture):
    monkeypatch.setattr(
        routes_auth,
        "new_opaque_value",
        _deterministic_opaque([STATE_CANARY, VERIFIER_CANARY]),
    )
    uid = bundle.sb.create_user("redact")

    resp = bundle.client.get("/api/auth/start", follow_redirects=False)
    assert resp.status_code == 302
    q = parse_qs(urlparse(resp.headers["location"]).query)
    # T-062: the state round-trips inside redirect_to, not as a top-level param
    assert state_from_authorize(resp.headers["location"]) == STATE_CANARY

    code = bundle.sb.seed_code(uid, q["code_challenge"][0])
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": code, "state": STATE_CANARY},
        follow_redirects=False,
    )
    assert resp.status_code == 303
    sid = bundle.client.cookies.get("__Host-session")
    assert sid

    boot = bundle.client.get("/api/auth/session")
    assert boot.status_code == 200
    csrf = boot.json()["csrfToken"]
    assert bundle.client.get("/api/v1/me").status_code == 200
    assert bundle.client.post(
        "/api/auth/signout", headers=bundle.headers(csrf)
    ).status_code == 204

    out = logging_capture.getvalue()
    assert "bff.access" in out and "auth.start" in out  # capture sanity
    secrets = (
        [STATE_CANARY, VERIFIER_CANARY, code, sid, csrf, uid,
         "redact@example.test", "google-sub-redact"]
        + list(bundle.sb.accesses)
        + list(bundle.sb.refreshes)
    )
    for secret in secrets:
        assert secret and secret not in out, f"leaked: {secret!r}"
    assert "?code=" not in out  # access log carries path, never the query


def test_callback_failure_logs_no_query_secrets(bundle, logging_capture):
    # one /start is enough: its state cookie pairs with the state the
    # authorize URL carries inside redirect_to (T-062)
    resp = bundle.client.get("/api/auth/start", follow_redirects=False)
    state = state_from_authorize(resp.headers["location"])
    # valid state cookie, unknown code -> 400 VALIDATION_FAILED detail CODE
    unknown_code = "authcode-unknown00000000000000000000"
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": unknown_code, "state": state},
        follow_redirects=False,
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "CODE"
    out = logging_capture.getvalue()
    assert unknown_code not in out
    assert state not in out
    assert "callback" in out  # the failure was still (sanely) logged


def test_state_cookie_value_absent_from_logs(bundle, logging_capture):
    resp = bundle.client.get("/api/auth/start", follow_redirects=False)
    state = resp.cookies.get("__Host-oauth-state")
    assert state
    bundle.client.get("/api/auth/session")
    bundle.client.get("/api/v1/me", follow_redirects=False)
    out = logging_capture.getvalue()
    assert state not in out


# ---------------------------------------------------------------------------
# failure semantics: fail closed, log only machine fields
# ---------------------------------------------------------------------------


def test_dependency_failure_fail_closed_and_session_survives(bundle, monkeypatch):
    bundle.login("alice")
    assert bundle.client.get("/api/v1/me").status_code == 200

    async def down(user_id):
        raise ApiError("DEPENDENCY_UNAVAILABLE")

    monkeypatch.setattr(bundle.ctx.db, "get_profile_status", down)
    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"
    # the session was NOT consumed by the failure: next call recovers
    monkeypatch.undo()
    assert bundle.client.get("/api/v1/me").status_code == 200


def test_unexpected_exception_logs_type_only(bundle, monkeypatch, logging_capture):
    from fastapi.testclient import TestClient

    from support.app_factory import APP_ORIGIN

    canary = "db-password-C3xnl0ud"

    async def crash(user_id):
        raise RuntimeError(
            f"select * from app_private.bff_sessions where token='{canary}'"
        )

    bundle.login("alice")
    quiet = TestClient(
        bundle.app, base_url=APP_ORIGIN, raise_server_exceptions=False
    )
    for name, value in bundle.client.cookies.items():
        quiet.cookies.set(name, value)
    monkeypatch.setattr(bundle.ctx.db, "get_profile_status", crash)
    resp = quiet.get("/api/v1/me")
    assert resp.status_code == 500
    body = resp.json()["error"]
    assert body["code"] == "INTERNAL_ERROR"
    assert canary not in resp.text and "app_private" not in resp.text

    out = logging_capture.getvalue()
    assert "RuntimeError" in out          # machine class name is allowed
    assert canary not in out
    assert "app_private" not in out


# ---------------------------------------------------------------------------
# at-rest: only ciphertext/hashes, never the live values
# ---------------------------------------------------------------------------


def test_session_tokens_only_ciphertext_in_store(bundle):
    bundle.login("vault")
    sid = bundle.client.cookies.get("__Host-session")
    row = bundle.db.sessions[sha256_hex(sid)]
    blob = b"".join(
        [
            row.access_token_ciphertext,
            row.refresh_token_ciphertext,
            row.csrf_token_hash.encode(),
        ]
    )
    live = [sid] + list(bundle.sb.accesses) + list(bundle.sb.refreshes)
    for value in live:
        assert value.encode() not in blob
    # and the ciphertexts do decrypt to exactly those live values
    decrypted = {
        bundle.cipher.decrypt(
            row.access_token_ciphertext,
            aad=aad_for(row_hash=row.id_hash, token_type="access_token"),
        ),
        bundle.cipher.decrypt(
            row.refresh_token_ciphertext,
            aad=aad_for(row_hash=row.id_hash, token_type="refresh_token"),
        ),
    }
    assert decrypted == set(bundle.sb.accesses) | set(bundle.sb.refreshes)


def test_redact_is_applied_via_filters_even_when_log_call_misses_safe_fields(
    bundle, logging_capture
):
    # Defence in depth: a rogue logger call with an embedded credential must
    # still come out scrubbed because the handler itself redacts.
    from app.redaction import get_logger

    get_logger().warning(
        "rogue", extra={"bff": {"note": "refresh_token=leakme123"}}
    )
    get_logger().error("raw %s", "password=leakme456")
    out = logging_capture.getvalue()
    assert "leakme123" not in out
    assert "leakme456" not in out
    assert "rogue" in out
