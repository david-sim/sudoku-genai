import { GridSize, Difficulty, Cell } from './types';
import { SudokuSolver } from './sudokuSolver';

export class SudokuGenerator {
  private size: GridSize;
  private difficulty?: Difficulty;

  constructor(size: GridSize, difficulty?: Difficulty) {
    this.size = size;
    this.difficulty = difficulty;
  }

  private createEmptyGrid(): number[][] {
    return Array(this.size)
      .fill(0)
      .map(() => Array(this.size).fill(0));
  }

  private fillGrid(grid: number[][]): boolean {
    const solver = new SudokuSolver(grid, this.size);

    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        if (grid[row][col] === 0) {
          const numbers = this.shuffleArray(
            Array.from({ length: this.size }, (_, i) => i + 1)
          );

          for (const num of numbers) {
            if (solver.isValid(row, col, num)) {
              grid[row][col] = num;

              if (this.fillGrid(grid)) {
                return true;
              }

              grid[row][col] = 0;
            }
          }
          return false;
        }
      }
    }
    return true;
  }

  private shuffleArray<T>(array: T[]): T[] {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  private removeNumbers(grid: number[][], cellsToRemove: number): number[][] {
    const puzzle = grid.map(row => [...row]);
    let removed = 0;
    const positions = [];

    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        positions.push({ row, col });
      }
    }

    const shuffledPositions = this.shuffleArray(positions);

    for (const { row, col } of shuffledPositions) {
      if (removed >= cellsToRemove) break;

      const backup = puzzle[row][col];
      puzzle[row][col] = 0;

      // Create a copy for testing
      const testGrid = puzzle.map(r => [...r]);
      const solver = new SudokuSolver(testGrid, this.size);

      // Check if puzzle still has unique solution
      if (solver.countSolutions(2) === 1) {
        removed++;
      } else {
        puzzle[row][col] = backup;
      }
    }

    return puzzle;
  }

  private getCellsToRemove(): number {
    const totalCells = this.size * this.size;

    // Different removal strategies based on size and difficulty
    const removalRates: Record<GridSize, { easy?: number; hard?: number; default: number }> = {
      4: { default: 4 }, // Remove 4 out of 16 (25%)
      6: { default: 12 }, // Remove 12 out of 36 (33%)
      9: { easy: 35, hard: 50 }, // Easy: 35/81 (43%), Hard: 50/81 (62%)
      12: { easy: 60, hard: 90 }, // Easy: 60/144 (42%), Hard: 90/144 (62%)
      16: { easy: 110, hard: 160 }, // Easy: 110/256 (43%), Hard: 160/256 (62%)
    };

    const rates = removalRates[this.size];
    
    if (!this.difficulty) {
      return rates.default || Math.floor(totalCells * 0.4);
    }

    return this.difficulty === 'easy' 
      ? (rates.easy || Math.floor(totalCells * 0.4))
      : (rates.hard || Math.floor(totalCells * 0.6));
  }

  generate(): Cell[][] {
    // Create and fill a complete valid grid
    const completeGrid = this.createEmptyGrid();
    this.fillGrid(completeGrid);

    // Remove numbers to create puzzle
    const cellsToRemove = this.getCellsToRemove();
    const puzzleGrid = this.removeNumbers(completeGrid, cellsToRemove);

    // Convert to Cell format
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

export function generateSudoku(size: GridSize, difficulty?: Difficulty): Cell[][] {
  const generator = new SudokuGenerator(size, difficulty);
  return generator.generate();
}
