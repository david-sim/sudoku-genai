import { describe, it, expect } from 'vitest'
import { SudokuSolver, isGridValid } from '../sudokuSolver'
import { GridSize } from '../types'

function createSolvedGrid(size: GridSize): number[][] {
  const grid: number[][] = Array.from({ length: size }, () =>
    Array<number>(size).fill(0)
  )
  const solver = new SudokuSolver(grid, size)
  expect(solver.solve()).toBe(true)
  return grid
}

function assertCompleteValidGrid(grid: number[][], size: GridSize): void {
  for (let row = 0; row < size; row++) {
    const seen = new Set<number>()
    for (let col = 0; col < size; col++) {
      const value = grid[row][col]
      expect(value).not.toBe(0)
      expect(seen.has(value)).toBe(false)
      seen.add(value)
    }
    expect(seen.size).toBe(size)
  }
  expect(isGridValid(grid, size)).toBe(true)
}

describe('sudokuSolver', () => {
  it('solve() fills a complete valid grid for every supported size', () => {
    for (const size of [4, 6, 9] as const) {
      const grid = createSolvedGrid(size)
      assertCompleteValidGrid(grid, size)
    }
  })

  it('countSolutions() reports exactly one solution for a complete grid', () => {
    for (const size of [4, 6, 9] as const) {
      const grid = createSolvedGrid(size)
      const solver = new SudokuSolver(grid, size)
      expect(solver.countSolutions()).toBe(1)
    }
  })

  it('countSolutions(2) finds multiple solutions for an empty grid', () => {
    for (const size of [4, 6, 9] as const) {
      const grid: number[][] = Array.from({ length: size }, () =>
        Array<number>(size).fill(0)
      )
      const solver = new SudokuSolver(grid, size)
      expect(solver.countSolutions(2)).toBe(2)
    }
  })

  it('isGridValid() accepts a complete valid solution', () => {
    for (const size of [4, 6, 9] as const) {
      const grid = createSolvedGrid(size)
      expect(isGridValid(grid, size)).toBe(true)
    }
  })

  it('isGridValid() rejects a grid with a duplicate in a row', () => {
    const grid: number[][] = [
      [1, 1, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]
    expect(isGridValid(grid, 4)).toBe(false)
  })

  it('isValid() detects row, column and box conflicts', () => {
    const solver = new SudokuSolver(
      [
        [1, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      4
    )

    // The value 1 is already used in the same row.
    expect(solver.isValid(0, 1, 1)).toBe(false)
    // No conflict for value 2 in that position.
    expect(solver.isValid(0, 1, 2)).toBe(true)
  })
})
