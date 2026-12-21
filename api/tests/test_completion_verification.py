"""Server-side completion verification (REQ-053, REQ-054, REQ-056, REQ-091).

The client never submits a grid it controls at completion time: the BFF
re-reads the STORED session (owner-scoped) and verifies the stored puzzle +
grid with the rules engine, including a bounded unique-solution proof.
"""

import uuid

import pytest

from rules.fixture import load_shared_fixture
from rules.grid import grid_conflict_reason, is_complete, validate_matrix
from rules.solver import BudgetExceededError, count_solutions, solve_one
from rules.verification import (
    COMPLETION_VERIFY_BUDGET_MS,
    OutcomeCode,
    verify_completion,
)
from support.testdata import make_unique_puzzle, pattern_solution


def fixture_case(case_id):
    fixture = load_shared_fixture()
    return next(c for c in fixture.cases if c["id"] == case_id)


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


def save_session(bundle, csrf, session, *, key=None, expected_version=0):
    sid = session["sessionId"]
    return bundle.client.put(
        f"/api/v1/sessions/{sid}",
        json={"session": session, "expectedVersion": expected_version},
        headers={
            **bundle.headers(csrf),
            "Idempotency-Key": key or str(uuid.uuid4()),
        },
    )


def complete(bundle, csrf, sid, *, key=None, **body):
    return bundle.client.post(
        f"/api/v1/sessions/{sid}/complete",
        json={"expectedVersion": body.pop("expected_version", 1), **body},
        headers={**bundle.headers(csrf), "Idempotency-Key": key or str(uuid.uuid4())},
    )


# ---------------------------------------------------------------------------
# rules-engine unit behaviour
# ---------------------------------------------------------------------------


def test_unique_puzzle_solution_accepts_and_multi_solution_rejects():
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    ok = verify_completion(puzzle, solution, 9, budget_ms=COMPLETION_VERIFY_BUDGET_MS)
    assert ok.accepted and ok.code == OutcomeCode.ACCEPTED
    assert ok.http_status == 200

    sparse = [[0 if (r + c) % 2 else puzzle[r][c] for c in range(9)] for r in range(9)]
    assert count_solutions(sparse, 9, "classic", limit=2) == 2
    bad = verify_completion(sparse, pattern_solution(9), 9)
    assert not bad.accepted
    assert bad.code == OutcomeCode.PUZZLE_NOT_UNIQUE
    assert bad.error_code == "INVALID_COMPLETION"


def test_verification_rejects_bad_shapes_and_states():
    puzzle, solution = make_unique_puzzle(9, target_clues=30)

    missing = [[*row] for row in solution]
    missing[0][0] = 0
    assert verify_completion(puzzle, missing, 9).code == OutcomeCode.INCOMPLETE

    clue_flip = [[*row] for row in solution]
    r = next((i, j) for i in range(9) for j in range(9) if puzzle[i][j])
    clue_flip[r[0]][r[1]] = 1 + (puzzle[r[0]][r[1]] % 9)
    assert verify_completion(puzzle, clue_flip, 9).code == OutcomeCode.CLUES_MODIFIED

    dup = [[*row] for row in solution]
    dup[0][0], dup[0][1] = dup[0][1], dup[0][0]
    out = verify_completion(puzzle, dup, 9)
    assert not out.accepted
    # clue-preserving check may fire before the rule check, depending on cells
    assert out.code in {
        OutcomeCode.RULE_VIOLATION,
        OutcomeCode.SOLUTION_MISMATCH,
        OutcomeCode.CLUES_MODIFIED,
    }

    assert verify_completion(puzzle, solution, 5).code == OutcomeCode.UNSUPPORTED_SIZE
    assert verify_completion("x", solution, 9).code == OutcomeCode.INVALID_GRID
    assert verify_completion(puzzle, solution, 9, variant="killer").code == (
        OutcomeCode.UNSUPPORTED_VARIANT
    )


def test_budget_exceeded_fails_closed():
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    # a frozen clock with a zero budget trips the fail-closed path
    out = verify_completion(puzzle, solution, 9, budget_ms=0, monotonic=lambda: 0.0)
    assert not out.accepted
    assert out.code == OutcomeCode.BUDGET_EXCEEDED
    assert out.http_status == 503
    assert out.error_code == "DEPENDENCY_UNAVAILABLE"


