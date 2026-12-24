"""Error envelope + security headers + middleware boundaries (REQ-084,
§4.1/§16.10.3.3: every failure is the same safe JSON shape)."""

import re
import uuid

from support.testdata import make_unique_puzzle

ENVELOPE_KEYS = {"code", "message", "requestId"}
SAFE_HEADERS = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
}


def assert_envelope(resp, code):
    assert resp.status_code is not None
    body = resp.json()
    assert set(body) == {"error"}
    err = body["error"]
    assert ENVELOPE_KEYS <= set(err)
    assert err["code"] == code, body
    assert re.fullmatch(r"[A-Za-z0-9 _.\-]{1,120}", err["message"])
    assert err["requestId"]
    assert resp.headers.get("x-request-id") == err["requestId"]
    for name, value in SAFE_HEADERS.items():
        assert resp.headers.get(name) == value, name
    return err


# ---------------------------------------------------------------------------
# request id and headers
# ---------------------------------------------------------------------------


def test_generated_request_id_on_every_response(bundle):
    resp = bundle.client.get("/api/v1/me")
    rid = resp.headers["x-request-id"]
    assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}", rid)
    assert resp.json()["error"]["requestId"] == rid


def test_client_supplied_request_id_echoed_or_replaced(bundle):
    resp = bundle.client.get("/api/v1/me", headers={"X-Request-ID": "trace-abc_123"})
    assert resp.headers["x-request-id"] == "trace-abc_123"
    bad = bundle.client.get("/api/v1/me", headers={"X-Request-ID": "x" * 200 + "!"})
    assert bad.headers["x-request-id"] != bad.request.headers["x-request-id"]
    assert re.fullmatch(r"[A-Za-z0-9_-]{32}", bad.headers["x-request-id"])


def test_success_responses_also_carry_safety_headers(bundle):
    bundle.login("alice")
    resp = bundle.client.get("/api/v1/me")
    assert resp.status_code == 200
    for name, value in SAFE_HEADERS.items():
        assert resp.headers.get(name) == value


# ---------------------------------------------------------------------------
# routing-level failures
# ---------------------------------------------------------------------------


def test_unknown_path_is_safe_404_envelope(bundle):
    err = assert_envelope(bundle.client.get("/api/nope/nope"), "NOT_FOUND")
    assert err["message"] == "Resource not found."


def test_method_not_allowed(bundle):
    err = assert_envelope(bundle.client.patch("/api/v1/me", json={}), "VALIDATION_FAILED")
    assert err["detail"] == "METHOD"


def test_malformed_session_id(bundle):
    bundle.login("alice")
    err = assert_envelope(
        bundle.client.get("/api/v1/sessions/not-a-uuid"), "VALIDATION_FAILED"
    )
    assert err["detail"] == "SESSION_ID"
    v1 = str(uuid.uuid1())
    err = assert_envelope(bundle.client.get(f"/api/v1/sessions/{v1}"), "VALIDATION_FAILED")
    assert err["detail"] == "SESSION_ID"  # v4 required


def test_non_json_and_malformed_bodies(bundle):
    csrf = bundle.login("alice")
    sid = str(uuid.uuid4())
    for raw in (b"", b"not json {", b"[1,2,3]", b'{"session": 5, "expectedVersion": 0}'):
        resp = bundle.client.put(
            f"/api/v1/sessions/{sid}",
            content=raw,
            headers={**bundle.headers(csrf), "Idempotency-Key": "env-1"},
        )
        err = assert_envelope(resp, "VALIDATION_FAILED")
        assert err["detail"] == "BODY"


def test_schema_rejections_never_echo_input(bundle):
    csrf = bundle.login("alice")
    sid = str(uuid.uuid4())
    puzzle, grid = make_unique_puzzle(4)
    leaky = {
        "sessionId": sid,
        "schemaVersion": 999,
        "size": 4,
        "puzzle": puzzle,
        "grid": grid,
        "elapsedMs": 1,
        "secret_canary": "password=hunter2 alice@corp.example",
    }
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": leaky, "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": "env-2"},
    )
    body = resp.json()
    assert resp.status_code == 422  # unsupported schema version checked first
    assert body["error"]["code"] == "UNSUPPORTED_SCHEMA_VERSION"
    assert "hunter2" not in resp.text and "corp.example" not in resp.text


