import { GridSize } from './types';
import { ConstraintSolver, SolverOptions } from './sudoku/solverCore';

export { isGridValid } from './sudoku/solverCore';

export interface SudokuSolverOptions extends SolverOptions {}

// Compatibility wrapper (existing public API) around the variant-aware
// constraint engine in src/sudoku/solverCore.ts.
export class SudokuSolver {
  private solver: ConstraintSolver;

  constructor(grid: number[][], size: GridSize, options?: SolverOptions) {
    this.solver = new ConstraintSolver(grid, size, options);
  }

  isValid(row: number, col: number, num: number): boolean {
    return this.solver.isValid(row, col, num);
  }

  solve(): boolean {
    return this.solver.solve();
  }

  countSolutions(limit: number = 2): number {
    return this.solver.countSolutions(limit);
  }

  getGrid(): number[][] {
    return this.solver.getGrid();
  }
}