def test_anti_knight_fixture_semantics_under_rules():
    ok_case = fixture_case("ak-9x9-complete-solution")
    assert grid_conflict_reason(ok_case["grid"], 9, "anti_knight") is None
    assert is_complete(ok_case["grid"])
    assert count_solutions(ok_case["grid"], 9, "anti_knight", limit=2) == 1

    bad_case = fixture_case("ak-9x9-classic-valid-anti-knight-invalid")
    assert grid_conflict_reason(bad_case["grid"], 9, "classic") is None  # classic-valid
    assert grid_conflict_reason(bad_case["grid"], 9, "anti_knight") == "anti_knight_conflict"

    # the solver refuses to even seed from a rule-violating clue grid
    from rules.geometry import RuleInputError

    with pytest.raises(RuleInputError):
        solve_one(bad_case["grid"], 9, "anti_knight")
    out = verify_completion(bad_case["grid"], bad_case["grid"], 9, variant="anti_knight")
    assert not out.accepted
    assert out.code in {OutcomeCode.PUZZLE_RULE_VIOLATION, OutcomeCode.RULE_VIOLATION}
    assert out.error_code == "INVALID_COMPLETION"


def test_variant_gate_matrix():
    good = fixture_case("ak-9x9-complete-solution")
    out = verify_completion(good["grid"], good["grid"], 9, variant="anti_knight")
    assert out.accepted  # golden vector: knight-valid complete solution, unique
    # knight rules are only enabled on 9x9/12x12 (§16.10.7)
    assert verify_completion(good["grid"], good["grid"], 6, variant="anti_knight").code == (
        OutcomeCode.UNSUPPORTED_VARIANT
    )
    assert verify_completion(good["grid"], good["grid"], 4, variant="anti_knight").code == (
        OutcomeCode.UNSUPPORTED_VARIANT
    )
    outv2 = verify_completion(good["grid"], good["grid"], 9, variant="anti_knight", variant_version=2)
    assert outv2.code == OutcomeCode.UNSUPPORTED_VARIANT_VERSION
    # unsupported board size never reaches the solver
    small = pattern_solution(4)
    assert verify_completion(small, small, 5).code == OutcomeCode.UNSUPPORTED_SIZE


# ---------------------------------------------------------------------------
# over HTTP: the STORED session is what gets verified
# ---------------------------------------------------------------------------


def test_api_accepts_server_verified_completion(bundle):
    csrf = bundle.login("alice")
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    sid = str(uuid.uuid4())
    put = save_session(bundle, csrf, session_obj(sid, puzzle, solution))
    assert put.status_code == 201, put.text
    assert put.json()["version"] == 1

    done = complete(bundle, csrf, sid)
    assert done.status_code == 200, done.text
    body = done.json()
    assert uuid.UUID(body["gameId"])
    assert body["completedAt"].endswith("Z")
    assert body["progress"]["gamesCompleted"] == 1
    # moved out of active into completed
    assert bundle.client.get("/api/v1/sessions").json()["items"] == []
    completed_list = bundle.client.get("/api/v1/sessions", params={"status": "completed"})
    assert completed_list.json()["items"][0]["isComplete"] is True
    got = bundle.client.get(f"/api/v1/sessions/{sid}")
    assert got.json()["session"]["status"] == "completed"


def test_api_rejects_completion_for_multi_solution_puzzle(bundle):
    # A stored puzzle with more than one solution can never be proven unique;
    # completion fails closed even though the stored grid is a legitimate
    # complete, classic-valid, clue-preserving solution.
    csrf = bundle.login("alice")
    partial = fixture_case("ak-9x9-classic-valid-partial")
    one_solution = solve_one(partial["grid"], 9, "classic")
    assert one_solution is not None
    assert count_solutions(partial["grid"], 9, "classic", limit=2) == 2
    sid = str(uuid.uuid4())
    put = save_session(bundle, csrf, session_obj(sid, partial["grid"], one_solution))
    assert put.status_code == 201, put.text
    done = complete(bundle, csrf, sid)
    assert done.status_code == 422
    assert done.json()["error"]["code"] == "INVALID_COMPLETION"
    # nothing was recorded
    assert bundle.sb.completed == {}
    assert (list(bundle.sb.profiles)[0], sid) in bundle.sb.saved


