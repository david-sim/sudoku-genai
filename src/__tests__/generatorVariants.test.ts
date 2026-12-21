import { describe, it, expect } from 'vitest';
import { generateSudoku } from '../sudokuGenerator';
import { isGridValid } from '../sudoku/solverCore';
import { ConstraintSolver } from '../sudoku/solverCore';
import { UnsupportedVariantError, UnsupportedSizeError } from '../sudoku/errors';
import { knightNeighbors } from '../sudoku/rules';
import { Cell, GridSize } from '../types';

function toNumberGrid(cells: Cell[][]): number[][] {
  return cells.map((row) => row.map((cell) => cell.value));
}

function countClues(cells: Cell[][]): number {
  return cells.reduce(
    (total, row) => total + row.filter((cell) => cell.value !== 0).length,
    0
  );
}

function countKnightConflicts(grid: number[][], size: GridSize): number {
  let count = 0;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (grid[row][col] === 0) continue;
      for (const [nextRow, nextCol] of knightNeighbors(row, col, size)) {
        if (grid[nextRow][nextCol] === grid[row][col]) count++;
      }
    }
  }
  return count;
}

function assertUniqueSolution(
  grid: number[][],
  size: GridSize,
  options?: { variant?: 'classic' | 'anti_knight' }
): void {
  const solver = new ConstraintSolver(grid, size, options);
  expect(solver.countSolutions(2)).toBe(1);
}

describe('12x12 classic generation', () => {
  it('easy produces a unique puzzle with 58 removed clues +/- 2', () => {
    const cells = generateSudoku(12, 'easy');
    const grid = toNumberGrid(cells);
    const clues = countClues(cells);
    expect(clues).toBeGreaterThanOrEqual(84);
    expect(clues).toBeLessThanOrEqual(88);
    expect(isGridValid(grid, 12)).toBe(true);
    expect(clues).toBeLessThan(144);
    assertUniqueSolution(grid, 12);
  });

  it('hard produces a unique puzzle with 79 removed clues +/- 2', () => {
    const cells = generateSudoku(12, 'hard');
    const grid = toNumberGrid(cells);
    const clues = countClues(cells);
    expect(clues).toBeGreaterThanOrEqual(63);
    expect(clues).toBeLessThanOrEqual(67);
    expect(isGridValid(grid, 12)).toBe(true);
    expect(clues).toBeLessThan(144);
    assertUniqueSolution(grid, 12);
  });
});

describe('Anti-Knight generation (9x9 and 12x12)', () => {
  it('9x9 anti-knight easy produces a valid unique rule-consistent puzzle', () => {
    const cells = generateSudoku(9, 'easy', { variant: 'anti_knight' });
    const grid = toNumberGrid(cells);
    expect(countClues(cells)).toBe(46);
    expect(isGridValid(grid, 9, { variant: 'anti_knight' })).toBe(true);
    expect(countKnightConflicts(grid, 9)).toBe(0);
    assertUniqueSolution(grid, 9, { variant: 'anti_knight' });
  });

  it('9x9 anti-knight hard produces a valid unique rule-consistent puzzle', () => {
    const cells = generateSudoku(9, 'hard', { variant: 'anti_knight' });
    const grid = toNumberGrid(cells);
    expect(countClues(cells)).toBe(31);
    expect(isGridValid(grid, 9, { variant: 'anti_knight' })).toBe(true);
    expect(countKnightConflicts(grid, 9)).toBe(0);
    assertUniqueSolution(grid, 9, { variant: 'anti_knight' });
  });

  it('12x12 anti-knight easy produces a valid unique rule-consistent puzzle', () => {
    const cells = generateSudoku(12, 'easy', { variant: 'anti_knight' });
    const grid = toNumberGrid(cells);
    // 58 removed (86 clues) with the approved +/- 2 tolerance band.
    expect(countClues(cells)).toBeGreaterThanOrEqual(84);
    expect(countClues(cells)).toBeLessThanOrEqual(88);
    expect(isGridValid(grid, 12, { variant: 'anti_knight' })).toBe(true);
    expect(countKnightConflicts(grid, 12)).toBe(0);
    assertUniqueSolution(grid, 12, { variant: 'anti_knight' });
  });

  it('12x12 anti-knight hard produces a valid unique rule-consistent puzzle', () => {
    const cells = generateSudoku(12, 'hard', { variant: 'anti_knight' });
    const grid = toNumberGrid(cells);
    // 79 removed (65 clues) with the approved +/- 2 tolerance band.
    expect(countClues(cells)).toBeGreaterThanOrEqual(63);
    expect(countClues(cells)).toBeLessThanOrEqual(67);
    expect(isGridValid(grid, 12, { variant: 'anti_knight' })).toBe(true);
    expect(countKnightConflicts(grid, 12)).toBe(0);
    assertUniqueSolution(grid, 12, { variant: 'anti_knight' });
  });
});

describe('unsupported combinations', () => {
  it('rejects Anti-Knight for sizes 4 and 6', () => {
    expect(() => generateSudoku(4, undefined, { variant: 'anti_knight' })).toThrow(
      UnsupportedVariantError
    );
    expect(() => generateSudoku(6, 'easy', { variant: 'anti_knight' })).toThrow(
      UnsupportedVariantError
    );
  });

  it('rejects unsupported sizes', () => {
    expect(() => generateSudoku(16 as never)).toThrow(UnsupportedSizeError);
    expect(() => generateSudoku(5 as never)).toThrow(UnsupportedSizeError);
  });
});

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('injected rng', () => {
  it('is deterministic for a fixed seed', () => {
    const first = generateSudoku(9, 'easy', { rng: createSeededRng(1234) });
    const second = generateSudoku(9, 'easy', { rng: createSeededRng(1234) });
    expect(first).toEqual(second);
  });

  it('is deterministic for anti-knight 12x12 with a fixed seed', () => {
    const first = generateSudoku(12, 'easy', {
      variant: 'anti_knight',
      rng: createSeededRng(7),
    });
    const second = generateSudoku(12, 'easy', {
      variant: 'anti_knight',
      rng: createSeededRng(7),
    });
    expect(first).toEqual(second);
  });
});
