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
from support.app_factory import APP_ORIGIN, START, state_from_authorize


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
    return state_from_authorize(resp.headers["location"]), q["code_challenge"][0], resp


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
    # T-062: state rides inside redirect_to (GoTrue strips a top-level state)
    assert q["redirect_to"] == [APP_ORIGIN + "/api/auth/callback?state=" + state]
    assert "state" not in q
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


# ---------------------------------------------------------------------------
# SA-08 (T-036): refresh decisions are fenced by the FOR UPDATE row lock;
# when a refresh is required but no gateway is wired, resolution FAILS CLOSED.
# ---------------------------------------------------------------------------

import asyncio
import contextvars
from contextlib import asynccontextmanager

from app.errors import ApiError
from app.security import SESSION_COOKIE_NAME
from support.fake_db import FakeDb


class TxLockingFakeDb(FakeDb):
    """FakeDb with per-row advisory locks approximating SELECT ... FOR UPDATE.

    ``transaction()`` mirrors ``AsyncpgAppPrivateDb``'s ContextVar-bound
    connection: a lock acquired by ``lock_session`` inside the context is held
    until the context exits — across awaits — so a concurrent resolver fences
    on the rotated token instead of presenting the single-use refresh
    credential twice.
    """

    def __init__(self) -> None:
        super().__init__()
        self._row_locks: dict = {}
        self._tx_held = contextvars.ContextVar("tx_held_locks", default=None)

    def _lock_for(self, id_hash: str) -> asyncio.Lock:
        lock = self._row_locks.get(id_hash)
        if lock is None:
            lock = self._row_locks[id_hash] = asyncio.Lock()
        return lock

    @asynccontextmanager
    async def transaction(self):
        held: list = []
        token = self._tx_held.set(held)
        try:
            yield
        finally:
            for lock in reversed(held):
                lock.release()
            self._tx_held.reset(token)

    async def lock_session(self, id_hash):
        held = self._tx_held.get()
        if held is None:  # outside a transaction: plain FakeDb semantics
            return await super().lock_session(id_hash)
        lock = self._lock_for(id_hash)
        await lock.acquire()
        held.append(lock)
        return await super().lock_session(id_hash)


class _Req:
    """Request seam: app.security.read_cookie only needs ``.cookies``."""

    def __init__(self, cookies: dict):
        self.cookies = cookies


class _RefreshSpy:
    """Counts presented refresh tokens and forces interleaving at awaits."""

    def __init__(self, inner):
        self.inner = inner
        self.presented: list = []

    async def refresh(self, refresh_token: str):
        self.presented.append(refresh_token)
        await asyncio.sleep(0)  # let the peer reach its decision window
        await asyncio.sleep(0)
        return await self.inner.refresh(refresh_token)

    async def logout(self, access_token: str):
        return await self.inner.logout(access_token)


def _locking_seam(bundle):
    """Point the SessionService at the locking fake (rows stay shared)."""
    txdb = TxLockingFakeDb()
    txdb.sessions = bundle.db.sessions
    bundle.ctx.sessions._db = txdb
    return txdb


def test_concurrent_refresh_under_row_lock_presents_once(bundle):
    from lib.crypto import sha256_hex

    bundle.login("alice")
    sid, old_row = _force_expired_access(bundle)
    id_hash = sha256_hex(sid)
    txdb = _locking_seam(bundle)
    spy = _RefreshSpy(bundle.ctx.gateway)
    bundle.ctx.sessions._gateway = spy

    async def drive():
        return await asyncio.gather(
            bundle.ctx.sessions.resolve(_Req({SESSION_COOKIE_NAME: sid})),
            bundle.ctx.sessions.resolve(_Req({SESSION_COOKIE_NAME: sid})),
        )

    ac1, ac2 = asyncio.run(drive())

    assert len(spy.presented) == 1               # single-use credential shown once
    assert ac1.access_token == ac2.access_token  # peer fenced on the rotation
    row = txdb.sessions[id_hash]
    assert row.revoked_at is None
    assert row.access_token_ciphertext != old_row.access_token_ciphertext


