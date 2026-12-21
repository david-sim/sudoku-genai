"""Idempotency replay, version conflicts and payload caps (REQ-053, REQ-054,
REQ-084, REQ-088). Keys are scoped to (owner, endpoint, key) with 72 h retention."""

import uuid
from datetime import timedelta

from app.db import IdempotencyRow
from support.testdata import make_unique_puzzle


def session_obj(sid, puzzle, grid, *, size=9, variant="classic", **over):
    obj = {
        "sessionId": sid,
        "schemaVersion": 1,
        "size": size,
        "difficulty": "easy",
        "variant": variant,
        "variantVersion": 1,
        "puzzle": puzzle,
        "grid": grid,
        "elapsedMs": 1000,
        "timerStatus": "running",
        "moves": [],
        "mistakes": 0,
        "hintsUsed": 0,
    }
    obj.update(over)
    return obj


def put(bundle, csrf, session, *, key, expected_version):
    sid = session["sessionId"]
    return bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": session, "expectedVersion": expected_version},
        headers={**bundle.headers(csrf), "Idempotency-Key": key},
    )


# ---------------------------------------------------------------------------
# replay semantics
# ---------------------------------------------------------------------------


def test_replay_returns_stored_result_without_second_write(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    obj = session_obj(sid, puzzle, grid, size=4)
    first = put(bundle, csrf, obj, key="key-1", expected_version=0)
    assert first.status_code == 201
    calls_before = list(bundle.sb.rpc_calls)

    replay = put(bundle, csrf, obj, key="key-1", expected_version=0)
    assert replay.status_code == 201  # stored status, not 200
    assert replay.json() == first.json()
    assert list(bundle.sb.rpc_calls) == calls_before  # RPC never re-executed
    # and the stored row was not double-written (still version 1)
    assert bundle.client.get(f"/api/v1/sessions/{sid}").json()["version"] == 1


def test_same_key_different_body_conflicts(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    assert put(bundle, csrf, session_obj(sid, puzzle, grid, size=4),
               key="key-2", expected_version=0).status_code == 201
    resp = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4, elapsedMs=9999),
               key="key-2", expected_version=1)
    assert resp.status_code == 409
    body = resp.json()["error"]
    assert body["code"] == "IDEMPOTENCY_CONFLICT"
    assert body["detail"] == "ARGS"


def test_in_flight_slot_blocks_parallel_twin(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    uid = next(iter(bundle.sb.profiles))
    endpoint = f"PUT /api/v1/sessions/{sid}"
    from app.idempotency import request_fingerprint
    from datetime import timedelta

    bundle.clock.advance(5)  # after the login's own keys
    bundle.db.idempotency[(uid, endpoint, "key-3")] = IdempotencyRow(
        owner_id=uid,
        endpoint=endpoint,
        key="key-3",
        request_hash=request_fingerprint(
            {"sid": sid, "v": 0, "p": session_obj(sid, puzzle, grid, size=4)}
        ),
        response_status=None,
        response_body=None,
        created_at=bundle.clock.now(),
        expires_at=bundle.clock.now() + timedelta(hours=72),
    )
    resp = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4),
               key="key-3", expected_version=0)
    assert resp.status_code == 409
    assert resp.json()["error"]["detail"] == "IN_FLIGHT"
    assert resp.headers["retry-after"] == "2"


def test_failed_attempt_releases_key_for_retry(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    # first attempt conflicts at the DB layer (wrong version on new row)
    bad = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4),
              key="key-4", expected_version=7)
    assert bad.status_code == 404  # 45004: expected!=0 on missing row
    ok = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4),
             key="key-4", expected_version=0)
    assert ok.status_code == 201  # slot was released on failure
    # completed key + failure afterwards on a DIFFERENT body -> conflict
    conflict = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4, elapsedMs=5),
                   key="key-4", expected_version=1)
    assert conflict.status_code == 409


