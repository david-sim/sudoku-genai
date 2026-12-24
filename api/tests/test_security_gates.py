"""Mutation gates (Origin / Sec-Fetch-Site / CSRF / Content-Type) and
owner isolation across two accounts (REQ-050, REQ-054, §16.10.3.3, REQ-083)."""

import uuid
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from support.app_factory import APP_ORIGIN, state_from_authorize
from support.testdata import make_unique_puzzle


def login_on(bundle, client, name):
    uid = bundle.sb.create_user(name)
    resp = client.get("/api/auth/start", follow_redirects=False)
    q = parse_qs(urlparse(resp.headers["location"]).query)
    code = bundle.sb.seed_code(uid, q["code_challenge"][0])
    cb = client.get(
        "/api/auth/callback",
        params={"code": code, "state": state_from_authorize(resp.headers["location"])},
        follow_redirects=False,
    )
    assert cb.status_code == 303, cb.text
    bootstrap = client.get("/api/auth/session")
    assert bootstrap.json()["authenticated"] is True
    return uid, bootstrap.json()["csrfToken"]


def second_client(bundle):
    return TestClient(bundle.app, base_url=APP_ORIGIN)


def session_obj(sid, puzzle, grid, size=4):
    return {
        "sessionId": sid,
        "schemaVersion": 1,
        "size": size,
        "difficulty": "easy",
        "variant": "classic",
        "variantVersion": 1,
        "puzzle": puzzle,
        "grid": grid,
        "elapsedMs": 1000,
        "timerStatus": "running",
        "moves": [],
        "mistakes": 0,
        "hintsUsed": 0,
    }


# ---------------------------------------------------------------------------
# CSRF / Origin / content-type matrix
# ---------------------------------------------------------------------------

MUTATIONS = [
    ("put", lambda b, c: b.client.put("/api/v1/sessions/x", json={}, headers=b.headers(c))),
    ("post", lambda b, c: b.client.post("/api/v1/sessions/x/complete", json={}, headers=b.headers(c))),
    ("delete", lambda b, c: b.client.delete(f"/api/v1/sessions/{uuid.uuid4()}", headers=b.headers(c))),
]


def _mutate(bundle, client, method, csrf, *, origin=APP_ORIGIN, headers_extra=None,
            ctype="application/json", body="{}"):
    headers = {}
    if origin is not None:
        headers["Origin"] = origin
    if csrf is not None:
        headers["X-CSRF-Token"] = csrf
    if ctype is not None:
        headers["Content-Type"] = ctype
    headers.update(headers_extra or {})
    path = f"/api/v1/sessions/{uuid.uuid4()}"
    if method == "put":
        return client.put(path, content=body, headers=headers)
    if method == "post":
        return client.post(path + "/complete", content=body, headers=headers)
    return client.delete(path, headers=headers)


def test_mutations_require_exact_origin(bundle):
    csrf = bundle.login("alice")
    client = bundle.client
    for method in ("put", "post", "delete"):
        for bad_origin in (None, "https://evil.example", APP_ORIGIN + "/", "https://testserver:443"):
            resp = _mutate(bundle, client, method, csrf, origin=bad_origin)
            assert resp.status_code == 403, (method, bad_origin, resp.text)
            assert resp.json()["error"]["code"] == "CSRF_FAILED"
            assert resp.json()["error"]["detail"] == "ORIGIN", (method, bad_origin)


def test_sec_fetch_site_must_be_same_origin(bundle):
    csrf = bundle.login("alice")
    resp = _mutate(bundle, bundle.client, "delete", csrf,
                   headers_extra={"Sec-Fetch-Site": "cross-site"})
    assert resp.status_code == 403
    assert resp.json()["error"]["detail"] == "SEC_FETCH_SITE"
    ok = _mutate(bundle, bundle.client, "delete", csrf,
                 headers_extra={"Sec-Fetch-Site": "same-origin"})
    assert ok.status_code == 404  # passed the gate; nothing found


