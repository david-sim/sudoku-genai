import { describe, it, expect } from 'vitest'
import { generateSudoku } from '../sudokuGenerator'
import { SudokuSolver } from '../sudokuSolver'
import { Cell, Difficulty, GridSize } from '../types'

function toNumberGrid(cells: Cell[][]): number[][] {
  return cells.map((row) => row.map((cell) => cell.value))
}

function countEmptyCells(cells: Cell[][]): number {
  return cells.reduce(
    (total, row) => total + row.filter((cell) => cell.value === 0).length,
    0
  )
}

// The expected number of removed clues mirrors getCellsToRemove() in
// src/sudokuGenerator.ts (4 -> 4, 6 -> 12, 9 easy -> 35, 9 hard -> 50;
// the 4/6 fallback for explicit difficulties is floor(size^2 * 0.4)
// for easy and floor(size^2 * 0.6) for hard).
const cases: { size: GridSize; difficulty?: Difficulty; expectedEmpty: number }[] = [
  { size: 4, expectedEmpty: 4 },
  { size: 4, difficulty: 'easy', expectedEmpty: 6 },
  { size: 4, difficulty: 'hard', expectedEmpty: 9 },
  { size: 6, expectedEmpty: 12 },
  { size: 6, difficulty: 'easy', expectedEmpty: 14 },
  { size: 6, difficulty: 'hard', expectedEmpty: 21 },
  { size: 9, expectedEmpty: 35 },
  { size: 9, difficulty: 'easy', expectedEmpty: 35 },
  { size: 9, difficulty: 'hard', expectedEmpty: 50 },
]

describe('sudokuGenerator', () => {
  it('generates a correctly shaped grid for every supported size and difficulty', () => {
    for (const { size, difficulty } of cases) {
      const cells = generateSudoku(size, difficulty)

      expect(cells).toHaveLength(size)
      for (let row = 0; row < size; row++) {
        expect(cells[row]).toHaveLength(size)
        for (let col = 0; col < size; col++) {
          const cell = cells[row][col]
          expect(cell.row).toBe(row)
          expect(cell.col).toBe(col)
          expect(cell.isFixed).toBe(cell.value !== 0)
          if (cell.value === 0) {
            expect(cell.isFixed).toBe(false)
          } else {
            expect(cell.value).toBeGreaterThanOrEqual(1)
            expect(cell.value).toBeLessThanOrEqual(size)
          }
        }
      }
    }
  })

  it('removes exactly the expected number of clues', () => {
    for (const { size, difficulty, expectedEmpty } of cases) {
      const cells = generateSudoku(size, difficulty)
      expect(countEmptyCells(cells)).toBe(expectedEmpty)
    }
  })

  it('each puzzle has at least one empty cell', () => {
    for (const { size, difficulty } of cases) {
      const cells = generateSudoku(size, difficulty)
      expect(countEmptyCells(cells)).toBeGreaterThan(0)
    }
  })

  it('fixed clues are consistent with Sudoku rules', () => {
    for (const { size, difficulty } of cases) {
      const cells = generateSudoku(size, difficulty)
      for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
          const value = cells[row][col].value
          if (value === 0) continue

          // Blank the cell so isValid only sees this clue in isolation.
          const grid = toNumberGrid(cells)
          grid[row][col] = 0
          const solver = new SudokuSolver(grid, size)
          expect(solver.isValid(row, col, value)).toBe(true)
        }
      }
    }
  })

  it('produces puzzles with a unique solution', () => {
    for (const { size, difficulty } of cases) {
      const cells = generateSudoku(size, difficulty)
      const solver = new SudokuSolver(toNumberGrid(cells), size)

      // A puzzle with a unique solution must be solvable.
      expect(solver.countSolutions(1)).toBe(1)
      // ... and it must not admit a second solution.
      expect(solver.countSolutions(2)).toBe(1)
    }
  })
})