def test_expiry_after_72h_makes_key_fresh(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    obj = session_obj(sid, puzzle, grid, size=4)
    assert put(bundle, csrf, obj, key="key-5", expected_version=0).status_code == 201
    row = bundle.db.idempotency[(next(iter(bundle.sb.profiles)),
                                 f"PUT /api/v1/sessions/{sid}", "key-5")]
    assert row.expires_at == row.created_at + timedelta(seconds=72 * 3600)
    bundle.clock.advance(72 * 3600 + 1)
    # same key now replays as a NEW request (reclaims the dead slot)
    again = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4, elapsedMs=11),
                key="key-5", expected_version=1)
    assert again.status_code == 200
    assert again.json()["version"] == 2


def test_key_scoping_per_endpoint_and_owner(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    assert put(bundle, csrf, session_obj(a, puzzle, grid, size=4),
               key="shared-key", expected_version=0).status_code == 201
    assert put(bundle, csrf, session_obj(b, puzzle, grid, size=4),
               key="shared-key", expected_version=0).status_code == 201


def test_key_validation(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    obj = session_obj(sid, puzzle, grid, size=4)
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": obj, "expectedVersion": 0},
        headers={**bundle.headers(csrf)},  # no Idempotency-Key
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "IDEMPOTENCY_KEY"
    for bad in [" ", "x" * 201, " padded"]:
        resp = bundle.client.put(
            f"/api/v1/sessions/{sid}",
            json={"session": obj, "expectedVersion": 0},
            headers={**bundle.headers(csrf), "Idempotency-Key": bad},
        )
        assert resp.status_code == 400, bad


# ---------------------------------------------------------------------------
# optimistic concurrency (version conflicts)
# ---------------------------------------------------------------------------


def test_version_conflict_exposes_current_version(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    assert put(bundle, csrf, session_obj(sid, puzzle, grid, size=4),
               key="v-1", expected_version=0).status_code == 201
    stale = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4, elapsedMs=2),
                key="v-2", expected_version=0)
    assert stale.status_code == 409
    err = stale.json()["error"]
    assert err["code"] == "VERSION_CONFLICT"
    assert err["currentVersion"] == 1
    assert err["updatedAt"].endswith("Z")
    fresh = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4, elapsedMs=2),
                key="v-3", expected_version=1)
    assert fresh.status_code == 200
    assert fresh.json()["version"] == 2


