"""§4.5 server-side completion verification (REQ-056 / REQ-091(5)).

The client's "check solution" result is **never** trusted: the BFF loads the
stored session (by owner) and recomputes everything here.

Checks, in order (TECHNICAL_SPEC §16.10.7 "Server-side completion verification"):

(a) allowed ``size`` / ``variant`` / ``variantVersion``
(b) shape/bounds of the stored puzzle and grid matrices
(c) fixed clues of the stored puzzle are unchanged in the grid
(d) the grid is complete (no empty cells) and values are ``1..N``
(e) row/column/box constraints hold
(f) Anti-Knight v1 knight-peer constraints hold
(g) the stored puzzle satisfies the variant rules **and has exactly one
    solution** under them, within the verification budget; the final grid must
    equal that solution

Anything unprovable fails closed: :attr:`OutcomeCode.BUDGET_EXCEEDED` maps to
``503 DEPENDENCY_UNAVAILABLE`` and every other rejection maps to
``422 INVALID_COMPLETION``; in both cases nothing is recorded.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Callable

from rules.geometry import (
    VARIANT_ANTI_KNIGHT,
    VARIANT_CLASSIC,
    RuleInputError,
    SUPPORTED_VARIANTS,
    VARIANT_VERSION,
    is_supported_size,
    variant_enabled_for,
)
from rules.grid import grid_conflict_reason, is_complete, validate_matrix
from rules.solver import BudgetExceededError, count_solutions, solve_one

# Approved verification budget target (§16.10.7: "target p95 <= 2,000 ms").
# config.py (T-003-owned) does not carry this constant, so it lives here and is
# imported by the route; changing it requires an architecture record.
COMPLETION_VERIFY_BUDGET_MS = 2_000


class OutcomeCode:
    """Machine tokens. Only these ever reach an API response (as safe detail)."""

    ACCEPTED = "accepted"
    UNSUPPORTED_SIZE = "unsupported_size"
    UNSUPPORTED_VARIANT = "unsupported_variant"
    UNSUPPORTED_VARIANT_VERSION = "unsupported_variant_version"
    INVALID_PUZZLE = "invalid_puzzle"
    INVALID_GRID = "invalid_grid"
    CLUES_MODIFIED = "clues_modified"
    INCOMPLETE = "incomplete"
    RULE_VIOLATION = "rule_violation"
    PUZZLE_RULE_VIOLATION = "puzzle_rule_violation"
    PUZZLE_NOT_UNIQUE = "puzzle_not_unique"
    SOLUTION_MISMATCH = "solution_mismatch"
    BUDGET_EXCEEDED = "budget_exceeded"


@dataclass(frozen=True)
class VerificationOutcome:
    accepted: bool
    code: str
    reason: str | None = None  # rule reason token (row_conflict/...) when known

    @property
    def http_status(self) -> int:
        if self.accepted:
            return 200
        if self.code == OutcomeCode.BUDGET_EXCEEDED:
            return 503
        return 422

    @property
    def error_code(self) -> str:
        if self.accepted:
            return ""
        if self.code == OutcomeCode.BUDGET_EXCEEDED:
            return "DEPENDENCY_UNAVAILABLE"
        if self.code == OutcomeCode.UNSUPPORTED_VARIANT:
            return "UNSUPPORTED_VARIANT"
        if self.code == OutcomeCode.UNSUPPORTED_SIZE:
            return "VALIDATION_FAILED"
        return "INVALID_COMPLETION"


def _reject(code: str, reason: str | None = None) -> VerificationOutcome:
    return VerificationOutcome(accepted=False, code=code, reason=reason)


def verify_completion(
    puzzle: object,
    grid: object,
    size: int,
    variant: str = VARIANT_CLASSIC,
    variant_version: int = VARIANT_VERSION,
    *,
    budget_ms: float | None = COMPLETION_VERIFY_BUDGET_MS,
    monotonic: Callable[[], float] = time.monotonic,
) -> VerificationOutcome:
    """Verify a completion claim for the **stored** session (a, b, c, ..., g)."""
    # (a) allowed combination
    if not is_supported_size(size):
        return _reject(OutcomeCode.UNSUPPORTED_SIZE)
    if variant not in SUPPORTED_VARIANTS:
        return _reject(OutcomeCode.UNSUPPORTED_VARIANT)
    if variant_version != VARIANT_VERSION:
        return _reject(OutcomeCode.UNSUPPORTED_VARIANT_VERSION)
    if not variant_enabled_for(size, variant, variant_version):
        return _reject(OutcomeCode.UNSUPPORTED_VARIANT)

    # (b) shape/bounds
    try:
        clue_grid = validate_matrix(puzzle, size)
        final_grid = validate_matrix(grid, size)
    except RuleInputError:
        return _reject(OutcomeCode.INVALID_GRID)

    # (g1) the stored puzzle must itself satisfy the variant rules
    puzzle_reason = grid_conflict_reason(clue_grid, size, variant)
    if puzzle_reason is not None:
        return _reject(OutcomeCode.PUZZLE_RULE_VIOLATION, puzzle_reason)

    # (c) fixed clues preserved, (d) complete, (e)/(f) final grid satisfies rules
    for row in range(size):
        for col in range(size):
            clue = clue_grid[row][col]
            if clue and final_grid[row][col] != clue:
                return _reject(OutcomeCode.CLUES_MODIFIED)
    if not is_complete(final_grid):
        return _reject(OutcomeCode.INCOMPLETE)
    grid_reason = grid_conflict_reason(final_grid, size, variant)
    if grid_reason is not None:
        return _reject(OutcomeCode.RULE_VIOLATION, grid_reason)

    # (g2) uniqueness of the stored puzzle under the variant rules, fail closed
    try:
        solutions = count_solutions(
            clue_grid, size, variant, limit=2, budget_ms=budget_ms, monotonic=monotonic
        )
    except BudgetExceededError:
        return _reject(OutcomeCode.BUDGET_EXCEEDED)
    except RuleInputError:
        return _reject(OutcomeCode.PUZZLE_RULE_VIOLATION)
    if solutions != 1:
        return _reject(OutcomeCode.PUZZLE_NOT_UNIQUE)

    # (g3) the submitted grid must be *the* solution of the stored puzzle
    try:
        found = solve_one(
            clue_grid, size, variant, budget_ms=budget_ms, monotonic=monotonic
        )
    except BudgetExceededError:
        return _reject(OutcomeCode.BUDGET_EXCEEDED)
    if found is None or found != final_grid:
        return _reject(OutcomeCode.SOLUTION_MISMATCH)

    return VerificationOutcome(accepted=True, code=OutcomeCode.ACCEPTED)


def anti_knight_active(variant: str, size: int) -> bool:
    """Convenience for callers logging/routing the variant rule set."""
    return variant == VARIANT_ANTI_KNIGHT and size in (9, 12)