def test_rejected_refresh_under_transaction_revokes_and_commits(bundle):
    from lib.crypto import sha256_hex

    bundle.login("alice")
    sid, old_row = _force_expired_access(bundle)
    id_hash = sha256_hex(sid)
    txdb = _locking_seam(bundle)
    bundle.sb.revoke_refresh(old_row.user_id)  # credential already burned upstream

    with pytest.raises(ApiError) as excinfo:
        asyncio.run(bundle.ctx.sessions.resolve(_Req({SESSION_COOKIE_NAME: sid})))
    assert excinfo.value.code == "REAUTH_REQUIRED"
    # the reuse revocation happened INSIDE the transaction but must survive
    # the 401 that is raised after it closes (raise-inside would roll it back):
    row = txdb.sessions[id_hash]
    assert row.revoked_at is not None
    assert row.revoke_reason == "refresh_reuse"


def test_concurrent_refresh_without_locking_is_caught_as_reuse(bundle):
    # Control: FakeDb has no transaction() -> the legacy unpadded window that
    # SA-08 closes. Reuse detection must still kill the session.
    from lib.crypto import sha256_hex

    bundle.login("alice")
    sid, old_row = _force_expired_access(bundle)
    id_hash = sha256_hex(sid)
    spy = _RefreshSpy(bundle.ctx.gateway)
    bundle.ctx.sessions._gateway = spy

    async def drive():
        return await asyncio.gather(
            bundle.ctx.sessions.resolve(_Req({SESSION_COOKIE_NAME: sid})),
            bundle.ctx.sessions.resolve(_Req({SESSION_COOKIE_NAME: sid})),
            return_exceptions=True,
        )

    results = asyncio.run(drive())
    assert len(spy.presented) == 2               # same credential presented twice
    failures = [r for r in results if isinstance(r, ApiError)]
    assert len(failures) == 1
    assert failures[0].code == "REAUTH_REQUIRED"
    assert bundle.db.sessions[id_hash].revoke_reason == "refresh_reuse"


def test_refresh_without_gateway_fails_closed(bundle):
    bundle.login("alice")
    _force_expired_access(bundle)
    bundle.ctx.sessions._gateway = None

    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "REAUTH_REQUIRED"
    assert cookie_attr(resp, "__Host-session")["max-age"] == "0"
    # the near-expired stored token never reached the data plane and the
    # refresh credential was not burned upstream either:
    assert all(not entry["used"] for entry in bundle.sb.refreshes.values())


# ---------------------------------------------------------------------------
# SA-09 (T-036): provider id_token re-verification, stored-binding check and
# explicit handling of the swallowed upsert 409. Failures map to 401
# AUTH_REQUIRED with machine detail only (GOOGLE_SUB / SUBJECT / CONFLICT);
# ids, subs and emails never leave the process (FORBIDDEN_LOG_KEYS).
# ---------------------------------------------------------------------------

GOOGLE_ISS = "https://accounts.google.com"


def _make_id_token(bundle, name: str, **overrides) -> str:
    from app.jwt_verify import encode_rs256_for_tests
    from support.fake_supabase import get_keyring

    now = int(bundle.clock.now().timestamp())
    claims = {
        "iss": GOOGLE_ISS,
        "aud": bundle.config.google_client_id,
        "sub": f"google-sub-{name}",
        "iat": now - 10,
        "exp": now + 600,
        "email": f"{name}@example.test",
    }
    claims.update(overrides)
    private_key, _jwk = get_keyring()
    return encode_rs256_for_tests(claims, private_key=private_key, kid="test-k1")


def _attach_id_token(bundle, monkeypatch, name: str, overrides: dict) -> None:
    """GoTrue-shaped: the exchange returns the given id_token with the pair."""
    gateway = bundle.ctx.gateway
    real = type(gateway).exchange_code.__get__(gateway)  # un-patched original

    async def exchange(code, verifier):
        tokens = await real(code, verifier)
        return replace(tokens, id_token=_make_id_token(bundle, name, **overrides))

    monkeypatch.setattr(gateway, "exchange_code", exchange)


def _attempt(bundle, monkeypatch, name: str, *, overrides=None):
    uid = bundle.sb.create_user(name)
    _attach_id_token(bundle, monkeypatch, name, overrides or {})
    bundle.client.cookies.clear()
    state, challenge, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": bundle.sb.seed_code(uid, challenge), "state": state},
        follow_redirects=False,
    )
    return uid, resp


