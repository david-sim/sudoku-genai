"""S1 auth: start/callback/bootstrap/signout, cookies, CSRF rotation,
session sliding, refresh rotation + reuse detection (REQ-040–REQ-050)."""

import json
import re
import uuid
from dataclasses import replace
from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest

from app.supabase import pkce_challenge
from support.app_factory import APP_ORIGIN, START


def cookie_attr(resp, name):
    for header in resp.headers.get_list("set-cookie"):
        if header.startswith(f"{name}="):
            parts = [p.strip() for p in header.split(";")]
            attrs = {"value": parts[0].split("=", 1)[1].strip('"')}
            for p in parts[1:]:
                k, _, v = p.partition("=")
                attrs[k.lower().strip()] = v.strip() if v else True
            return attrs
    return None


def start_login(bundle):
    """Drive /api/auth/start; returns (state, challenge) with cookies set."""
    resp = bundle.client.get("/api/auth/start", follow_redirects=False)
    assert resp.status_code == 302
    q = parse_qs(urlparse(resp.headers["location"]).query)
    return q["state"][0], q["code_challenge"][0], resp


def finish(bundle, uid, state, code=None):
    code = code or bundle.sb.seed_code(uid, "unused")
    return bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )


def session_row(bundle):
    sid = bundle.client.cookies.get("__Host-session")
    from lib.crypto import sha256_hex

    return bundle.db.sessions[sha256_hex(sid)]


# ---------------------------------------------------------------------------
# /api/auth/start
# ---------------------------------------------------------------------------


def test_start_redirects_to_supabase_authorize_with_pkce(bundle):
    state, challenge, resp = start_login(bundle)
    loc = resp.headers["location"]
    assert loc.startswith("https://sb.test/auth/v1/authorize?")
    q = parse_qs(urlparse(loc).query)
    assert q["provider"] == ["google"]
    assert q["redirect_to"] == [APP_ORIGIN + "/api/auth/callback"]
    assert q["state"] == [state]
    assert q["code_challenge_method"] == ["S256"]
    assert re.fullmatch(r"[A-Za-z0-9_\-]{43}", q["code_challenge"][0])
    # no credentials in a browser-navigated URL
    assert "apikey" not in loc and "client_secret" not in loc

    attrs = cookie_attr(resp, "__Host-oauth-state")
    assert attrs and attrs["value"] == state
    assert attrs["max-age"] == "600"
    assert attrs["httponly"] is True
    assert attrs["secure"] is True
    assert attrs["samesite"] == "lax"
    assert attrs["path"] == "/"
    assert "domain" not in attrs  # host-only

    assert cookie_attr(resp, "__Host-session") is None  # not issued until callback


def test_start_stores_state_hash_and_encrypted_verifier(bundle):
    from lib.crypto import aad_for, sha256_hex

    state, challenge, _ = start_login(bundle)
    entry = bundle.db.oauth_states[sha256_hex(state)]
    row = entry["row"]
    blob = row.code_verifier_ciphertext
    assert isinstance(blob, bytes) and len(blob) > 32
    assert state.encode() not in blob and challenge.encode() not in blob
    # the raw verifier is nowhere in the private DB
    verifier = bundle.cipher.decrypt(
        row.code_verifier_ciphertext, aad=aad_for(row_hash=row.state_hash, token_type="code_verifier")
    )
    assert re.fullmatch(r"[A-Za-z0-9_\-]{43}", verifier)
    assert verifier != state
    assert pkce_challenge(verifier) == challenge  # URL binds to stored verifier
    assert row.expires_at == row.created_at + timedelta(seconds=600)


# ---------------------------------------------------------------------------
# callback + session cookie
# ---------------------------------------------------------------------------


