"""TS↔Python shared-fixture parity + vendored-copy drift (REQ-091 / T-003 suite).

The TypeScript engine (src/sudoku) and this Python engine must agree on the
same golden vectors; the vendored copy must be byte-identical to the canonical
`shared/variants/anti_knight-v1.json` while `shared/` is not yet committed.
"""

from __future__ import annotations

import hashlib

import pytest

from rules.fixture import (
    CANONICAL_PATH,
    FIXTURE_NAME,
    VENDORED_PATH,
    FixtureError,
    load_shared_fixture,
)
from rules.geometry import KNIGHT_DELTAS, knight_peer_pairs
from rules.grid import grid_conflict_reason, is_complete, validate_matrix
from rules.solver import count_solutions

PINNED_SHA256 = "dda4092f3ad075a99d6c4d5c78b89cb6945f9acd12245914e69137377e73c676"


def test_vendored_fixture_present_and_pinned():
    assert VENDORED_PATH.is_file(), f"missing {VENDORED_PATH}"
    digest = hashlib.sha256(VENDORED_PATH.read_bytes()).hexdigest()
    assert digest == PINNED_SHA256


def test_canonical_copy_not_drifted():
    """When the repo checkout also has shared/variants, the copies must match."""
    if not CANONICAL_PATH.is_file():
        pytest.skip("canonical shared/variants not present in this checkout")
    assert CANONICAL_PATH.read_bytes() == VENDORED_PATH.read_bytes()


def test_fixture_metadata_shape():
    fixture = load_shared_fixture()
    assert fixture.variant == "anti_knight"
    assert fixture.variant_version == 1
    assert fixture.enabled_sizes == [9, 12]
    assert [list(d) for d in KNIGHT_DELTAS] == fixture.knight_offsets
    assert len(fixture.cases) == 11
    assert fixture.path.name == FIXTURE_NAME


def test_fixture_load_failure_is_typed(tmp_path):
    bad = tmp_path / FIXTURE_NAME
    bad.write_text('{"variant": "classic"}', encoding="utf-8")
    with pytest.raises(FixtureError):
        load_shared_fixture(prefer=bad)


@pytest.mark.parametrize("size,expected", [(9, 448), (12, 880)])
def test_knight_peer_pairs_match_fixture(size, expected):
    fixture = load_shared_fixture()
    peers = fixture.peers(size)
    pairs = knight_peer_pairs(size)
    assert len(pairs) == expected
    # identical content AND order with the TS-generated fixture
    assert [[[a[0], a[1]], [b[0], b[1]]] for (a, b) in pairs] == peers
    for pair in peers:
        [r1, c1], [r2, c2] = pair
        assert sorted((abs(r1 - r2), abs(c1 - c2))) == [1, 2]


@pytest.mark.parametrize("case", load_shared_fixture().cases, ids=lambda c: c["id"])
def test_golden_case_parity(case):
    grid = case["grid"]
    size = case["size"]
    expect = case["expect"]
    validate_matrix(grid, size)  # must at least parse
    reason = grid_conflict_reason(grid, size, "anti_knight")
    if not expect["valid"]:
        assert reason == expect["reason"], case["id"]
        return
    assert reason is None, case["id"]
    if expect.get("complete"):
        assert is_complete(grid)
    if "solutionCount" in expect:
        assert count_solutions(grid, size, "anti_knight", limit=3) == expect["solutionCount"]
    if "minSolutionCount" in expect:
        assert (
            count_solutions(grid, size, "anti_knight", limit=expect["minSolutionCount"])
            >= expect["minSolutionCount"]
        )


def test_unique_cases_are_fast():
    """REQ-091 performance bound: unique verification well under budget."""
    import time

    fixture = load_shared_fixture()
    for case in fixture.cases:
        if case["expect"].get("solutionCount") == 1:
            start = time.monotonic()
            count_solutions(case["grid"], case["size"], "anti_knight", limit=2)
            assert (time.monotonic() - start) * 1000 < 2000