def test_csrf_required_and_bound_to_session(bundle):
    csrf = bundle.login("alice")
    client = bundle.client
    for missing in (None, "", "short", "A" * 43, csrf + "x"):
        resp = _mutate(bundle, client, "delete", missing, body=None)
        assert resp.status_code == 403, missing
        assert resp.json()["error"]["code"] == "CSRF_FAILED"
    # a token belonging to ANOTHER user's session is rejected
    bob = second_client(bundle)
    _uid, bob_csrf = login_on(bundle, bob, "bob")
    resp = _mutate(bundle, client, "delete", bob_csrf)
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "CSRF_FAILED"


def test_content_type_must_be_json(bundle):
    csrf = bundle.login("alice")
    for ctype in (None, "text/plain", "application/x-www-form-urlencoded"):
        resp = _mutate(bundle, bundle.client, "delete", csrf, ctype=ctype, body=None)
        assert resp.status_code == 415, ctype
        assert resp.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"


def test_reads_need_no_csrf_or_origin(bundle):
    bundle.login("alice")
    resp = bundle.client.get("/api/v1/me", headers={"Origin": "https://evil.example"})
    assert resp.status_code == 200  # GET: no Origin/CSRF gate (§16.10.3.3)
    assert "access-control-allow-origin" not in resp.headers


def test_gates_run_before_session_for_mutations_only(bundle):
    # unauthenticated mutation: session check wins (401), no token needed
    resp = _mutate(bundle, bundle.client, "delete", None, body=None)
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "REAUTH_REQUIRED"
    # bad origin + bad session -> session first
    resp = _mutate(bundle, bundle.client, "delete", "A" * 43, origin="https://evil.example")
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# two-account IDOR matrix
# ---------------------------------------------------------------------------


def test_cross_account_isolation_full_matrix(bundle):
    alice_csrf = bundle.login("alice")
    bob_client = second_client(bundle)
    bob_uid, bob_csrf = login_on(bundle, bob_client, "bob")

    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    put = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": session_obj(sid, puzzle, grid), "expectedVersion": 0},
        headers={**bundle.headers(alice_csrf), "Idempotency-Key": "alice-1"},
    )
    assert put.status_code == 201

    # Bob cannot see, read, overwrite, complete or delete Alice's session —
    # all non-disclosing 404s (no 403 oracle)
    r = bob_client.get(f"/api/v1/sessions/{sid}")
    assert (r.status_code, r.json()["error"]["code"]) == (404, "NOT_FOUND")
    r = bob_client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": session_obj(sid, grid, grid), "expectedVersion": 1},
        headers={"Origin": APP_ORIGIN, "X-CSRF-Token": bob_csrf,
                 "Content-Type": "application/json", "Idempotency-Key": "bob-1"},
    )
    assert (r.status_code, r.json()["error"]["code"]) == (404, "NOT_FOUND")
    r = bob_client.post(
        f"/api/v1/sessions/{sid}/complete",
        json={"expectedVersion": 1},
        headers={"Origin": APP_ORIGIN, "X-CSRF-Token": bob_csrf,
                 "Content-Type": "application/json", "Idempotency-Key": "bob-2"},
    )
    assert (r.status_code, r.json()["error"]["code"]) == (404, "NOT_FOUND")
    r = bob_client.delete(
        f"/api/v1/sessions/{sid}",
        headers={"Origin": APP_ORIGIN, "X-CSRF-Token": bob_csrf,
                 "Content-Type": "application/json"},
    )
    assert (r.status_code, r.json()["error"]["code"]) == (404, "NOT_FOUND")

    # list scoping
    assert bob_client.get("/api/v1/sessions").json()["items"] == []
    alice_list = bundle.client.get("/api/v1/sessions").json()["items"]
    assert [i["sessionId"] for i in alice_list] == [sid]

    # Alice's row survived every Bob attempt, untouched
    got = bundle.client.get(f"/api/v1/sessions/{sid}").json()
    assert got["version"] == 1

    # progress isolation
    assert bob_client.get("/api/v1/progress").json()["gamesStarted"] == 0
    assert bundle.client.get("/api/v1/progress").json()["gamesStarted"] == 1

    # /me scoping: never the other user
    assert bob_client.get("/api/v1/me").json()["user"]["email"] == "bob@example.test"
    assert bundle.client.get("/api/v1/me").json()["user"]["email"] == "alice@example.test"


