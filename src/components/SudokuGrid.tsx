import React, { useState } from 'react';
import { Cell, GridSize } from '../types';
import { SudokuCell } from './SudokuCell';
import './SudokuGrid.css';

interface SudokuGridProps {
  grid: Cell[][];
  size: GridSize;
  onCellChange: (row: number, col: number, value: number) => void;
}

export const SudokuGrid: React.FC<SudokuGridProps> = ({
  grid,
  size,
  onCellChange,
}) => {
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number } | null>(null);

  const getBoxDimensions = (size: GridSize): { height: number; width: number } => {
    const dimensions: Record<GridSize, { height: number; width: number }> = {
      4: { height: 2, width: 2 },
      6: { height: 2, width: 3 },
      9: { height: 3, width: 3 },
      12: { height: 3, width: 4 },
      16: { height: 4, width: 4 },
    };
    return dimensions[size];
  };

  const boxDimensions = getBoxDimensions(size);

  const isHighlighted = (row: number, col: number): boolean => {
    if (!selectedCell) return false;
    return selectedCell.row === row || selectedCell.col === col;
  };

  const shouldShowThickBorder = (row: number, col: number): string => {
    const classes: string[] = [];
    if (row % boxDimensions.height === 0 && row !== 0) classes.push('thick-top');
    if (col % boxDimensions.width === 0 && col !== 0) classes.push('thick-left');
    return classes.join(' ');
  };

  return (
    <div 
      className="sudoku-grid-container"
      style={{
        '--grid-size': size,
        '--box-height': boxDimensions.height,
        '--box-width': boxDimensions.width,
      } as React.CSSProperties}
    >
      <div className={`sudoku-grid size-${size}`}>
        {grid.map((row, rowIndex) => (
          <React.Fragment key={rowIndex}>
            {row.map((cell, colIndex) => (
              <div
                key={`${rowIndex}-${colIndex}`}
                className={`cell-wrapper ${shouldShowThickBorder(rowIndex, colIndex)}`}
              >
                <SudokuCell
                  cell={cell}
                  size={size}
                  isHighlighted={isHighlighted(rowIndex, colIndex)}
                  onCellChange={onCellChange}
                  onCellClick={() => setSelectedCell({ row: rowIndex, col: colIndex })}
                />
              </div>
            ))}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};
