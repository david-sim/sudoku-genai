import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cell, GridSize, Variant } from '../types';
import { getGridConfig, GridConfig } from '../sudoku/config';
import { SudokuCell } from './SudokuCell';
import { NumberPad } from './NumberPad';
import './SudokuGrid.css';

interface SudokuGridProps {
  grid: Cell[][];
  size: GridSize;
  variant?: Variant;
  onCellChange: (row: number, col: number, value: number) => void;
}

interface CellCoord {
  row: number;
  col: number;
}

// A pending "1" auto-clears after this long so a stray keystroke never gets
// stuck; the number pad is always available as the deterministic path.
const PENDING_PREFIX_TIMEOUT_MS = 1500;

// Thick/edge border classes derived from the central box geometry so the
// renderer cannot drift from the solver (REQ-061: 12x12 = 3 rows x 4 cols).
function getCellClasses(
  row: number,
  col: number,
  size: number,
  config: GridConfig
): string {
  const classes: string[] = [];
  if (row % config.boxHeight === 0 && row !== 0) classes.push('thick-top');
  if (col % config.boxWidth === 0 && col !== 0) classes.push('thick-left');
  if ((col + 1) % config.boxWidth === 0 && col !== size - 1) classes.push('thick-right');
  if ((row + 1) % config.boxHeight === 0 && row !== size - 1) classes.push('thick-bottom');
  if (row === 0) classes.push('edge-top');
  if (col === 0) classes.push('edge-left');
  if (col === size - 1) classes.push('edge-right');
  if (row === size - 1) classes.push('edge-bottom');
  return classes.join(' ');
}

interface SudokuRowProps {
  row: number;
  cells: Cell[];
  size: GridSize;
  config: GridConfig;
  selected: CellCoord | null;
  pending: string;
  onSelect: (row: number, col: number) => void;
  registerCell: (key: string, element: HTMLInputElement | null) => void;
}

// One grid row (role="row"). Memoized: unchanged rows keep their `cells`
// reference (App only replaces the edited row) so a single entry re-renders
// one row and, via SudokuCell's memo, one cell (REQ-066/REQ-085).
const SudokuRow = React.memo(function SudokuRow({
  row,
  cells,
  size,
  config,
  selected,
  pending,
  onSelect,
  registerCell,
}: SudokuRowProps) {
  return (
    <div className="sudoku-row" role="row">
      {cells.map((cell, col) => {
        const isSelected =
          selected !== null && selected.row === row && selected.col === col;
        const isHighlighted =
          selected !== null && (selected.row === row || selected.col === col);
        const isPending = isSelected && pending !== '';
        const displayValue = isPending
          ? pending
          : cell.value === 0
            ? ''
            : String(cell.value);
        const isTabStop = selected !== null ? isSelected : row === 0 && col === 0;
        return (
          <SudokuCell
            key={`${row}-${col}`}
            cell={cell}
            isSelected={isSelected}
            isHighlighted={isHighlighted}
            isPending={isPending}
            displayValue={displayValue}
            borderClasses={getCellClasses(row, col, size, config)}
            isTabStop={isTabStop}
            onSelect={onSelect}
            registerCell={registerCell}
          />
        );
      })}
    </div>
  );
});

