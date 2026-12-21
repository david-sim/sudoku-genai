import { describe, it, expect } from 'vitest';
import fixture from '../../shared/variants/anti_knight-v1.json';
import { isGridValid } from '../sudoku/solverCore';
import { ConstraintSolver } from '../sudoku/solverCore';
import { findKnightConflict, KNIGHT_DELTAS } from '../sudoku/rules';
import { GridSize } from '../types';

interface FixtureCase {
  id: string;
  size: number;
  variant: string;
  grid: number[][];
  expect: {
    valid: boolean;
    reason?: string;
    complete?: boolean;
    solutionCount?: number;
    minSolutionCount?: number;
  };
  solution?: number[][];
}

function asCases(): FixtureCase[] {
  return (fixture.cases ?? []) as FixtureCase[];
}

function copyGrid(grid: number[][]): number[][] {
  return grid.map((row) => [...row]);
}

describe('anti_knight-v1 shared fixture', () => {
  it('exposes the knight rule metadata', () => {
    expect(fixture.variant).toBe('anti_knight');
    expect(fixture.variantVersion).toBe(1);
    expect(fixture.enabledSizes).toEqual([9, 12]);
    expect(fixture.sizes).toEqual([9, 12]);
    expect(fixture.rule.knightOffsets).toEqual([...KNIGHT_DELTAS]);
  });

  it('exposes the knight peer lists per supported size', () => {
    expect(fixture.peers['9']).toHaveLength(448);
    expect(fixture.peers['12']).toHaveLength(880);
  });

  it('has at least one case per supported size', () => {
    for (const size of [9, 12] as GridSize[]) {
      expect(asCases().some((c) => c.size === size)).toBe(true);
    }
  });

  it('evaluates every case against the TypeScript engine', () => {
    for (const testCase of asCases()) {
      const size = testCase.size as GridSize;
      const { grid } = testCase;
      const caseExpect = testCase.expect;

      if (caseExpect.valid === false) {
        // The grid must be rejected under the anti_knight rule set.
        expect(isGridValid(grid, size, { variant: 'anti_knight' })).toBe(false);

        if (caseExpect.reason === 'anti_knight_conflict') {
          // The same grid must be classic-valid (rule is variant-specific).
          expect(isGridValid(grid, size)).toBe(true);
          expect(findKnightConflict(grid, size)).not.toBeNull();
        } else if (caseExpect.reason === 'row_conflict') {
          expect(isGridValid(grid, size)).toBe(false);
        }
        continue;
      }

      // Valid grids must be accepted under the variant rules.
      expect(isGridValid(grid, size, { variant: 'anti_knight' })).toBe(true);

      if (caseExpect.complete === true) {
        expect(grid).toHaveLength(size);
        for (const row of grid) expect(row).toHaveLength(size);
        for (const row of grid) {
          for (const value of row) expect(value).not.toBe(0);
        }
      }

      if (typeof caseExpect.solutionCount === 'number') {
        const solver = new ConstraintSolver(copyGrid(grid), size, {
          variant: 'anti_knight',
        });
        expect(solver.countSolutions(2)).toBe(caseExpect.solutionCount);
      }

      if (typeof caseExpect.minSolutionCount === 'number') {
        const solver = new ConstraintSolver(copyGrid(grid), size, {
          variant: 'anti_knight',
        });
        expect(solver.countSolutions(2)).toBeGreaterThanOrEqual(
          caseExpect.minSolutionCount
        );
      }

      if (testCase.solution) {
        // The provided solution must be a complete valid grid under the
        // active variant rules.
        expect(isGridValid(testCase.solution, size, { variant: 'anti_knight' })).toBe(
          true
        );
        // The solution must agree with the puzzle clues.
        for (let row = 0; row < size; row++) {
          for (let col = 0; col < size; col++) {
            if (grid[row][col] !== 0) {
              expect(testCase.solution[row][col]).toBe(grid[row][col]);
            }
          }
        }
      }
    }
  });
});
