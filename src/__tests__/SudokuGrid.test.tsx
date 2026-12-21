import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { SudokuGrid } from '../components/SudokuGrid'
import { Cell, GridSize } from '../types'

// A controlled wrapper so edits flow back into the grid exactly like App
// does; assertions can then check the visible cell value.
function ControlledGrid({
  size,
  firstRowFilled = true,
}: {
  size: GridSize
  firstRowFilled?: boolean
}) {
  const createGrid = (): Cell[][] =>
    Array.from({ length: size }, (_, row) =>
      Array.from({ length: size }, (_, col) => ({
        value: row === 0 && firstRowFilled ? col + 1 : 0,
        isFixed: row === 0 && firstRowFilled,
        row,
        col,
      }))
    )

  const [grid, setGrid] = useState<Cell[][]>(createGrid)
  const onCellChange = useCallback((row: number, col: number, value: number) => {
    setGrid((prev) =>
      prev.map((currentRow, rowIndex) =>
        rowIndex === row
          ? currentRow.map((cell, colIndex) =>
              colIndex === col ? { ...cell, value } : cell
            )
          : currentRow
      )
    )
  }, [])

  return <SudokuGrid grid={grid} size={size} variant="classic" onCellChange={onCellChange} />
}

function cellByName(name: string): HTMLInputElement {
  return screen.getByRole('gridcell', { name }) as HTMLInputElement
}

