import { GridSize } from '../types';
import { getGridConfig, isSupportedSize, resolveVariantOptions } from './config';
import { InvalidGridError, SudokuError, UnsupportedSizeError } from './errors';
import { findKnightConflict, knightNeighbors } from './rules';

export interface SolverOptions {
  variant?: 'classic' | 'anti_knight';
  variantVersion?: number;
}

export interface SolverContext {
  size: GridSize;
  config: ReturnType<typeof getGridConfig>;
  variant: 'classic' | 'anti_knight';
  variantVersion: number;
  useKnight: boolean;
}

// Resolves the size/variant combination for the solver (REQ-091: Anti-Knight
// is only valid for 9x9 and 12x12; only variant version 1 exists).
export function resolveSolverContext(
  size: GridSize,
  options?: SolverOptions
): SolverContext {
  if (!isSupportedSize(size)) {
    throw new UnsupportedSizeError(`Unsupported grid size: ${String(size)}`);
  }
  const resolved = resolveVariantOptions(size, options);
  return {
    size,
    config: getGridConfig(size),
    variant: resolved.variant,
    variantVersion: resolved.variantVersion,
    useKnight: resolved.useKnight,
  };
}

// Validates the shape and value ranges of a numeric grid (values are 0..size).
export function validateNumberGrid(grid: number[][], size: GridSize): void {
  if (!Array.isArray(grid) || grid.length !== size) {
    throw new InvalidGridError(`Grid must have exactly ${size} rows`);
  }
  for (let row = 0; row < size; row++) {
    const line = grid[row];
    if (!Array.isArray(line) || line.length !== size) {
      throw new InvalidGridError(`Grid row ${row} must have exactly ${size} cells`);
    }
    for (let col = 0; col < size; col++) {
      const value = line[col];
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > size
      ) {
        throw new InvalidGridError(
          `Invalid value at (${row}, ${col}): ${String(value)}`
        );
      }
    }
  }
}

// Bitmask/MRV constraint engine (spec section 16.10.7: classic uses
// row/column/box peers, anti_knight additionally forbids equal symbols on
// knight-move neighbours).
export class ConstraintSolver {
  private grid: number[][];
  private size: number;
  private config: SolverContext['config'];
  private useKnight: boolean;
  private rowMask: number[];
  private colMask: number[];
  private boxMask: number[];
  private boxCount: number;

  constructor(grid: number[][], size: GridSize, options?: SolverOptions) {
    const context = resolveSolverContext(size, options);
    validateNumberGrid(grid, size);

    if (context.useKnight) {
      const conflict = findKnightConflict(grid, size);
      if (conflict !== null) {
        throw new InvalidGridError(
          `Knight conflict between ${conflict[0][0]},${conflict[0][1]} and ${conflict[1][0]},${conflict[1][1]}`
        );
      }
    }

    this.grid = grid;
    this.size = size;
    this.config = context.config;
    this.useKnight = context.useKnight;
    this.boxCount =
      context.config.boxesPerRow * Math.ceil(size / context.config.boxHeight);
    this.rowMask = new Array<number>(this.size).fill(0);
    this.colMask = new Array<number>(this.size).fill(0);
    this.boxMask = new Array<number>(this.boxCount).fill(0);
    this.loadMasks();
  }

  private boxIndex(row: number, col: number): number {
    return (
      Math.floor(row / this.config.boxHeight) * this.config.boxesPerRow +
      Math.floor(col / this.config.boxWidth)
    );
  }

  private loadMasks(): void {
    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        const value = this.grid[row][col];
        if (value === 0) continue;
        const bit = 1 << (value - 1);
        if (
          (this.rowMask[row] & bit) !== 0 ||
          (this.colMask[col] & bit) !== 0 ||
          (this.boxMask[this.boxIndex(row, col)] & bit) !== 0
        ) {
          throw new InvalidGridError(
            `Duplicate clue ${value} in row ${row} or column ${col} or box at (${row}, ${col})`
          );
        }
        this.rowMask[row] |= bit;
        this.colMask[col] |= bit;
        this.boxMask[this.boxIndex(row, col)] |= bit;
      }
    }
  }

  private fits(row: number, col: number, num: number): boolean {
    const bit = 1 << (num - 1);
    if ((this.rowMask[row] & bit) !== 0) return false;
    if ((this.colMask[col] & bit) !== 0) return false;
    if ((this.boxMask[this.boxIndex(row, col)] & bit) !== 0) return false;
    if (this.useKnight) {
      for (const [nextRow, nextCol] of knightNeighbors(row, col, this.size)) {
        if (this.grid[nextRow][nextCol] === num) return false;
      }
    }
    return true;
  }

  isValid(row: number, col: number, num: number): boolean {
    if (row < 0 || row >= this.size || col < 0 || col >= this.size) return false;
    if (typeof num !== 'number' || !Number.isInteger(num) || num < 1 || num > this.size) {
      return false;
    }
    return this.fits(row, col, num);
  }

  getGrid(): number[][] {
    return this.grid;
  }

  // Removes the value at (row, col), if any.
  clearCell(row: number, col: number): void {
    const value = this.grid[row][col];
    if (value !== 0) {
      const bit = 1 << (value - 1);
      this.rowMask[row] &= ~bit;
      this.colMask[col] &= ~bit;
      this.boxMask[this.boxIndex(row, col)] &= ~bit;
      this.grid[row][col] = 0;
    }
  }

  private applyValue(row: number, col: number, num: number): void {
    this.grid[row][col] = num;
    const bit = 1 << (num - 1);
    this.rowMask[row] |= bit;
    this.colMask[col] |= bit;
    this.boxMask[this.boxIndex(row, col)] |= bit;
  }

  private search(state: { count: number }, limit: number): boolean {
    let targetRow = -1;
    let targetCol = -1;
    let targetCandidates: number[] | null = null;

    // Minimum-remaining-values selection: pick the empty cell with the
    // fewest candidates (deterministic row-major tie-break).
    outer: for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        if (this.grid[row][col] !== 0) continue;

        const candidates: number[] = [];
        for (let num = 1; num <= this.size; num++) {
          if (this.fits(row, col, num)) candidates.push(num);
        }
        if (candidates.length === 0) return false;
        if (targetCandidates === null || candidates.length < targetCandidates.length) {
          targetRow = row;
          targetCol = col;
          targetCandidates = candidates;
          if (candidates.length === 1) break outer;
        }
      }
    }

    if (targetCandidates === null) {
      // No empty cells: the current assignment is a solution.
      state.count++;
      return state.count >= limit;
    }

    for (const num of targetCandidates) {
      this.applyValue(targetRow, targetCol, num);
      if (this.search(state, limit)) return true;
      this.clearCell(targetRow, targetCol);
    }
    return false;
  }

  solve(): boolean {
    const state = { count: 0 };
    return this.search(state, 1);
  }

  countSolutions(limit: number = 2): number {
    if (limit < 1) return 0;
    const state = { count: 0 };
    this.search(state, limit);
    return state.count;
  }
}

// Validates a numeric grid against the requested size/variant. Returns false
// for malformed grids or grids that violate the active rules; throws for
// programming errors.
export function isGridValid(
  grid: number[][],
  size: GridSize,
  options?: SolverOptions
): boolean {
  try {
    validateNumberGrid(grid, size);
    new ConstraintSolver(grid, size, options);
  } catch (error) {
    if (error instanceof SudokuError) return false;
    throw error;
  }
  return true;
}
