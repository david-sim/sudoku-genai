import { Cell, Difficulty, GridSize, Variant } from './types';
import { getGridConfig, isSupportedSize, resolveVariantOptions } from './sudoku/config';
import { ConstraintSolver, SolverOptions } from './sudoku/solverCore';
import { GenerationFailedError, UnsupportedSizeError } from './sudoku/errors';

// Progress phases reported by the synchronous generator (T-012). They are
// emitted around the existing generation steps and never change the result or
// the synchronous API used by tests/legacy callers.
export type GenerationProgressPhase = 'start' | 'filling' | 'removing' | 'validating';

export interface GenerationProgress {
  phase: GenerationProgressPhase;
  /** Optional bounded completion percentage (0-100). */
  percent?: number;
}

export interface GeneratorOptions {
  rng?: () => number;
  variant?: Variant;
  variantVersion?: number;
  /**
   * Optional bounded progress callback. It is invoked synchronously at phase
   * boundaries; a throwing callback is ignored so progress reporting can never
   * break generation. It is additive and optional, preserving the existing
   * synchronous API.
   */
  onProgress?: (progress: GenerationProgress) => void;
}

export class SudokuGenerator {
  private size: GridSize;
  private difficulty?: Difficulty;
  private rng: () => number;
  private solverOptions: SolverOptions;
  private onProgress?: (progress: GenerationProgress) => void;
  private deadline: number | null = null;

  constructor(size: GridSize, difficulty?: Difficulty, options?: GeneratorOptions) {
    if (!isSupportedSize(size)) {
      throw new UnsupportedSizeError(`Unsupported grid size: ${String(size)}`);
    }
    const resolved = resolveVariantOptions(size, {
      variant: options?.variant,
      variantVersion: options?.variantVersion,
    });
    this.size = size;
    this.difficulty = difficulty;
    this.rng = options?.rng ?? Math.random;
    this.onProgress = options?.onProgress;
    this.solverOptions = { variant: resolved.variant, variantVersion: resolved.variantVersion };
  }

  private reportProgress(phase: GenerationProgressPhase, percent?: number): void {
    if (!this.onProgress) return;
    const bounded =
      percent === undefined ? undefined : Math.max(0, Math.min(100, percent));
    try {
      this.onProgress(
        bounded === undefined ? { phase } : { phase, percent: bounded }
      );
    } catch {
      // Progress reporting is observational; it must never break generation.
    }
  }

  private createEmptyGrid(): number[][] {
    return Array.from({ length: this.size }, () =>
      Array<number>(this.size).fill(0)
    );
  }

  private shuffle<T>(array: T[]): T[] {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  private isPastDeadline(): boolean {
    return this.deadline !== null && Date.now() > this.deadline;
  }

  private fillGrid(grid: number[][]): boolean {
    if (this.isPastDeadline()) {
      throw new GenerationFailedError('Generation budget exceeded');
    }
    // The solver is built from the current grid; within this frame only the
    // first empty cell (row-major) is modified, so the masks stay valid.
    const solver = new ConstraintSolver(grid, this.size, this.solverOptions);

    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        if (grid[row][col] !== 0) continue;

        const candidates: number[] = [];
        for (let num = 1; num <= this.size; num++) {
          if (solver.isValid(row, col, num)) candidates.push(num);
        }
        const ordered = this.shuffle(candidates);

        for (const num of ordered) {
          grid[row][col] = num;
          if (this.fillGrid(grid)) return true;
          grid[row][col] = 0;
        }
        return false;
      }
    }
    return true;
  }

  private removeNumbers(grid: number[][], cellsToRemove: number): number[][] {
    const puzzle = grid.map((row) => [...row]);
    let removed = 0;
    const positions: Array<[number, number]> = [];
    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        positions.push([row, col]);
      }
    }
    const ordered = this.shuffle(positions);

    for (const [row, col] of ordered) {
      if (removed >= cellsToRemove) break;
      if (this.isPastDeadline()) break;

      const backup = puzzle[row][col];
      puzzle[row][col] = 0;

      // Uniqueness is tested on a copy so the working puzzle is untouched.
      const testGrid = puzzle.map((r) => [...r]);
      const solver = new ConstraintSolver(testGrid, this.size, this.solverOptions);
      if (solver.countSolutions(2) === 1) {
        removed++;
      } else {
        puzzle[row][col] = backup;
      }
    }

    return puzzle;
  }

  private getRemovalTarget(): number {
    if (this.difficulty === 'easy') return getGridConfig(this.size).removal.easy;
    if (this.difficulty === 'hard') return getGridConfig(this.size).removal.hard;
    return getGridConfig(this.size).removal.default;
  }

  private validatePuzzle(puzzleGrid: number[][]): void {
    // Rejects malformed grids, duplicate clues and rule violations (row,
    // column, box and knight neighbours for the active variant), and
    // requires exactly one solution under the active rules.
    const solver = new ConstraintSolver(puzzleGrid, this.size, this.solverOptions);
    if (solver.countSolutions(2) !== 1) {
      throw new GenerationFailedError(
        'Generated puzzle does not have a unique solution'
      );
    }
  }

  private validateClueCount(puzzleGrid: number[][]): void {
    // Only 12x12 has an approved tolerance band (section 16.10.8). For
    // 4/6/9 the removal behaviour stays best-effort (unique and valid), as
    // required by section 16.10.7.
    if (this.size !== 12) return;

    const config = getGridConfig(this.size);
    let removed = 0;
    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        if (puzzleGrid[row][col] === 0) removed++;
      }
    }
    // 12x12 accepts the approved tolerance band when the exact target cannot
    // be reached within the generation budget.
    const band = config.tolerance[this.difficulty ?? 'easy'];
    if (removed < band.min || removed > band.max) {
      throw new GenerationFailedError(
        `Generated puzzle has ${removed} removed clues, outside the allowed band ${band.min}-${band.max}`
      );
    }
  }

  generate(): Cell[][] {
    const config = getGridConfig(this.size);
    this.deadline = Date.now() + config.generationBudgetMs;
    this.reportProgress('start', 0);

    // 1. Fill a complete grid under the active rules.
    this.reportProgress('filling', 10);
    const completeGrid = this.createEmptyGrid();
    if (!this.fillGrid(completeGrid)) {
      throw new GenerationFailedError('Failed to fill a complete grid');
    }

    // 2. Remove clues while preserving a unique solution.
    this.reportProgress('removing', 40);
    const cellsToRemove = this.getRemovalTarget();
    const puzzleGrid = this.removeNumbers(completeGrid, cellsToRemove);

    // 3. Validate the result: rule-consistent, unique solution, target band.
    this.reportProgress('validating', 90);
    this.validatePuzzle(puzzleGrid);
    this.validateClueCount(puzzleGrid);
    this.reportProgress('validating', 100);

    // Convert to Cell format.
    const cells: Cell[][] = [];
    for (let row = 0; row < this.size; row++) {
      cells[row] = [];
      for (let col = 0; col < this.size; col++) {
        cells[row][col] = {
          value: puzzleGrid[row][col],
          isFixed: puzzleGrid[row][col] !== 0,
          row,
          col,
        };
      }
    }

    return cells;
  }
}

export function generateSudoku(
  size: GridSize,
  difficulty?: Difficulty,
  options?: GeneratorOptions
): Cell[][] {
  const generator = new SudokuGenerator(size, difficulty, options);
  return generator.generate();
}