function editableCell(row: number, col: number): HTMLInputElement {
  return cellByName(`Row ${row + 1}, column ${col + 1}, editable, empty`)
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SudokuGrid rendering and accessibility (T-026)', () => {
  it('renders all 144 cells for 12x12 with grid semantics and no inline styles', () => {
    const { container } = render(<ControlledGrid size={12} />)

    const grid = screen.getByRole('grid')
    expect(grid).toHaveAttribute(
      'aria-label',
      'Sudoku 12×12 Classic grid'
    )
    expect(grid).toHaveAttribute('aria-describedby', 'game-instructions')
    expect(screen.getAllByRole('row')).toHaveLength(12)
    expect(screen.getAllByRole('gridcell')).toHaveLength(144)
    expect(grid.classList.contains('size-12')).toBe(true)

    // Strict style-src CSP: no inline style attributes anywhere (REQ-021).
    expect(container.querySelectorAll('[style]')).toHaveLength(0)
  })

  it('derives 3x4 box borders from the central config for 12x12', () => {
    render(<ControlledGrid size={12} />)

    // Row 4 / column 5 begins a new box (boxHeight 3, boxWidth 4).
    const boxStart = cellByName('Row 4, column 5, editable, empty')
    expect(boxStart.classList.contains('thick-top')).toBe(true)
    expect(boxStart.classList.contains('thick-left')).toBe(true)

    // Row 3 / column 4 closes a box.
    const boxEnd = cellByName('Row 3, column 4, editable, empty')
    expect(boxEnd.classList.contains('thick-bottom')).toBe(true)
    expect(boxEnd.classList.contains('thick-right')).toBe(true)

    // Corner cells use the outer edge rules only.
    const corner = cellByName('Row 1, column 1, fixed clue, value 1')
    expect(corner.classList.contains('edge-top')).toBe(true)
    expect(corner.classList.contains('edge-left')).toBe(true)
    expect(corner.classList.contains('thick-top')).toBe(false)
  })

  it('names cells with row, column, value and editable/fixed state', () => {
    render(<ControlledGrid size={9} />)

    expect(
      screen.getByRole('gridcell', { name: 'Row 1, column 1, fixed clue, value 1' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('gridcell', { name: 'Row 2, column 1, editable, empty' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('gridcell')).toHaveLength(81)
  })

  it('selects cells on click with aria-selected and a single roving tab stop', () => {
    render(<ControlledGrid size={4} />)

    const start = editableCell(1, 0)
    // Before any selection the first cell is the single tab stop.
    expect(cellByName('Row 1, column 1, fixed clue, value 1')).toHaveAttribute(
      'tabindex',
      '0'
    )
    expect(start).toHaveAttribute('tabindex', '-1')

    fireEvent.click(start)

    expect(start).toHaveAttribute('aria-selected', 'true')
    expect(editableCell(1, 1)).toHaveAttribute('aria-selected', 'false')
    // Only the selected cell is reachable with Tab (ARIA grid pattern).
    expect(start).toHaveAttribute('tabindex', '0')
    expect(editableCell(1, 1)).toHaveAttribute('tabindex', '-1')
  })

  it('moves the selection with arrow keys and focuses the target cell', () => {
    render(<ControlledGrid size={4} />)

    const start = editableCell(1, 0)
    fireEvent.click(start)
    fireEvent.keyDown(start, { key: 'ArrowRight' })

    const right = editableCell(1, 1)
    expect(right).toHaveFocus()
    expect(right).toHaveAttribute('aria-selected', 'true')
    expect(start).toHaveAttribute('aria-selected', 'false')

    fireEvent.keyDown(right, { key: 'ArrowDown' })
    expect(editableCell(2, 1)).toHaveFocus()

    // Movement stops at the grid edge.
    fireEvent.keyDown(editableCell(2, 1), { key: 'ArrowDown' })
    fireEvent.keyDown(editableCell(3, 1), { key: 'ArrowDown' })
    expect(editableCell(3, 1)).toHaveFocus()
  })
})

describe('SudokuGrid input model (T-026)', () => {
  it('enters 10, 11 and 12 through the documented two-digit prefix', () => {
    render(<ControlledGrid size={12} />)

    const ten = editableCell(1, 0)
    fireEvent.click(ten)
    fireEvent.keyDown(ten, { key: '1' })
    // Pending prefix is visible in the cell before it is committed.
    expect(ten).toHaveValue('1')
    fireEvent.keyDown(ten, { key: '0' })
    expect(ten).toHaveValue('10')

    const eleven = editableCell(1, 1)
    fireEvent.click(eleven)
    fireEvent.keyDown(eleven, { key: '1' })
    fireEvent.keyDown(eleven, { key: '1' })
    expect(eleven).toHaveValue('11')

    const twelve = editableCell(1, 2)
    fireEvent.click(twelve)
    fireEvent.keyDown(twelve, { key: '1' })
    fireEvent.keyDown(twelve, { key: '2' })
    expect(twelve).toHaveValue('12')
  })

  it('ignores out-of-range completions and keeps the pending prefix', () => {
    render(<ControlledGrid size={12} />)

    const cell = editableCell(1, 0)
    fireEvent.click(cell)
    fireEvent.keyDown(cell, { key: '1' })
    fireEvent.keyDown(cell, { key: '3' }) // 13 is out of range
    expect(cell).toHaveValue('1')
    fireEvent.keyDown(cell, { key: '5' }) // 15 is out of range too
    expect(cell).toHaveValue('1')
    // The prefix can still be cancelled; the value stays untouched.
    fireEvent.keyDown(cell, { key: 'Escape' })
    expect(cell).toHaveValue('')
  })

  it('cancels the pending prefix with Backspace and commits it with Enter', () => {
    render(<ControlledGrid size={12} />)

    const cancelled = editableCell(1, 0)
    fireEvent.click(cancelled)
    fireEvent.keyDown(cancelled, { key: '1' })
    expect(cancelled).toHaveValue('1')
    fireEvent.keyDown(cancelled, { key: 'Backspace' })
    expect(cancelled).toHaveValue('')

    const committed = editableCell(1, 1)
    fireEvent.click(committed)
    fireEvent.keyDown(committed, { key: '1' })
    fireEvent.keyDown(committed, { key: 'Enter' })
    expect(committed).toHaveValue('1')
  })

  it('commits a pending prefix as 1 when the selection moves away', () => {
    render(<ControlledGrid size={12} />)

    const first = editableCell(1, 0)
    fireEvent.click(first)
    fireEvent.keyDown(first, { key: '1' })
    fireEvent.keyDown(first, { key: 'ArrowRight' })

    expect(first).toHaveValue('1')
    expect(editableCell(1, 1)).toHaveFocus()
  })

  it('auto-clears a stuck pending prefix after its timeout', () => {
    vi.useFakeTimers()
    render(<ControlledGrid size={12} />)

    const cell = editableCell(1, 0)
    fireEvent.click(cell)
    fireEvent.keyDown(cell, { key: '1' })
    expect(cell).toHaveValue('1')

    act(() => {
      vi.advanceTimersByTime(1600)
    })
    expect(cell).toHaveValue('')
  })

  it('replaces values with single digits and clears with 0 on small grids', () => {
    render(<ControlledGrid size={4} />)

    const cell = editableCell(1, 0)
    fireEvent.click(cell)
    fireEvent.keyDown(cell, { key: '3' })
    expect(cell).toHaveValue('3')
    fireEvent.keyDown(cell, { key: '2' })
    expect(cell).toHaveValue('2')
    fireEvent.keyDown(cell, { key: '0' })
    expect(cell).toHaveValue('')
    // Digits above the size are ignored (REQ-064).
    fireEvent.keyDown(cell, { key: '9' })
    expect(cell).toHaveValue('')
  })

  it('never changes fixed clues from the keyboard', () => {
    render(<ControlledGrid size={4} />)

    const fixed = cellByName('Row 1, column 1, fixed clue, value 1')
    fireEvent.click(fixed)
    fireEvent.keyDown(fixed, { key: '4' })
    expect(fixed).toHaveValue('1')
    fireEvent.keyDown(fixed, { key: 'Backspace' })
    expect(fixed).toHaveValue('1')
  })
})

describe('SudokuGrid number pad (T-026)', () => {
  it('applies pad values to the selected editable cell and can clear it', () => {
    render(<ControlledGrid size={12} />)

    const cell = editableCell(1, 0)
    fireEvent.click(cell)

    fireEvent.click(screen.getByRole('button', { name: '10' }))
    expect(cell).toHaveValue('10')

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(cell).toHaveValue('')
  })

  it('overrides a pending keyboard prefix deterministically', () => {
    render(<ControlledGrid size={12} />)

    const cell = editableCell(1, 0)
    fireEvent.click(cell)
    fireEvent.keyDown(cell, { key: '1' })
    expect(cell).toHaveValue('1')

    fireEvent.click(screen.getByRole('button', { name: '7' }))
    expect(cell).toHaveValue('7')
  })

  it('is aria-disabled while a fixed cell is selected and cannot change it', () => {
    render(<ControlledGrid size={12} />)

    const fixed = cellByName('Row 1, column 1, fixed clue, value 1')
    fireEvent.click(fixed)

    const padButton = screen.getByRole('button', { name: '7' })
    expect(padButton).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(padButton)
    expect(fixed).toHaveValue('1')
    expect(
      screen.getByText('Select an editable cell to enter a number.')
    ).toBeInTheDocument()
  })

  it('shows all values 1..size plus Clear as touch-sized buttons', () => {
    render(<ControlledGrid size={12} />)

    const group = screen.getByRole('group', { name: 'Number pad' })
    expect(group).toBeInTheDocument()
    for (let value = 1; value <= 12; value += 1) {
      expect(
        screen.getByRole('button', { name: String(value) })
      ).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument()
  })
})