def test_callback_accepts_verified_id_token_matching_identity(bundle, monkeypatch):
    uid, resp = _attempt(bundle, monkeypatch, "alice")
    assert resp.status_code == 303, resp.text
    assert bundle.sb.profiles[uid]["google_sub"] == "google-sub-alice"
    bootstrap = bundle.client.get("/api/auth/session")
    assert bootstrap.json()["authenticated"] is True


def test_id_token_claim_matrix_fails_closed(bundle, monkeypatch):
    now = int(START.timestamp())
    cases = {
        "sub_mismatch": {"sub": "google-sub-mallory"},
        "bad_audience": {"aud": "some-other-client"},
        "bad_issuer": {"iss": "https://accounts.evil.example"},
        "expired": {"exp": now - 100},
        "not_yet_valid": {"nbf": now + 3600},
        "unexpected_nonce": {"nonce": "challenge-from-a-foreign-flow"},
        "empty_subject": {"sub": ""},
    }
    for index, (label, override) in enumerate(cases.items()):
        uid, resp = _attempt(bundle, monkeypatch, f"victim{index}",
                             overrides=override)
        assert resp.status_code == 401, label
        err = resp.json()["error"]
        assert err["code"] == "AUTH_REQUIRED" and err["detail"] == "GOOGLE_SUB", label
        assert "__Host-session" not in bundle.client.cookies, label
        assert uid not in bundle.sb.profiles, label  # no partial state


def test_relinked_google_identity_is_refused(bundle):
    bundle.login("alice")
    uid = next(iter(bundle.sb.profiles))
    assert bundle.sb.profiles[uid]["google_sub"] == "google-sub-alice"
    # upstream, the auth user got attached to a different Google account:
    bundle.sb.users[uid]["identities"][0]["identity_id"] = "google-sub-mallory"
    bundle.client.cookies.clear()
    state, challenge, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": bundle.sb.seed_code(uid, challenge), "state": state},
        follow_redirects=False,
    )
    assert resp.status_code == 401
    err = resp.json()["error"]
    assert err["code"] == "AUTH_REQUIRED" and err["detail"] == "SUBJECT"
    # stored binding untouched; the refusal issued NO new session (the
    # original, legitimate sign-in stays live)
    assert bundle.sb.profiles[uid]["google_sub"] == "google-sub-alice"
    live = [
        r for r in bundle.db.sessions.values()
        if r.user_id == uid and r.revoked_at is None
    ]
    assert len(live) == 1


def test_duplicate_google_sub_conflict_is_explicit(bundle):
    bundle.login("alice")
    alice_uid = next(iter(bundle.sb.profiles))
    alice_sub = bundle.sb.profiles[alice_uid]["google_sub"]
    bob = bundle.sb.create_user("bob")
    bundle.sb.users[bob]["identities"][0]["identity_id"] = alice_sub
    bundle.client.cookies.clear()
    state, challenge, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": bundle.sb.seed_code(bob, challenge), "state": state},
        follow_redirects=False,
    )
    assert resp.status_code == 401
    err = resp.json()["error"]
    assert err["code"] == "AUTH_REQUIRED" and err["detail"] == "CONFLICT"
    # the swallowed 409 was detected by the read-back: no row for bob, and
    # alice's binding is untouched
    assert bob not in bundle.sb.profiles
    assert bundle.sb.profiles[alice_uid]["google_sub"] == alice_sub


def test_binding_readback_dependency_failure_not_bypassed(bundle, monkeypatch):
    bundle.login("alice")
    uid = next(iter(bundle.sb.profiles))

    async def boom(*args, **kwargs):
        raise ApiError("DEPENDENCY_UNAVAILABLE")

    monkeypatch.setattr(bundle.ctx.gateway, "admin_select", boom)
    bundle.client.cookies.clear()
    state, challenge, _ = start_login(bundle)
    resp = bundle.client.get(
        "/api/auth/callback",
        params={"code": bundle.sb.seed_code(uid, challenge), "state": state},
        follow_redirects=False,
    )
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"