def test_complete_conflict_and_double_complete(bundle):
    csrf = bundle.login("alice")
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    sid = str(uuid.uuid4())
    assert put(bundle, csrf, session_obj(sid, puzzle, solution),
               key="c-1", expected_version=0).status_code == 201
    done = bundle.client.post(
        f"/api/v1/sessions/{sid}/complete",
        json={"expectedVersion": 1},
        headers={**bundle.headers(csrf), "Idempotency-Key": "c-2"},
    )
    assert done.status_code == 200
    replay = bundle.client.post(
        f"/api/v1/sessions/{sid}/complete",
        json={"expectedVersion": 1},
        headers={**bundle.headers(csrf), "Idempotency-Key": "c-2"},
    )
    assert replay.json() == done.json()
    # fresh key after completion -> already-completed shape, not a 404/409
    again = bundle.client.post(
        f"/api/v1/sessions/{sid}/complete",
        json={"expectedVersion": 1},
        headers={**bundle.headers(csrf), "Idempotency-Key": "c-3"},
    )
    assert again.status_code == 200
    # and a stale version on a live row conflicts
    sid2 = str(uuid.uuid4())
    assert put(bundle, csrf, session_obj(sid2, puzzle, solution),
               key="c-4", expected_version=0).status_code == 201
    stale = bundle.client.post(
        f"/api/v1/sessions/{sid2}/complete",
        json={"expectedVersion": 99},
        headers={**bundle.headers(csrf), "Idempotency-Key": "c-5"},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "VERSION_CONFLICT"


# ---------------------------------------------------------------------------
# caps
# ---------------------------------------------------------------------------


def test_payload_cap(bundle):
    from app.errors import ApiError
    from app.validation import check_payload_size

    big = {"grid": [[i % 9 for i in range(9)] for _ in range(9)], "blob": "x" * 70_000}
    try:
        check_payload_size(big)
        raise AssertionError("expected PAYLOAD_TOO_LARGE")
    except ApiError as exc:
        assert exc.code == "PAYLOAD_TOO_LARGE" and exc.status == 413

    # HTTP level: 65,536 accepted, one byte more rejected BEFORE parsing
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(9, target_clues=30)
    sid = str(uuid.uuid4())
    base = {"session": session_obj(sid, puzzle, grid), "expectedVersion": 0}
    import json as _json

    compact = _json.dumps(base, separators=(",", ":")).encode()
    # whitespace padding preserves JSON validity without growing the RPC payload
    gap = 65_536 - len(compact)
    assert gap > 0, len(compact)
    exact = compact.replace(b'{"session"', b'{"session"' + b" " * gap, 1)
    assert len(exact) == 65_536
    resp = bundle.client.put(
        f"/api/v1/sessions/{sid}",
        content=exact,
        headers={**bundle.headers(csrf), "Idempotency-Key": "size-ok"},
    )
    assert resp.status_code == 201, resp.text
    resp = bundle.client.put(
        f"/api/v1/sessions/{str(uuid.uuid4())}",
        content=exact + b" ",
        headers={**bundle.headers(csrf), "Idempotency-Key": "size-over"},
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_active_session_cap_maps_45001(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    for i in range(20):
        sid = str(uuid.uuid4())
        resp = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4),
                   key=f"cap-{i}", expected_version=0)
        assert resp.status_code == 201, (i, resp.text)
    resp = put(bundle, csrf, session_obj(str(uuid.uuid4()), puzzle, grid, size=4),
               key="cap-20", expected_version=0)
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "SESSION_LIMIT_REACHED"


def test_move_limit_and_matrix_bounds(bundle):
    csrf = bundle.login("alice")
    puzzle, grid = make_unique_puzzle(4)
    sid = str(uuid.uuid4())
    resp = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4,
                                         moves=[[0, 0, 0, 0]] * 5001),
               key="m-1", expected_version=0)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "VALIDATION_FAILED"
    resp = put(bundle, csrf, session_obj(sid, puzzle, grid, size=4,
                                         moves=[[0, 0, 0, 0], [4, 0, 1, 2]]),
               key="m-2", expected_version=0)
    assert resp.status_code == 400  # row index out of bounds


def test_sqlstate_mapping_table():
    from app.errors import api_error_from_sqlstate

    cases = {
        "42501": "AUTH_REQUIRED",
        "45001": "SESSION_LIMIT_REACHED",
        "45002": "VERSION_CONFLICT",
        "45003": "VALIDATION_FAILED",
        "45004": "NOT_FOUND",
        "45005": "IDEMPOTENCY_CONFLICT",
        "45006": "UNSUPPORTED_SCHEMA_VERSION",
        "45007": "PAYLOAD_TOO_LARGE",
        "45008": "UNSUPPORTED_VARIANT",
    }
    for state, code in cases.items():
        assert api_error_from_sqlstate(state, "constraint").code == code
    assert api_error_from_sqlstate("XX999", None).code == "INTERNAL_ERROR"
    # only the machine-safe fields of a well-formed JSON detail are extracted;
    # any other shape (raw SQL text) is dropped entirely, never echoed
    err = api_error_from_sqlstate(
        "45002", '{"currentVersion":7,"updatedAt":"2026-01-15T12:00:00.000Z","other":"secret"}'
    )
    body = err.to_body("r")["error"]
    assert body["currentVersion"] == 7 and "other" not in body
    noisy = api_error_from_sqlstate(
        "45002", 'boom; select * from app_private.x where "currentVersion"=7'
    ).to_body("r")["error"]
    assert "select" not in noisy["message"] and "currentVersion" not in noisy
