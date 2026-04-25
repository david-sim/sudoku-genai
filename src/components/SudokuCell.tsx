import React from 'react';
import { Cell } from '../types';
import './SudokuCell.css';

interface SudokuCellProps {
  cell: Cell;
  size: number;
  isHighlighted: boolean;
  onCellChange: (row: number, col: number, value: number) => void;
  onCellClick: (row: number, col: number) => void;
}

export const SudokuCell: React.FC<SudokuCellProps> = ({
  cell,
  size,
  isHighlighted,
  onCellChange,
  onCellClick,
}) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (value === '') {
      onCellChange(cell.row, cell.col, 0);
    } else {
      const numValue = parseInt(value, 10);
      if (numValue >= 1 && numValue <= size) {
        onCellChange(cell.row, cell.col, numValue);
      }
    }
  };

  const handleClick = () => {
    onCellClick(cell.row, cell.col);
  };

  return (
    <input
      type="text"
      className={`sudoku-cell ${cell.isFixed ? 'fixed' : ''} ${isHighlighted ? 'highlighted' : ''}`}
      value={cell.value === 0 ? '' : cell.value}
      onChange={handleChange}
      onClick={handleClick}
      readOnly={cell.isFixed}
      maxLength={size > 9 ? 2 : 1}
      inputMode="numeric"
    />
  );
};
