"""Rule validation for a single grid (row/column/box + Anti-Knight).

Parity target (read-only): ``src/sudoku/solverCore.ts``
(``validateNumberGrid`` / ``ConstraintSolver.loadMasks``) and
``src/sudoku/rules.ts`` (``findKnightConflict``). The precedence of reported
conflict reasons mirrors the TypeScript engine deliberately: the knight scan
runs before the row/column/box mask pass (constructor order there), and within
the mask pass cells are scanned row-major checking row, then column, then box.
"""

from __future__ import annotations

from rules.geometry import (
    VARIANT_ANTI_KNIGHT,
    VARIANT_CLASSIC,
    RuleInputError,
    box_index,
    get_grid_config,
    knight_neighbours,
)

REASON_ROW = "row_conflict"
REASON_COLUMN = "column_conflict"
REASON_BOX = "box_conflict"
REASON_KNIGHT = "anti_knight_conflict"

FIXTURE_REASONS: frozenset[str] = frozenset(
    {REASON_ROW, REASON_COLUMN, REASON_BOX, REASON_KNIGHT}
)


def validate_matrix(grid: object, size: int) -> list[list[int]]:
    """Strict shape/value validation: ``size`` rows x ``size`` ints in ``0..size``.

    Raises :class:`RuleInputError` (message never echoes user data).
    """
    config = get_grid_config(size)
    if not isinstance(grid, (list, tuple)) or len(grid) != size:
        raise RuleInputError("grid must have exactly size rows")
    out: list[list[int]] = []
    for row_index, row in enumerate(grid):
        if not isinstance(row, (list, tuple)) or len(row) != size:
            raise RuleInputError("grid rows must have exactly size cells")
        parsed: list[int] = []
        for col_index, value in enumerate(row):
            if isinstance(value, bool) or not isinstance(value, int):
                raise RuleInputError("grid values must be integers")
            if value < 0 or value > config.symbols:
                raise RuleInputError("grid value out of range")
            parsed.append(value)
        out.append(parsed)
    return out


def is_complete(grid: list[list[int]]) -> bool:
    """True when no cell is empty (0)."""
    return all(value != 0 for row in grid for value in row)


def find_knight_conflict(
    grid: list[list[int]], size: int
) -> tuple[tuple[int, int], tuple[int, int]] | None:
    """First knight-peer pair sharing a non-zero symbol (TS ``findKnightConflict``)."""
    for row in range(size):
        for col in range(size):
            value = grid[row][col]
            if value == 0:
                continue
            for nr, nc in knight_neighbours(row, col, size):
                if grid[nr][nc] == value:
                    return (row, col), (nr, nc)
    return None


def grid_conflict_reason(
    grid: object, size: int, variant: str = VARIANT_CLASSIC
) -> str | None:
    """Return the first violated constraint's reason token, or ``None``.

    ``None`` means "no rule violation detectable from this partial grid" — it
    does *not* imply the grid is solvable or complete.
    """
    if variant not in (VARIANT_CLASSIC, VARIANT_ANTI_KNIGHT):
        raise RuleInputError("unknown variant")
    cells = validate_matrix(grid, size)
    config = get_grid_config(size)

    if variant == VARIANT_ANTI_KNIGHT:
        if find_knight_conflict(cells, config.size) is not None:
            return REASON_KNIGHT

    row_masks = [0] * config.size
    col_masks = [0] * config.size
    box_masks = [0] * box_index_count(config.size)
    for row in range(config.size):
        for col in range(config.size):
            value = cells[row][col]
            if value == 0:
                continue
            bit = 1 << (value - 1)
            box = box_index(config.size, row, col)
            if row_masks[row] & bit:
                return REASON_ROW
            if col_masks[col] & bit:
                return REASON_COLUMN
            if box_masks[box] & bit:
                return REASON_BOX
            row_masks[row] |= bit
            col_masks[col] |= bit
            box_masks[box] |= bit
    return None


def box_index_count(size: int) -> int:
    """Number of distinct box ids (upper bound used for mask array sizing)."""
    config = get_grid_config(size)
    return ((size + config.box_height - 1) // config.box_height) * config.boxes_per_row + 1


def is_valid_grid(
    grid: object, size: int, variant: str = VARIANT_CLASSIC
) -> bool:
    """Valid under the variant rules (partial grids allowed). Malformed -> False."""
    try:
        return grid_conflict_reason(grid, size, variant) is None
    except RuleInputError:
        return False