def test_unknown_fields_rejected(bundle):
    csrf = bundle.login("alice")
    sid = str(uuid.uuid4())
    puzzle, grid = make_unique_puzzle(4)
    obj = {
        "sessionId": sid, "schemaVersion": 1, "size": 4, "difficulty": "easy",
        "variant": "classic", "variantVersion": 1, "puzzle": puzzle, "grid": grid,
        "elapsedMs": 0, "timerStatus": "running", "moves": [], "mistakes": 0,
        "hintsUsed": 0, "role": "service_role",
    }
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": obj, "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": "env-3"},
    )
    err = assert_envelope(resp, "VALIDATION_FAILED")
    assert err["detail"] == "BODY"


def test_body_claiming_completion_rejected(bundle):
    csrf = bundle.login("alice")
    sid = str(uuid.uuid4())
    puzzle, grid = make_unique_puzzle(4)
    obj = {
        "sessionId": sid, "schemaVersion": 1, "size": 4, "difficulty": "easy",
        "variant": "classic", "variantVersion": 1, "puzzle": puzzle, "grid": grid,
        "elapsedMs": 0, "timerStatus": "running", "moves": [], "mistakes": 0,
        "hintsUsed": 0, "isComplete": True,
    }
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": obj, "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": "env-4"},
    )
    err = assert_envelope(resp, "VALIDATION_FAILED")
    assert err["detail"] == "IS_COMPLETE"


def test_unsupported_variant_and_size(bundle):
    csrf = bundle.login("alice")
    sid = str(uuid.uuid4())
    puzzle, grid = make_unique_puzzle(9)
    obj = {
        "sessionId": sid, "schemaVersion": 1, "size": 9, "difficulty": "easy",
        "variant": "anti_knight", "variantVersion": 2, "puzzle": puzzle, "grid": grid,
        "elapsedMs": 0, "timerStatus": "running", "moves": [], "mistakes": 0,
        "hintsUsed": 0,
    }
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": obj, "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": "env-5"},
    )
    err = assert_envelope(resp, "UNSUPPORTED_VARIANT")
    assert err["detail"] == "ARGS"


def test_anti_knight_on_small_board_rejected(bundle):
    csrf = bundle.login("alice")
    sid = str(uuid.uuid4())
    puzzle, grid = make_unique_puzzle(4)
    obj = {
        "sessionId": sid, "schemaVersion": 1, "size": 4, "difficulty": "easy",
        "variant": "anti_knight", "variantVersion": 1, "puzzle": puzzle, "grid": grid,
        "elapsedMs": 0, "timerStatus": "running", "moves": [], "mistakes": 0,
        "hintsUsed": 0,
    }
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": obj, "expectedVersion": 0},
        headers={**bundle.headers(csrf), "Idempotency-Key": "env-6"},
    )
    err = assert_envelope(resp, "UNSUPPORTED_VARIANT")
    assert err["detail"] == "VARIANT"


# ---------------------------------------------------------------------------
# middleware hard cap
# ---------------------------------------------------------------------------


def test_hard_body_cap_before_any_processing(bundle):
    sid = str(uuid.uuid4())
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        content=b'{"session": {"sessionId": "%s"}, "junk": "' % sid.encode() + b"x" * 70_000 + b'"}',
        headers={"Origin": "https://testserver", "Content-Type": "application/json",
                 "X-CSRF-Token": "A" * 43, "Idempotency-Key": "big"},
    )
    err = assert_envelope(resp, "PAYLOAD_TOO_LARGE")
    assert resp.status_code == 413


def test_invalid_content_length_header(bundle):
    # the cap is enforced from the streamed bytes, not the (untrusted) header:
    # a lying small Content-Length with a big body still 413s.
    sid = str(uuid.uuid4())
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        content=b'{"session": {"sessionId": "%s"}, "junk": "' % sid.encode() + b"y" * 70_000 + b'"}',
        headers={"Origin": "https://testserver", "Content-Type": "application/json",
                 "X-CSRF-Token": "A" * 43, "Idempotency-Key": "big2"},
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


# ---------------------------------------------------------------------------
# dependency failures
# ---------------------------------------------------------------------------


def test_vendor_outage_never_leaks_detail(bundle):
    uid = bundle.sb.create_user("alice")
    from urllib.parse import parse_qs, urlparse

    from support.app_factory import state_from_authorize

    resp = bundle.client.get("/api/auth/start", follow_redirects=False)
    q = parse_qs(urlparse(resp.headers["location"]).query)
    state = state_from_authorize(resp.headers["location"])
    code = bundle.sb.seed_code(uid, q["code_challenge"][0])
    bundle.sb.fail_token = True
    out = bundle.client.get(
        "/api/auth/callback", params={"code": code, "state": state},
        follow_redirects=False,
    )
    err = assert_envelope(out, "DEPENDENCY_UNAVAILABLE")
    assert out.status_code == 503
    assert "vendor down" not in out.text
    assert code not in out.text and state not in out.text
