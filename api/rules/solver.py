"""Bitmask/MRV solution counter with a fail-closed time budget.

Parity target (read-only): ``ConstraintSolver`` in ``src/sudoku/solverCore.ts``
(``fits``/``search``/``countSolutions(limit)``). Like the TypeScript engine:

* candidates are eliminated with row/column/box bitmasks, plus — for
  ``anti_knight`` — a per-cell knight-peer bitmask maintained on placement and
  backtracking (TECHNICAL_SPEC §16.10.7);
* the next cell is chosen by minimum remaining values with a deterministic
  row-major tie-break;
* ``count_solutions(limit=2)`` stops early, so callers get "unique" (``1``) vs
  "not unique" (``2``) without an exhaustive search.

Uniqueness for ``anti_knight`` isAnti-Knight uniqueness, not classic uniqueness
(and vice versa) — the rule set is variant-specific (§16.10.7).

Budget: when ``budget_ms`` is given, the search aborts with
:class:`BudgetExceededError` instead of returning a guess. Callers must treat an
abort as **fail closed** (never record an unverified completion, §4.5).
"""

from __future__ import annotations

import time
from typing import Callable

from rules.geometry import (
    VARIANT_ANTI_KNIGHT,
    VARIANT_CLASSIC,
    RuleInputError,
    box_index,
    get_grid_config,
    knight_neighbours,
)
from rules.grid import validate_matrix

# Nodes between budget checks: keeps the clock call overhead negligible while
# still aborting promptly (a 12x12 node is cheap, so 2k nodes is a few ms).
_BUDGET_CHECK_INTERVAL = 2048


class BudgetExceededError(Exception):
    """Verification budget exhausted. Carries no grid or user data."""


