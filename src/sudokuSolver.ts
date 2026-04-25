import { GridSize, Difficulty } from './types';

export class SudokuSolver {
  private grid: number[][];
  private size: number;
  private boxSize: number;

  constructor(grid: number[][], size: GridSize) {
    this.grid = grid;
    this.size = size;
    this.boxSize = this.getBoxSize(size);
  }

  private getBoxSize(size: GridSize): number {
    // For standard Sudoku, box sizes are:
    // 4x4 -> 2x2, 6x6 -> 2x3, 9x9 -> 3x3, 12x12 -> 3x4, 16x16 -> 4x4
    const boxSizes: Record<GridSize, number> = {
      4: 2,
      6: 2,
      9: 3,
      12: 3,
      16: 4,
    };
    return boxSizes[size];
  }

  private getBoxHeight(size: GridSize): number {
    const heights: Record<GridSize, number> = {
      4: 2,
      6: 2,
      9: 3,
      12: 3,
      16: 4,
    };
    return heights[size];
  }

  private getBoxWidth(size: GridSize): number {
    const widths: Record<GridSize, number> = {
      4: 2,
      6: 3,
      9: 3,
      12: 4,
      16: 4,
    };
    return widths[size];
  }

  isValid(row: number, col: number, num: number): boolean {
    // Check row
    for (let x = 0; x < this.size; x++) {
      if (this.grid[row][x] === num) return false;
    }

    // Check column
    for (let x = 0; x < this.size; x++) {
      if (this.grid[x][col] === num) return false;
    }

    // Check box
    const boxHeight = this.getBoxHeight(this.size as GridSize);
    const boxWidth = this.getBoxWidth(this.size as GridSize);
    const boxRow = Math.floor(row / boxHeight) * boxHeight;
    const boxCol = Math.floor(col / boxWidth) * boxWidth;

    for (let i = 0; i < boxHeight; i++) {
      for (let j = 0; j < boxWidth; j++) {
        if (this.grid[boxRow + i][boxCol + j] === num) return false;
      }
    }

    return true;
  }

  solve(): boolean {
    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        if (this.grid[row][col] === 0) {
          for (let num = 1; num <= this.size; num++) {
            if (this.isValid(row, col, num)) {
              this.grid[row][col] = num;

              if (this.solve()) {
                return true;
              }

              this.grid[row][col] = 0;
            }
          }
          return false;
        }
      }
    }
    return true;
  }

  countSolutions(limit: number = 2): number {
    let count = 0;

    const countHelper = (): boolean => {
      if (count >= limit) return true;

      for (let row = 0; row < this.size; row++) {
        for (let col = 0; col < this.size; col++) {
          if (this.grid[row][col] === 0) {
            for (let num = 1; num <= this.size; num++) {
              if (this.isValid(row, col, num)) {
                this.grid[row][col] = num;

                if (countHelper()) return true;

                this.grid[row][col] = 0;
              }
            }
            return false;
          }
        }
      }
      count++;
      return count >= limit;
    };

    countHelper();
    return count;
  }

  getGrid(): number[][] {
    return this.grid;
  }
}

export function isGridValid(grid: number[][], size: GridSize): boolean {
  const solver = new SudokuSolver(
    grid.map(row => [...row]),
    size
  );

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (grid[row][col] !== 0) {
        const value = grid[row][col];
        solver.getGrid()[row][col] = 0;
        if (!solver.isValid(row, col, value)) {
          return false;
        }
        solver.getGrid()[row][col] = value;
      }
    }
  }

  return true;
}
