import { Cell, GridSize, SessionState, Variant } from '../../types';
import { getGridConfig } from '../../sudoku/config';
import { ConstraintSolver, isGridValid } from '../../sudoku/solverCore';
import { findKnightConflict, knightNeighbors } from '../../sudoku/rules';

export const TEST_SESSION_ID = '123e4567-e89b-42d3-a456-426614174000';
export const TEST_CREATED_AT = '2026-01-01T00:00:00.000Z';
export const TEST_UPDATED_AT = '2026-01-01T00:05:00.000Z';
export const FIXED_NOW = () => new Date(TEST_CREATED_AT);

export function emptyNumberGrid(size: number): number[][] {
  return Array.from({ length: size }, () => Array<number>(size).fill(0));
}

export function emptyCells(size: GridSize): Cell[][] {
  return emptyNumberGrid(size).map((row, rowIndex) =>
    row.map((value, colIndex) => ({
      value,
      isFixed: false,
      row: rowIndex,
      col: colIndex,
    }))
  );
}

// Builds a puzzle grid (clues fixed/non-zero, everything else empty) from
// [row, col, value] clues.
export function puzzleCells(
  size: GridSize,
  clues: Array<[number, number, number]>
): Cell[][] {
  const cells = emptyCells(size);
  for (const [row, col, value] of clues) {
    cells[row][col] = { value, isFixed: true, row, col };
  }
  return cells;
}

export function solveEmptyGrid(
  size: GridSize,
  variant: Variant = 'classic'
): number[][] {
  const grid = emptyNumberGrid(size);
  const solver = new ConstraintSolver(grid, size, { variant, variantVersion: 1 });
  if (!solver.solve()) throw new Error('test fixture solve failed');
  return grid;
}

function boxIndex(size: GridSize, row: number, col: number): number {
  const config = getGridConfig(size);
  return (
    Math.floor(row / config.boxHeight) * config.boxesPerRow +
    Math.floor(col / config.boxWidth)
  );
}

// A complete classic-valid grid that contains at least one knight conflict, so
// it is invalid under anti_knight (used for rule-invalid completion tests).
export function completeClassicWithKnightConflict(size: GridSize): number[][] {
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      for (const [nextRow, nextCol] of knightNeighbors(row, col, size)) {
        if (boxIndex(size, row, col) === boxIndex(size, nextRow, nextCol)) continue;
        const grid = emptyNumberGrid(size);
        grid[row][col] = 7;
        grid[nextRow][nextCol] = 7;
        const solver = new ConstraintSolver(grid, size);
        if (!solver.solve()) continue;
        if (isGridValid(grid, size) && findKnightConflict(grid, size) !== null) {
          return grid;
        }
      }
    }
  }
  throw new Error('no classic-valid knight-conflict grid found');
}

export function worstCaseTwelveState(): SessionState {
  const size: GridSize = 12;
  const puzzle = emptyNumberGrid(12);
  puzzle[0][0] = 12;
  const grid: Cell[][] = Array.from({ length: 12 }, (_, row) =>
    Array.from({ length: 12 }, (_, col) => ({
      value: 12,
      isFixed: row === 0 && col === 0,
      row,
      col,
    }))
  );
  const moves = Array.from({ length: 4000 }, () => [11, 11, 12, 12] as [
    number,
    number,
    number,
    number
  ]);

  return {
    sessionId: TEST_SESSION_ID,
    size,
    variant: 'classic',
    variantVersion: 1,
    puzzle,
    grid,
    elapsedMs: 999999999,
    timerStatus: 'paused',
    isComplete: false,
    moves,
    movesTruncated: false,
    droppedMoveCount: 0,
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
  };
}
