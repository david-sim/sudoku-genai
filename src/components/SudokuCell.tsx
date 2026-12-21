import React, { useCallback } from 'react';
import { Cell } from '../types';
import './SudokuCell.css';

export interface SudokuCellProps {
  cell: Cell;
  isSelected: boolean;
  isHighlighted: boolean;
  isPending: boolean;
  /** Current editor text: the value, empty string, or a pending prefix. */
  displayValue: string;
  /** Border classes derived from the box geometry (thick/edge rules). */
  borderClasses: string;
  /** Roving tabindex: only the active tab stop is reachable via Tab. */
  isTabStop: boolean;
  onSelect: (row: number, col: number) => void;
  registerCell: (key: string, element: HTMLInputElement | null) => void;
}

// A single grid cell. Rendered as an ARIA gridcell inside role="row" (the
// grid container lives in SudokuGrid). The input is always read-only for the
// browser: all editing flows through the grid's keyboard handler and the
// number pad so multi-digit entry (REQ-064) stays deterministic.
const SudokuCellImpl: React.FC<SudokuCellProps> = ({
  cell,
  isSelected,
  isHighlighted,
  isPending,
  displayValue,
  borderClasses,
  isTabStop,
  onSelect,
  registerCell,
}) => {
  const cellKey = `${cell.row}-${cell.col}`;
  const setRef = useCallback(
    (element: HTMLInputElement | null) => registerCell(cellKey, element),
    [cellKey, registerCell]
  );

  const valueLabel = cell.value === 0 ? 'empty' : `value ${cell.value}`;
  const stateLabel = cell.isFixed ? 'fixed clue' : 'editable';
  const ariaLabel = `Row ${cell.row + 1}, column ${cell.col + 1}, ${stateLabel}, ${valueLabel}`;

  const classNames = ['sudoku-cell'];
  if (borderClasses !== '') classNames.push(borderClasses);
  if (cell.isFixed) classNames.push('fixed');
  if (isHighlighted) classNames.push('highlighted');
  if (isSelected) classNames.push('selected');
  if (isPending) classNames.push('pending-prefix');

  return (
    <input
      ref={setRef}
      type="text"
      role="gridcell"
      className={classNames.join(' ')}
      value={displayValue}
      readOnly
      aria-label={ariaLabel}
      aria-selected={isSelected}
      aria-readonly={cell.isFixed || undefined}
      data-row={cell.row}
      data-col={cell.col}
      tabIndex={isTabStop ? 0 : -1}
      inputMode="numeric"
      onClick={() => onSelect(cell.row, cell.col)}
      onFocus={() => onSelect(cell.row, cell.col)}
    />
  );
};

// Memoized: rows only pass new references for the cells that actually
// changed, so a single entry re-renders one cell (REQ-066/REQ-085).
export const SudokuCell = React.memo(SudokuCellImpl);
