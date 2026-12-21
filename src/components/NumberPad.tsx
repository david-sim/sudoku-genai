import React from 'react';
import { GridSize } from '../types';
import './NumberPad.css';

interface NumberPadProps {
  size: GridSize;
  /** True when there is no selection or the selected cell is a fixed clue. */
  disabled: boolean;
  onInput: (value: number) => void;
  onClear: () => void;
}

// Selected-cell number pad (Q21/REQ-064): buttons 1..size plus Clear, each
// at least 44×44 px (REQ-087). Values are applied to the grid's selected
// editable cell; while the selection is missing or fixed the buttons are
// aria-disabled and the hint explains why.
const NumberPadImpl: React.FC<NumberPadProps> = ({ size, disabled, onInput, onClear }) => {
  const values = Array.from({ length: size }, (_, index) => index + 1);

  const handleInput = (value: number) => {
    if (disabled) return;
    onInput(value);
  };

  const handleClear = () => {
    if (disabled) return;
    onClear();
  };

  return (
    <div className="number-pad" role="group" aria-label="Number pad">
      <p className="pad-hint">
        {disabled
          ? 'Select an editable cell to enter a number.'
          : `Selected cell: enter a number from 1 to ${size}, or clear it.`}
      </p>
      <div className="pad-buttons">
        {values.map((value) => (
          <button
            key={value}
            type="button"
            className="pad-button"
            aria-disabled={disabled || undefined}
            onClick={() => handleInput(value)}
          >
            {value}
          </button>
        ))}
        <button
          type="button"
          className="pad-button pad-clear"
          aria-disabled={disabled || undefined}
          onClick={handleClear}
        >
          Clear
        </button>
      </div>
    </div>
  );
};

export const NumberPad = React.memo(NumberPadImpl);