export const SudokuGrid: React.FC<SudokuGridProps> = ({
  grid,
  size,
  variant = 'classic',
  onCellChange,
}) => {
  const config = getGridConfig(size);
  const [selected, setSelected] = useState<CellCoord | null>(null);
  const [pending, setPending] = useState('');
  // Refs mirror the state so the stable callbacks below never go stale and
  // memoized rows/cells keep referentially stable props.
  const pendingRef = useRef('');
  const selectedRef = useRef<CellCoord | null>(null);
  const cellElements = useRef(new Map<string, HTMLInputElement>());

  const setPendingValue = useCallback((value: string) => {
    pendingRef.current = value;
    setPending(value);
  }, []);

  // Selecting a different cell commits a pending single "1" as the value 1
  // (documented behaviour: typing 1 then moving on means 1; typing 10/11/12
  // completes on the second digit). Moving within the same cell keeps it.
  const selectCell = useCallback(
    (row: number, col: number) => {
      const previous = selectedRef.current;
      const same = previous !== null && previous.row === row && previous.col === col;
      if (same) return;
      if (previous !== null && pendingRef.current !== '') {
        onCellChange(previous.row, previous.col, 1);
      }
      setPendingValue('');
      const next = { row, col };
      selectedRef.current = next;
      setSelected(next);
    },
    [onCellChange, setPendingValue]
  );

  // Cancel any pending prefix when the grid data changes from outside this
  // component (reset, undo, new game) so a stale prefix can never leak into
  // a different board state.
  useEffect(() => {
    if (pendingRef.current !== '') setPendingValue('');
  }, [grid, setPendingValue]);

  // Auto-clear an unconfirmed prefix so a lone "1" cannot get stuck.
  useEffect(() => {
    if (pending === '') return;
    const timer = setTimeout(() => {
      pendingRef.current = '';
      setPending('');
    }, PENDING_PREFIX_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  const registerCell = useCallback(
    (key: string, element: HTMLInputElement | null) => {
      if (element !== null) cellElements.current.set(key, element);
      else cellElements.current.delete(key);
    },
    []
  );

  const focusCell = useCallback((row: number, col: number) => {
    cellElements.current.get(`${row}-${col}`)?.focus();
  }, []);

  const applyValue = useCallback(
    (row: number, col: number, value: number) => {
      setPendingValue('');
      onCellChange(row, col, value);
    },
    [onCellChange, setPendingValue]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const dataset = target.dataset;
      if (dataset.row === undefined || dataset.col === undefined) {
        return;
      }
      const currentRow = Number(dataset.row);
      const currentCol = Number(dataset.col);
      const cell = grid[currentRow]?.[currentCol];
      if (cell === undefined) return;

      const move = (rowDelta: number, colDelta: number) => {
        const nextRow = Math.min(Math.max(currentRow + rowDelta, 0), size - 1);
        const nextCol = Math.min(Math.max(currentCol + colDelta, 0), size - 1);
        if (nextRow === currentRow && nextCol === currentCol) return;
        event.preventDefault();
        // selectCell commits a pending prefix to the previous cell first.
        selectCell(nextRow, nextCol);
        focusCell(nextRow, nextCol);
      };

      switch (event.key) {
        case 'ArrowUp':
          move(-1, 0);
          return;
        case 'ArrowDown':
          move(1, 0);
          return;
        case 'ArrowLeft':
          move(0, -1);
          return;
        case 'ArrowRight':
          move(0, 1);
          return;
        case 'Enter':
          if (!cell.isFixed && pendingRef.current !== '') {
            event.preventDefault();
            applyValue(currentRow, currentCol, Number(pendingRef.current));
          }
          return;
        case 'Backspace':
        case 'Delete':
          event.preventDefault();
          if (cell.isFixed) return;
          if (pendingRef.current !== '') {
            setPendingValue('');
            return;
          }
          applyValue(currentRow, currentCol, 0);
          return;
        case 'Escape':
          if (!cell.isFixed && pendingRef.current !== '') {
            event.preventDefault();
            setPendingValue('');
          }
          return;
        default:
          break;
      }

      if (!/^[0-9]$/.test(event.key)) return;
      // Fixed clues never change from the keyboard or the number pad.
      if (cell.isFixed) return;
      event.preventDefault();

      const digit = Number(event.key);

      // Two-digit entry (REQ-064): after a pending "1" the next digit
      // completes 10-12; out-of-range completions (13-19) are ignored and
      // the prefix stays so the user can correct or cancel it.
      if (pendingRef.current !== '') {
        const combined = Number(`${pendingRef.current}${event.key}`);
        if (combined <= size) applyValue(currentRow, currentCol, combined);
        return;
      }

      // Size 12 only: "1" starts the pending prefix shown in the cell.
      if (size > 9 && digit === 1) {
        setPendingValue('1');
        return;
      }

      // "0" clears the cell; digits 1..size replace the value predictably;
      // anything outside the range is ignored (REQ-064).
      if (digit === 0) {
        applyValue(currentRow, currentCol, 0);
        return;
      }
      if (digit <= size) applyValue(currentRow, currentCol, digit);
    },
    [grid, size, selectCell, focusCell, applyValue, setPendingValue]
  );

  const selectedCell =
    selected !== null ? grid[selected.row]?.[selected.col] : undefined;
  const padDisabled = selectedCell === undefined || selectedCell.isFixed;

  const handlePadInput = useCallback(
    (value: number) => {
      if (selected === null || padDisabled) return;
      applyValue(selected.row, selected.col, value);
    },
    [selected, padDisabled, applyValue]
  );

  const handlePadClear = useCallback(() => {
    if (selected === null || padDisabled) return;
    applyValue(selected.row, selected.col, 0);
  }, [selected, padDisabled, applyValue]);

  const variantLabel = variant === 'anti_knight' ? 'Anti-Knight' : 'Classic';

  return (
    <div className="sudoku-board">
      <div className="sudoku-grid-container">
        <div
          className={`sudoku-grid size-${size}`}
          role="grid"
          aria-label={`Sudoku ${size}×${size} ${variantLabel} grid`}
          aria-describedby="game-instructions"
          onKeyDown={handleKeyDown}
        >
          {grid.map((cells, row) => (
            <SudokuRow
              key={row}
              row={row}
              cells={cells}
              size={size}
              config={config}
              selected={selected}
              pending={pending}
              onSelect={selectCell}
              registerCell={registerCell}
            />
          ))}
        </div>
      </div>
      <NumberPad
        size={size}
        disabled={padDisabled}
        onInput={handlePadInput}
        onClear={handlePadClear}
      />
    </div>
  );
};