def test_api_rejects_anti_knight_conflict_via_stored_session(bundle):
    csrf = bundle.login("alice")
    bad = fixture_case("ak-9x9-classic-valid-anti-knight-invalid")
    sid = str(uuid.uuid4())
    put = save_session(
        bundle, csrf, session_obj(sid, bad["grid"], bad["grid"], variant="anti_knight")
    )
    assert put.status_code == 201, put.text
    done = complete(bundle, csrf, sid)
    assert done.status_code == 422
    assert done.json()["error"]["code"] == "INVALID_COMPLETION"


def test_api_verifies_anti_knight_unique_fixture_case(bundle):
    csrf = bundle.login("alice")
    good = fixture_case("ak-9x9-unique-puzzle")
    solution = solve_one(good["grid"], 9, "anti_knight")
    assert solution is not None
    sid = str(uuid.uuid4())
    put = save_session(
        bundle, csrf, session_obj(sid, good["grid"], solution, variant="anti_knight")
    )
    assert put.status_code == 201, put.text
    done = complete(bundle, csrf, sid)
    assert done.status_code == 200, done.text
    assert done.json()["progress"]["byVariant"]["anti_knight"]["games"] == 1


def test_api_incomplete_stored_grid_rejected(bundle):
    csrf = bundle.login("alice")
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    partial = [[*row] for row in solution]
    for r in range(9):
        for c in range(9):
            if not puzzle[r][c]:
                partial[r][c] = 0
    sid = str(uuid.uuid4())
    assert save_session(bundle, csrf, session_obj(sid, puzzle, partial)).status_code == 201
    done = complete(bundle, csrf, sid)
    assert done.status_code == 422
    assert done.json()["error"]["code"] == "INVALID_COMPLETION"


def test_api_fail_closed_when_verification_budget_blown(bundle, monkeypatch):
    csrf = bundle.login("alice")
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    sid = str(uuid.uuid4())
    assert save_session(bundle, csrf, session_obj(sid, puzzle, solution)).status_code == 201

    from app import routes_data

    monkeypatch.setattr(
        routes_data,
        "verify_completion",
        lambda *a, **k: type(
            "O",
            (),
            {
                "accepted": False,
                "http_status": 503,
                "code": OutcomeCode.BUDGET_EXCEEDED,
                "error_code": "DEPENDENCY_UNAVAILABLE",
            },
        )(),
    )
    done = complete(bundle, csrf, sid, key="k-budget")
    assert done.status_code == 503
    assert done.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"
    # fail closed: nothing completed; the session row is untouched; the
    # idempotency slot was released so a retry may reuse the key
    assert bundle.sb.completed == {}
    got = bundle.client.get(f"/api/v1/sessions/{sid}").json()
    assert got["session"].get("status") != "completed" and got["version"] == 1


def test_client_counter_overrides_use_stored_when_absent(bundle):
    # complete without elapsedMs/mistakes/hints falls back to the stored row
    csrf = bundle.login("alice")
    puzzle, solution = make_unique_puzzle(9, target_clues=30)
    sid = str(uuid.uuid4())
    assert (
        save_session(
            bundle,
            csrf,
            session_obj(sid, puzzle, solution, elapsedMs=4242, mistakes=3, hintsUsed=1),
        ).status_code
        == 201
    )
    done = complete(bundle, csrf, sid)
    assert done.status_code == 200, done.text
    row = bundle.sb.completed[(list(bundle.sb.profiles)[0], sid)]
    assert row["elapsed_ms"] == 4242
    assert row["mistakes"] == 3
    assert row["hints_used"] == 1


def test_completion_of_missing_session_is_non_disclosing_404(bundle):
    csrf = bundle.login("alice")
    done = complete(bundle, csrf, str(uuid.uuid4()))
    assert done.status_code == 404
    assert done.json()["error"]["code"] == "NOT_FOUND"