def test_rpc_carries_user_identity_not_client_supplied(bundle):
    # Owner is derived server-side: injecting owner_id/user_id/sub into the
    # body is rejected (extra fields), and RPC params never include an owner.
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    obj = session_obj(sid, puzzle, grid)
    obj["owner_id"] = "someone-else"
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": obj, "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": "inj-1"},
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "VALIDATION_FAILED"
    assert resp.json()["error"]["detail"] == "BODY"

    # the last session RPC the fake received had no owner parameter
    for call in bundle.sb.rpc_calls:
        assert "owner" not in call


def test_upstream_revoked_access_token_yields_401(bundle):
    bundle.login("alice")
    for entry in bundle.sb.accesses.values():
        entry["revoked"] = True
    resp = bundle.client.get("/api/v1/me")
    # RLS/INVOKER refusal (42501) maps to AUTH_REQUIRED, never 500/leak
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] in {"AUTH_REQUIRED", "REAUTH_REQUIRED"}


# ---------------------------------------------------------------------------
# SA-12 (T-036): completion verification runs off the event loop under ONE
# overall deadline; exceeding it fails closed (503) without recording the
# game and releases the idempotency reservation for a later retry.
# ---------------------------------------------------------------------------

import asyncio
import time


def _store_solved_session(bundle, csrf) -> str:
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    put = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": session_obj(sid, puzzle, grid), "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": f"store-{sid}"},
    )
    assert put.status_code == 201, put.text
    return sid


def _complete(bundle, csrf, sid, key):
    return bundle.client.post(
        f"/api/v1/sessions/{sid}/complete",
        json={"expectedVersion": 1},
        headers={**bundle.headers(csrf), "Idempotency-Key": key},
    )


def test_completion_verify_runs_off_the_event_loop(bundle, monkeypatch):
    from app import routes_data

    csrf = bundle.login("alice")
    sid = _store_solved_session(bundle, csrf)

    real = routes_data.verify_completion
    where = []

    def spy(puzzle, grid, size, **kwargs):
        try:
            asyncio.get_running_loop()
            where.append("event-loop")  # would starve every other request
        except RuntimeError:
            where.append("worker-thread")  # correct: default executor
        return real(puzzle, grid, size, **kwargs)

    monkeypatch.setattr(routes_data, "verify_completion", spy)
    resp = _complete(bundle, csrf, sid, f"done-{sid}")
    assert resp.status_code == 200, resp.text
    assert where == ["worker-thread"]


def test_completion_verify_deadline_fails_closed(bundle, monkeypatch):
    from app import routes_data

    csrf = bundle.login("alice")
    sid = _store_solved_session(bundle, csrf)

    def slow(puzzle, grid, size, **kwargs):
        time.sleep(0.5)
        raise AssertionError("unreachable within the 0.05 s deadline")

    monkeypatch.setattr(routes_data, "verify_completion", slow)
    monkeypatch.setattr(routes_data, "VERIFY_DEADLINE_SECONDS", 0.05)

    key = f"slow-{sid}"
    resp = _complete(bundle, csrf, sid, key)
    assert resp.status_code == 503, resp.text
    assert resp.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"
    # fail closed: the game was never recorded and the session stays active
    assert all(k[1] != sid for k in bundle.sb.completed)
    got = bundle.client.get(f"/api/v1/sessions/{sid}")
    assert got.status_code == 200 and got.json()["version"] == 1

    # the timed-out attempt released its idempotency reservation: once the
    # verifier is healthy again, the SAME key can complete normally
    monkeypatch.undo()
    resp = _complete(bundle, csrf, sid, key)
    assert resp.status_code == 200, resp.text
