"""Grid geometry and knight-peer generation (parity with ``src/sudoku/config.ts``
and ``src/sudoku/rules.ts`` — read-only TypeScript reference, REQ-091).

Everything here is pure and deterministic: no I/O, no time, no randomness.
"""

from __future__ import annotations

from dataclasses import dataclass

# Approved sizes/geometry (docs/ARCHITECTURE.md §2.2, TECHNICAL_SPEC §16.10.7).
# 12x12 uses 3x4 boxes (height 3, width 4) with symbols 1..12.
SUPPORTED_SIZES: tuple[int, ...] = (4, 6, 9, 12)

# Variant rule registry (REQ-091: Anti-Knight is the ONLY approved variant and
# it applies to 9x9/12x12 at version 1 only).
VARIANT_CLASSIC = "classic"
VARIANT_ANTI_KNIGHT = "anti_knight"
SUPPORTED_VARIANTS: frozenset[str] = frozenset({VARIANT_CLASSIC, VARIANT_ANTI_KNIGHT})
VARIANT_VERSION = 1
ANTI_KNIGHT_SIZES: frozenset[int] = frozenset({9, 12})

# Mirrors ``KNIGHT_DELTAS`` in src/sudoku/rules.ts exactly, in the same order:
# (|dr|, |dc|) in {(1,2), (2,1)} for all eight signed offsets.
KNIGHT_DELTAS: tuple[tuple[int, int], ...] = (
    (1, 2),
    (2, 1),
    (2, -1),
    (1, -2),
    (-1, -2),
    (-2, -1),
    (-2, 1),
    (-1, 2),
)


@dataclass(frozen=True)
class GridConfig:
    size: int
    box_height: int
    box_width: int
    boxes_per_row: int
    symbols: int


GRID_CONFIGS: dict[int, GridConfig] = {
    4: GridConfig(4, 2, 2, 2, 4),
    6: GridConfig(6, 2, 3, 2, 6),
    9: GridConfig(9, 3, 3, 3, 9),
    12: GridConfig(12, 3, 4, 3, 12),
}


class RuleInputError(ValueError):
    """Malformed grid/size/variant input. Never carries user data in its message."""


def get_grid_config(size: int) -> GridConfig:
    """Return the geometry for ``size``; raises RuleInputError when unsupported."""
    if not isinstance(size, int) or isinstance(size, bool):
        raise RuleInputError("size must be an integer")
    config = GRID_CONFIGS.get(size)
    if config is None:
        raise RuleInputError("unsupported grid size")
    return config


def is_supported_size(size: int) -> bool:
    return isinstance(size, int) and not isinstance(size, bool) and size in GRID_CONFIGS


def variant_enabled_for(size: int, variant: str, variant_version: int) -> bool:
    """Whether a (size, variant, variantVersion) combination is approved (§4.4)."""
    if variant not in SUPPORTED_VARIANTS or variant_version != VARIANT_VERSION:
        return False
    if variant == VARIANT_ANTI_KNIGHT:
        return size in ANTI_KNIGHT_SIZES
    return is_supported_size(size)


def box_index(size: int, row: int, col: int) -> int:
    """Box id for a cell — same formula as ``ConstraintSolver.boxIndex`` (TS)."""
    config = get_grid_config(size)
    return (row // config.box_height) * config.boxes_per_row + (col // config.box_width)


def box_count(size: int) -> int:
    config = get_grid_config(size)
    return config.boxes_per_row * ((size + config.box_height - 1) // config.box_height)


def knight_neighbours(row: int, col: int, size: int) -> list[tuple[int, int]]:
    """In-bounds knight neighbours of ``(row, col)`` in ``KNIGHT_DELTAS`` order.

    Parity target: ``knightNeighbors`` in src/sudoku/rules.ts.
    """
    out: list[tuple[int, int]] = []
    for dr, dc in KNIGHT_DELTAS:
        nr, nc = row + dr, col + dc
        if 0 <= nr < size and 0 <= nc < size:
            out.append((nr, nc))
    return out


def knight_peer_pairs(size: int) -> list[tuple[tuple[int, int], tuple[int, int]]]:
    """Directed knight peer pairs, row-major by cell then by delta order.

    Must match ``peers["<size>"]`` of the shared fixture (448 pairs for 9x9 and
    880 for 12x12; one entry per *directed* neighbour relation — asserted in
    ``api/tests/test_rules_parity.py``).
    """
    pairs: list[tuple[tuple[int, int], tuple[int, int]]] = []
    for row in range(size):
        for col in range(size):
            for neighbour in knight_neighbours(row, col, size):
                pairs.append(((row, col), neighbour))
    return pairs


def knight_peer_matrix(size: int) -> list[list[int]]:
    """For each cell index ``row*size+col``: indices of its knight neighbours."""
    matrix: list[list[int]] = [[] for _ in range(size * size)]
    for row in range(size):
        for col in range(size):
            here = row * size + col
            for nr, nc in knight_neighbours(row, col, size):
                matrix[here].append(nr * size + nc)
    return matrix