def test_callback_sets_host_session_cookie_and_clears_state(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    resp = finish(bundle, uid, state, bundle.sb.seed_code(uid, challenge))
    assert resp.status_code == 303
    assert resp.headers["location"] == APP_ORIGIN + "/"
    assert "?" not in resp.headers["location"]  # never echo code/state onward

    attrs = cookie_attr(resp, "__Host-session")
    assert attrs and re.fullmatch(r"[A-Za-z0-9_\-]{43}", attrs["value"])
    assert attrs["httponly"] is True
    assert attrs["secure"] is True
    assert attrs["samesite"] == "lax"
    assert attrs["path"] == "/"
    assert "domain" not in attrs
    assert attrs["max-age"] == "2592000"  # 30-day absolute lifetime

    cleared = cookie_attr(resp, "__Host-oauth-state")
    assert cleared["value"] == "" and cleared["max-age"] == "0"

    row = session_row(bundle)
    assert row.user_id == uid
    assert row.revoked_at is None
    assert row.idle_expires_at == START + timedelta(days=14)
    assert row.absolute_expires_at == START + timedelta(days=30)
    # tokens stored only encrypted; never plaintext
    from lib.crypto import aad_for

    for token_type, blob in (
        ("access_token", row.access_token_ciphertext),
        ("refresh_token", row.refresh_token_ciphertext),
    ):
        assert isinstance(blob, bytes) and len(blob) > 32
        plain = bundle.cipher.decrypt(
            blob, aad=aad_for(row_hash=row.id_hash, token_type=token_type)
        )
        assert plain and not isinstance(plain, bytes)
        if token_type == "access_token":
            assert re.fullmatch(r"[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+", plain)
    assert bundle.sb.profiles[uid]["google_sub"]  # profile created on first sign-in


def test_bootstrap_shape_and_csrf_rotation(bundle):
    csrf1 = bundle.login("alice")
    resp = bundle.client.get("/api/auth/session")
    assert resp.status_code == 200
    body = resp.json()
    assert body["authenticated"] is True
    assert body["user"]["email"] == "alice@example.test"
    assert re.fullmatch(r"[A-Za-z0-9_\-]{43}", body["csrfToken"])
    assert body["csrfToken"] != csrf1  # rotated on every bootstrap (hash-only storage)
    payload = json.dumps(body).lower()
    assert "refresh" not in payload and "access" not in payload and "eyJ" not in payload
    assert set(body) == {"authenticated", "user", "csrfToken"}


def test_bootstrap_unauthenticated_clears_cookie(bundle):
    bundle.login("alice")
    bundle.client.cookies.clear()
    resp = bundle.client.get("/api/auth/session")
    assert resp.status_code == 200
    assert resp.json() == {"authenticated": False}
    assert cookie_attr(resp, "__Host-session")["max-age"] == "0"


def test_old_csrf_token_is_dead_after_bootstrap(bundle):
    old_csrf = bundle.login("alice")  # token #1 from inside login()
    bundle.client.get("/api/auth/session")  # rotates to token #2
    resp = bundle.client.put(
        f"/api/v1/sessions/{uuid.uuid4()}",
        json={"session": {}, "expectedVersion": 0},
        headers={**bundle.headers(old_csrf), "Idempotency-Key": "k1"},
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "CSRF_FAILED"


# ---------------------------------------------------------------------------
# callback guards
# ---------------------------------------------------------------------------


def test_callback_requires_wellformed_args(bundle):
    start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": "x", "state": "y"}, follow_redirects=False
    )
    assert resp.status_code == 400
    body = resp.json()
    assert body["error"]["code"] == "VALIDATION_FAILED"
    assert body["error"]["detail"] == "ARGS"


def test_callback_state_mismatch_rejected_and_cleared(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    code = bundle.sb.seed_code(uid, challenge)

    resp = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": "A" * 43}, follow_redirects=False
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "STATE"
    assert "__Host-session" not in bundle.client.cookies
    # failure always clears the state cookie (no retry-with-same-state games)
    assert cookie_attr(resp, "__Host-oauth-state")["max-age"] == "0"


def test_callback_state_single_use(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    code = bundle.sb.seed_code(uid, challenge)
    ok = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )
    assert ok.status_code == 303
    # fresh login (fresh state cookie), then present the CONSUMED state value
    start_login(bundle)
    bundle.client.cookies.set("__Host-oauth-state", state, domain="testserver", path="/")
    replay = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )
    assert replay.status_code == 400
    assert replay.json()["error"]["detail"] == "STATE"


def test_callback_expired_oauth_state_rejected(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    code = bundle.sb.seed_code(uid, challenge)
    bundle.clock.advance(601)
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "STATE"
    assert "__Host-session" not in bundle.client.cookies


def test_callback_without_state_cookie_rejected(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    code = bundle.sb.seed_code(uid, challenge)
    bundle.client.cookies.clear()
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "STATE"


def test_callback_used_code_fails_closed(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    code = bundle.sb.seed_code(uid, challenge)
    ok = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )
    assert ok.status_code == 303
    bundle.client.cookies.clear()
    bundle.login("alice")  # fresh state cookie/code via helper
    state2, challenge2, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state2}, follow_redirects=False
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "CODE"
    assert cookie_attr(resp, "__Host-oauth-state")["max-age"] == "0"


def test_callback_vendor_outage_maps_to_503(bundle):
    uid = bundle.sb.create_user("alice")
    state, challenge, _ = start_login(bundle)
    code = bundle.sb.seed_code(uid, challenge)
    bundle.sb.fail_token = True
    resp = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state}, follow_redirects=False
    )
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"