class _Engine:
    __slots__ = (
        "size",
        "symbols",
        "full_mask",
        "cells",
        "row_of",
        "col_of",
        "box_of",
        "knight_of",
        "row_mask",
        "col_mask",
        "box_mask",
        "knight_mask",
        "knight_counts",
        "use_knight",
        "count",
        "monotonic",
        "deadline",
        "nodes",
        "solution",
    )

    def __init__(
        self,
        grid: list[list[int]],
        size: int,
        variant: str,
        *,
        budget_ms: float | None,
        monotonic: Callable[[], float],
    ) -> None:
        if variant not in (VARIANT_CLASSIC, VARIANT_ANTI_KNIGHT):
            raise RuleInputError("unknown variant")
        config = get_grid_config(size)
        self.size = config.size
        self.symbols = config.symbols
        self.full_mask = (1 << config.symbols) - 1
        self.cells = validate_matrix(grid, config.size)
        self.use_knight = variant == VARIANT_ANTI_KNIGHT
        self.monotonic = monotonic
        self.deadline = None if budget_ms is None else monotonic() + (budget_ms / 1000.0)
        self.nodes = 0
        self.count = 0
        self.solution: list[list[int]] | None = None

        n = config.size * config.size
        self.row_of = [i // config.size for i in range(n)]
        self.col_of = [i % config.size for i in range(n)]
        self.box_of = [box_index(config.size, r, c) for r, c in zip(self.row_of, self.col_of)]
        self.knight_of: list[list[int]] = [[] for _ in range(n)]
        if self.use_knight:
            for row in range(config.size):
                for col in range(config.size):
                    here = row * config.size + col
                    self.knight_of[here] = [
                        nr * config.size + nc
                        for nr, nc in knight_neighbours(row, col, config.size)
                    ]
        self.row_mask = [0] * config.size
        self.col_mask = [0] * config.size
        self.box_mask = [0] * (max(self.box_of) + 1)
        self.knight_mask = [0] * n
        self.knight_counts = [[0] * (config.symbols + 1) for _ in range(n)]

        for row in range(config.size):
            for col in range(config.size):
                value = self.cells[row][col]
                if value:
                    if not self._place(row * config.size + col, value):
                        raise RuleInputError("clue set violates the rules")

    # --- placement ----------------------------------------------------------
    def _place(self, index: int, value: int) -> bool:
        bit = 1 << (value - 1)
        r, c, b = self.row_of[index], self.col_of[index], self.box_of[index]
        if self.row_mask[r] & bit or self.col_mask[c] & bit or self.box_mask[b] & bit:
            return False
        if self.use_knight and self.knight_mask[index] & bit:
            return False
        self.cells[r][c] = value
        self.row_mask[r] |= bit
        self.col_mask[c] |= bit
        self.box_mask[b] |= bit
        if self.use_knight:
            for neighbour in self.knight_of[index]:
                if self.knight_counts[neighbour][value] == 0:
                    self.knight_mask[neighbour] |= bit
                self.knight_counts[neighbour][value] += 1
        return True

    def _clear(self, index: int, value: int) -> None:
        bit = 1 << (value - 1)
        r, c, b = self.row_of[index], self.col_of[index], self.box_of[index]
        self.cells[r][c] = 0
        self.row_mask[r] &= ~bit
        self.col_mask[c] &= ~bit
        self.box_mask[b] &= ~bit
        if self.use_knight:
            for neighbour in self.knight_of[index]:
                left = self.knight_counts[neighbour][value] - 1
                self.knight_counts[neighbour][value] = left
                if left == 0:
                    self.knight_mask[neighbour] &= ~bit

    # --- search -------------------------------------------------------------
    def _candidate_mask(self, index: int) -> int:
        blocked = (
            self.row_mask[self.row_of[index]]
            | self.col_mask[self.col_of[index]]
            | self.box_mask[self.box_of[index]]
        )
        if self.use_knight:
            blocked |= self.knight_mask[index]
        return self.full_mask & ~blocked

    def _check_budget(self, *, entry: bool = False) -> None:
        """Fail closed once the deadline passes (checked at entry and every N nodes)."""
        if self.deadline is None:
            return
        self.nodes += 1
        if not entry and self.nodes % _BUDGET_CHECK_INTERVAL:
            return
        if self.monotonic() >= self.deadline:
            raise BudgetExceededError("verification budget exceeded")

    def _search(self, limit: int, want_solution: bool) -> bool:
        self._check_budget()
        size = self.size
        best_index = -1
        best_mask = 0
        best_count = 0
        for row in range(size):
            for col in range(size):
                index = row * size + col
                if self.cells[row][col]:
                    continue
                mask = self._candidate_mask(index)
                if mask == 0:
                    return False
                bits = mask.bit_count()
                if best_index < 0 or bits < best_count:
                    best_index, best_mask, best_count = index, mask, bits
                    if bits == 1:
                        break
            if best_count == 1:
                break

        if best_index < 0:
            self.count += 1
            if want_solution and self.solution is None:
                self.solution = [list(row) for row in self.cells]
            return self.count >= limit

        mask = best_mask
        while mask:
            bit = mask & -mask
            value = bit.bit_length()
            mask ^= bit
            self._place(best_index, value)
            if self._search(limit, want_solution):
                return True
            self._clear(best_index, value)
        return False

    def count_solutions(self, limit: int) -> int:
        if limit < 1:
            return 0
        self._check_budget(entry=True)
        self._search(limit, want_solution=False)
        return self.count

    def solve(self) -> list[list[int]] | None:
        self._check_budget(entry=True)
        self._search(1, want_solution=True)
        return self.solution


def count_solutions(
    grid: object,
    size: int,
    variant: str = VARIANT_CLASSIC,
    *,
    limit: int = 2,
    budget_ms: float | None = None,
    monotonic: Callable[[], float] = time.monotonic,
) -> int:
    """Count solutions up to ``limit`` under ``variant`` rules.

    Raises :class:`rules.grid.RuleInputError` for malformed/violating grids and
    :class:`BudgetExceededError` when ``budget_ms`` elapses (fail closed).
    """
    engine = _Engine(grid if isinstance(grid, list) else _as_list(grid), size, variant,
                     budget_ms=budget_ms, monotonic=monotonic)
    return engine.count_solutions(limit)


def solve_one(
    grid: object,
    size: int,
    variant: str = VARIANT_CLASSIC,
    *,
    budget_ms: float | None = None,
    monotonic: Callable[[], float] = time.monotonic,
) -> list[list[int]] | None:
    """Return the first complete solution found (or ``None``), honouring the budget."""
    engine = _Engine(grid if isinstance(grid, list) else _as_list(grid), size, variant,
                     budget_ms=budget_ms, monotonic=monotonic)
    return engine.solve()


def is_unique(
    grid: object,
    size: int,
    variant: str = VARIANT_CLASSIC,
    *,
    budget_ms: float | None = None,
    monotonic: Callable[[], float] = time.monotonic,
) -> bool:
    """Exactly one solution under ``variant`` rules (False when there are two)."""
    return (
        count_solutions(
            grid, size, variant, limit=2, budget_ms=budget_ms, monotonic=monotonic
        )
        == 1
    )


def _as_list(grid: object) -> list[list[int]]:
    """Normalise tuple-based input for the engine's validator."""
    if isinstance(grid, (list, tuple)):
        return [list(row) if isinstance(row, (list, tuple)) else row for row in grid]
    raise RuleInputError("grid must be a matrix")
