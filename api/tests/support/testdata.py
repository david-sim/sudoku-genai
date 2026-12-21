"""Deterministic unique-puzzle helpers shared by the /api/v1 tests."""

from __future__ import annotations

import hashlib

from rules.solver import count_solutions


def pattern_solution(size: int) -> list[list[int]]:
    """A known-valid complete grid (classic bands/stacks pattern)."""
    if size not in (4, 6, 9, 12):
        raise ValueError("unsupported size")
    from rules.geometry import get_grid_config

    cfg = get_grid_config(size)
    rows_per_box, cols_per_box = cfg.box_height, cfg.box_width
    grid = [[0] * size for _ in range(size)]
    for r in range(size):
        for c in range(size):
            value = (
                cols_per_box * (r % rows_per_box) + r // rows_per_box + c
            ) % size + 1
            grid[r][c] = value
    # validate the generator itself (fail fast, not silently)
    from rules.grid import grid_conflict_reason

    assert grid_conflict_reason(grid, size, "classic") is None
    return grid


def make_unique_puzzle(size: int = 9, *, variant: str = "classic", target_clues: int = 30):
    """Carve a unique-solution puzzle out of the pattern grid (deterministic).

    Cells are removed in a fixed pseudo-random order seeded from the size;
    every candidate removal is re-proven unique with the SAME solver the BFF
    uses in production, so fixtures can never drift from the engine.
    """
    grid = pattern_solution(size)
    if variant == "anti_knight" and size not in (9, 12):
        raise ValueError("anti_knight only on 9/12")
    cells = [(r, c) for r in range(size) for c in range(size)]
    seed = hashlib.sha256(f"{size}:{variant}".encode()).digest()

    def order_key(index: int) -> bytes:
        return hashlib.sha256(seed + index.to_bytes(4, "big")).digest()

    cells.sort(key=lambda cell: hashlib.sha256(
        seed + (cell[0] * size + cell[1]).to_bytes(4, "big")
    ).digest())
    removed = 0
    for r, c in cells:
        if size * size - removed <= target_clues:
            break
        grid[r][c] = 0
        if count_solutions(grid, size, variant, limit=2) != 1:
            grid[r][c] = pattern_solution(size)[r][c]
        else:
            removed += 1
    puzzle = [row[:] for row in grid]
    solution = pattern_solution(size)
    # fill blanks with the solution to get a complete, rule-valid grid
    for r in range(size):
        for c in range(size):
            if puzzle[r][c] == 0:
                puzzle[r][c] = solution[r][c]
    return grid, solution