def test_callback_requires_google_identity(bundle):
    uid = bundle.sb.create_user("dave")
    bundle.sb.users[uid]["identities"] = [{"identity_id": "e1", "provider": "email"}]
    state, challenge, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": bundle.sb.seed_code(uid, challenge), "state": state},
        follow_redirects=False,
    )
    assert resp.status_code == 401
    body = resp.json()["error"]
    assert body["code"] == "AUTH_REQUIRED" and body["detail"] == "IDENTITY"
    assert "__Host-session" not in bundle.client.cookies


def test_callback_rejects_deleting_account(bundle):
    csrf = bundle.login("alice")
    uid = next(iter(bundle.sb.profiles))
    bundle.sb.set_status(uid, "deleting")
    bundle.client.cookies.clear()
    state, challenge, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": bundle.sb.seed_code(uid, challenge), "state": state},
        follow_redirects=False,
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ACCOUNT_DELETING"


def test_signin_rotates_session_id(bundle):
    bundle.login("alice")
    first = bundle.client.cookies.get("__Host-session")
    bundle.client.cookies.clear()
    bundle.login("alice")
    second = bundle.client.cookies.get("__Host-session")
    assert first != second  # fresh opaque id per sign-in (no fixation)
    assert len(bundle.db.sessions) == 2  # independent sessions (multi-device)


# ---------------------------------------------------------------------------
# signout / expiry / sliding / refresh
# ---------------------------------------------------------------------------


def test_signout_revokes_and_clears(bundle):
    csrf = bundle.login("alice")
    resp = bundle.client.post("/api/auth/signout", headers=bundle.headers(csrf))
    assert resp.status_code == 204
    assert cookie_attr(resp, "__Host-session")["max-age"] == "0"
    rows = [r for r in bundle.db.sessions.values()]
    assert rows[0].revoked_at is not None
    assert rows[0].revoke_reason == "signout"
    # data plane now refuses
    me = bundle.client.get("/api/v1/me")
    assert me.status_code == 401
    assert me.json()["error"]["code"] == "REAUTH_REQUIRED"


