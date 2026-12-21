import { describe, it, expect } from 'vitest';
import { SudokuSolver } from '../sudokuSolver';
import { ConstraintSolver } from '../sudoku/solverCore';
import { isGridValid as coreIsGridValid } from '../sudoku/solverCore';
import { GridSize } from '../types';
import { getGridConfig } from '../sudoku/config';
import { InvalidGridError, UnsupportedVariantError } from '../sudoku/errors';
import { knightNeighbors } from '../sudoku/rules';

function emptyGrid(size: GridSize): number[][] {
  return Array.from({ length: size }, () => Array<number>(size).fill(0));
}

function completeClassicGrid(size: GridSize): number[][] {
  const grid = emptyGrid(size);
  const solver = new SudokuSolver(grid, size);
  expect(solver.solve()).toBe(true);
  return grid;
}

function boxIndex(size: GridSize, row: number, col: number): number {
  const config = getGridConfig(size);
  return (
    Math.floor(row / config.boxHeight) * config.boxesPerRow +
    Math.floor(col / config.boxWidth)
  );
}

// Builds a grid that is classic-valid (row/column/box) but has a single
// knight conflict: two knight-move neighbours hold the same non-zero value.
function knightConflictOnlyGrid(size: GridSize): number[][] {
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      for (const [nextRow, nextCol] of knightNeighbors(row, col, size)) {
        if (nextRow === row || nextCol === col) continue;
        if (boxIndex(size, row, col) === boxIndex(size, nextRow, nextCol)) continue;
        const grid = emptyGrid(size);
        grid[row][col] = 7;
        grid[nextRow][nextCol] = 7;
        return grid;
      }
    }
  }
  throw new Error('no classic-valid knight conflict pair');
}

describe('solver core (classic)', () => {
  it('solve() fills a complete valid grid for every supported size', () => {
    for (const size of [4, 6, 9, 12] as GridSize[]) {
      const grid = emptyGrid(size);
      const solver = new SudokuSolver(grid, size);
      expect(solver.solve()).toBe(true);
      for (const row of grid) {
        expect(row.filter((v) => v !== 0)).toHaveLength(size);
      }
      expect(coreIsGridValid(grid, size)).toBe(true);
    }
  });

  it('countSolutions() reports exactly one solution for a complete grid', () => {
    for (const size of [4, 6, 9, 12] as GridSize[]) {
      const grid = completeClassicGrid(size);
      const solver = new SudokuSolver(grid, size);
      expect(solver.countSolutions()).toBe(1);
    }
  });

  it('countSolutions(2) finds multiple solutions for an empty grid', () => {
    for (const size of [4, 6, 9, 12] as GridSize[]) {
      const grid = emptyGrid(size);
      const solver = new SudokuSolver(grid, size);
      expect(solver.countSolutions(2)).toBe(2);
    }
  });

  it('countSolutions() returns 0 for an unsolvable grid', () => {
    const grid = [
      [1, 2, 3, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 4],
      [0, 0, 0, 0],
    ];
    const solver = new SudokuSolver(grid, 4);
    expect(solver.countSolutions()).toBe(0);
  });
});

describe('input validation', () => {
  it('isGridValid() rejects malformed grids', () => {
    expect(coreIsGridValid([], 4)).toBe(false);
    expect(coreIsGridValid([[0, 0]], 4)).toBe(false);
    expect(coreIsGridValid([[0, 0, 0], [0, 0, 0]], 4)).toBe(false);
    expect(coreIsGridValid([[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], 4)).toBe(false);
    expect(coreIsGridValid([[0, 0, 0, 5]], 4)).toBe(false);
    expect(coreIsGridValid([[0, 0, 0, -1]], 4)).toBe(false);
    expect(coreIsGridValid([[0, 0, 0, 1.5]], 4)).toBe(false);
    expect(
      coreIsGridValid(
        Array.from({ length: 4 }, () => [0, 0, 0, 0] as number[]),
        4
      )
    ).toBe(true);
  });

  it('isGridValid() rejects duplicate clues', () => {
    const grid = [
      [1, 1, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    expect(coreIsGridValid(grid, 4)).toBe(false);
  });

  it('ConstraintSolver throws InvalidGridError for malformed grids', () => {
    expect(() => new ConstraintSolver([[0, 0]], 4)).toThrow(InvalidGridError);
    expect(() => new ConstraintSolver([[0, 0, 0, 0]], 4)).toThrow(InvalidGridError);
  });

  it('isValid() rejects out-of-range coordinates and values', () => {
    const grid = emptyGrid(4);
    const solver = new SudokuSolver(grid, 4);
    expect(solver.isValid(-1, 0, 1)).toBe(false);
    expect(solver.isValid(0, 4, 1)).toBe(false);
    expect(solver.isValid(0, 0, 0)).toBe(false);
    expect(solver.isValid(0, 0, 5)).toBe(false);
    expect(solver.isValid(0, 0, 1.5)).toBe(false);
  });
});

describe('Anti-Knight variant', () => {
  it('isGridValid() accepts a classic-valid grid that has a knight conflict', () => {
    const grid = knightConflictOnlyGrid(9);
    expect(coreIsGridValid(grid, 9)).toBe(true);
  });

  it('isGridValid() rejects the same grid under anti_knight', () => {
    for (const size of [9, 12] as GridSize[]) {
      const grid = knightConflictOnlyGrid(size);
      expect(coreIsGridValid(grid, size, { variant: 'anti_knight' })).toBe(false);
    }
  });

  it('ConstraintSolver rejects a knight conflict grid for 9 and 12', () => {
    for (const size of [9, 12] as GridSize[]) {
      const grid = knightConflictOnlyGrid(size);
      expect(() => new ConstraintSolver(grid, size, { variant: 'anti_knight' })).toThrow(
        InvalidGridError
      );
    }
  });

  it('anti_knight is rejected for sizes 4 and 6', () => {
    const grid = emptyGrid(4);
    expect(() => new ConstraintSolver(grid, 4, { variant: 'anti_knight' })).toThrow(
      UnsupportedVariantError
    );
    expect(() => new SudokuSolver(grid, 6, { variant: 'anti_knight' })).toThrow(
      UnsupportedVariantError
    );
  });

  it('solves a complete anti_knight grid for sizes 9 and 12', () => {
    for (const size of [9, 12] as GridSize[]) {
      const grid = emptyGrid(size);
      const solver = new ConstraintSolver(grid, size, { variant: 'anti_knight' });
      expect(solver.solve()).toBe(true);
      expect(coreIsGridValid(grid, size, { variant: 'anti_knight' })).toBe(true);
      const counter = new ConstraintSolver(grid, size, { variant: 'anti_knight' });
      expect(counter.countSolutions(2)).toBe(1);
    }
  });

  it('countSolutions(2) finds multiple anti_knight solutions for an empty grid', () => {
    for (const size of [9, 12] as GridSize[]) {
      const grid = emptyGrid(size);
      const solver = new ConstraintSolver(grid, size, { variant: 'anti_knight' });
      expect(solver.countSolutions(2)).toBe(2);
    }
  });
});