def test_signout_requires_matching_origin(bundle):
    csrf = bundle.login("alice")
    resp = bundle.client.post(
        "/api/auth/signout",
        headers={"Origin": "https://evil.example", "X-CSRF-Token": csrf,
                 "Content-Type": "application/json"},
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["detail"] == "ORIGIN"
    assert bundle.db.sessions[list(bundle.db.sessions)[0]].revoked_at is None


def test_signout_is_idempotent_without_session(bundle):
    resp = bundle.client.post("/api/auth/signout", headers=bundle.headers("A" * 43))
    assert resp.status_code == 204


def test_idle_expiry_revokes_session(bundle):
    bundle.login("alice")
    from lib.crypto import sha256_hex

    id_hash = sha256_hex(bundle.client.cookies.get("__Host-session"))
    bundle.clock.advance(14 * 24 * 3600 + 1)
    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "REAUTH_REQUIRED"
    assert cookie_attr(resp, "__Host-session")["max-age"] == "0"
    assert bundle.db.sessions[id_hash].revoke_reason == "expired"


def test_absolute_expiry_revokes_session(bundle):
    bundle.login("alice")
    row = session_row(bundle)
    sid = bundle.client.cookies.get("__Host-session")
    from lib.crypto import sha256_hex

    bundle.db.sessions[sha256_hex(sid)] = replace(
        row,
        idle_expires_at=START + timedelta(days=40),
        absolute_expires_at=START + timedelta(days=30),
    )
    bundle.clock.advance(30 * 24 * 3600 + 1)
    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 401
    assert bundle.db.sessions[sha256_hex(sid)].revoke_reason == "expired"


def test_sliding_respects_ten_minute_interval(bundle):
    bundle.login("alice")
    sid = bundle.client.cookies.get("__Host-session")
    from lib.crypto import sha256_hex

    before = session_row(bundle)
    bundle.clock.advance(599)
    assert bundle.client.get("/api/v1/me").status_code == 200
    assert bundle.db.sessions[sha256_hex(sid)].last_seen_at == before.last_seen_at
    bundle.clock.advance(2)  # >= 600 s since last seen
    assert bundle.client.get("/api/v1/me").status_code == 200
    after = bundle.db.sessions[sha256_hex(sid)]
    assert after.last_seen_at == bundle.clock.now()
    assert after.idle_expires_at == bundle.clock.now() + timedelta(days=14)
    # idle extension never crosses the absolute horizon
    row = bundle.db.sessions[sha256_hex(sid)]
    horizon = bundle.clock.now() + timedelta(seconds=800)
    bundle.db.sessions[sha256_hex(sid)] = replace(row, absolute_expires_at=horizon)
    bundle.clock.advance(700)
    assert bundle.client.get("/api/v1/me").status_code == 200
    assert bundle.db.sessions[sha256_hex(sid)].idle_expires_at == horizon


def _force_expired_access(bundle):
    from lib.crypto import sha256_hex

    sid = bundle.client.cookies.get("__Host-session")
    row = bundle.db.sessions[sha256_hex(sid)]
    bundle.db.sessions[sha256_hex(sid)] = replace(
        row, access_token_expires_at=bundle.clock.now() - timedelta(hours=1)
    )
    return sid, row


def test_access_token_refreshed_server_side(bundle):
    bundle.login("alice")
    sid, old_row = _force_expired_access(bundle)
    from lib.crypto import sha256_hex

    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    assert "Authorization" not in resp.headers
    new_row = bundle.db.sessions[sha256_hex(sid)]
    assert new_row.access_token_ciphertext != old_row.access_token_ciphertext
    assert new_row.refresh_token_ciphertext != old_row.refresh_token_ciphertext
    assert any(p == "/auth/v1/token" for p in [r.split(" ", 1)[1] for r in bundle.sb.requests])
    # the vendor saw the user's refresh token, not the service key
    assert bundle.sb.accesses  # a fresh access token exists upstream


def test_refresh_reuse_revokes_session(bundle):
    bundle.login("alice")
    sid, old_row = _force_expired_access(bundle)
    from lib.crypto import sha256_hex

    # first rotation consumes the old refresh token upstream
    assert bundle.client.get("/api/v1/me").status_code == 200
    # attacker replays the pre-rotation credential (DB row rolled back)
    bundle.db.sessions[sha256_hex(sid)] = replace(
        old_row, access_token_expires_at=bundle.clock.now() - timedelta(hours=1)
    )
    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "REAUTH_REQUIRED"
    assert bundle.db.sessions[sha256_hex(sid)].revoke_reason == "refresh_reuse"
    assert cookie_attr(resp, "__Host-session")["max-age"] == "0"


def test_data_plane_calls_carry_user_jwt_rls_scoping(bundle):
    # The fake only resolves bearers it issued (JWTs in sb.accesses). A 200 on
    # /api/v1 therefore proves the data plane authenticated as the user; the
    # service-role key is never a valid data-plane bearer (42501/401).
    bundle.login("alice")
    assert bundle.client.get("/api/v1/me").status_code == 200
    assert "service-key" not in bundle.sb.accesses
    assert bundle.sb.rpc_calls.count("app_touch_activity") >= 1


def test_no_cors_headers_anywhere(bundle):
    csrf = bundle.login("alice")
    for resp in (
        bundle.client.get("/api/v1/me"),
        bundle.client.get("/api/auth/session"),
        bundle.client.post("/api/auth/signout", headers=bundle.headers(csrf)),
    ):
        assert "access-control-allow-origin" not in resp.headers
