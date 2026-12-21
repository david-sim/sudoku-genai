import React, { useState } from 'react';
import { GridSize, Difficulty, Variant } from '../types';
import { GRID_CONFIGS, isAntiKnightSupportedSize } from '../sudoku/config';
import type { PuzzleGenerationStatus } from '../hooks/puzzleGenerationController';
import './GameSetup.css';

// Plain-language rule texts shared with the active game view (REQ-091(6),
// spec section 16.10.7). Exported as constants so both screens show exactly
// the same wording.
export const ANTI_KNIGHT_RULE =
  "Anti-Knight: no two cells a knight's move apart (one cell across and two cells down/up, or two cells across and one cell down/up) may contain the same number.";

export const CLASSIC_RULE =
  'Classic: fill every row, column and box so that each number appears exactly once.';

export interface GenerationErrorInfo {
  message: string;
  retryable: boolean;
}

interface GameSetupProps {
  // Classic keeps the original call shape (size, difficulty?); the third
  // argument is only passed when Anti-Knight is selected so existing
  // callers/tests stay compatible.
  onStartGame: (size: GridSize, difficulty?: Difficulty, variant?: Variant) => void;
  generationStatus?: PuzzleGenerationStatus;
  generationError?: GenerationErrorInfo | null;
  onCancelGeneration?: () => void;
  onRetryGeneration?: () => void;
}

export const GameSetup: React.FC<GameSetupProps> = ({
  onStartGame,
  generationStatus = 'idle',
  generationError = null,
  onCancelGeneration,
  onRetryGeneration,
}) => {
  const [selectedSize, setSelectedSize] = useState<GridSize>(9);
  const [selectedDifficulty, setSelectedDifficulty] = useState<Difficulty>('easy');
  const [selectedVariant, setSelectedVariant] = useState<Variant>('classic');

  // Sizes come from the central grid configuration (REQ-061/065) so the
  // setup screen can never offer a size the engine does not support.
  const gridSizes = Object.values(GRID_CONFIGS).map((config) => ({
    size: config.size,
    label: `${config.size}×${config.size}`,
  }));

  const needsDifficulty = selectedSize >= 9;
  const antiKnightAllowed = isAntiKnightSupportedSize(selectedSize);

  const handleSizeSelect = (size: GridSize) => {
    setSelectedSize(size);
    // Anti-Knight exists only for 9x9/12x12; switching to 4x4/6x6 resets
    // the variant selection to Classic (spec section 16.10.7).
    if (!isAntiKnightSupportedSize(size)) {
      setSelectedVariant('classic');
    }
  };

  const handleStartGame = () => {
    if (selectedVariant === 'anti_knight') {
      onStartGame(selectedSize, selectedDifficulty, 'anti_knight');
      return;
    }
    if (needsDifficulty) {
      onStartGame(selectedSize, selectedDifficulty);
    } else {
      onStartGame(selectedSize);
    }
  };

  const isGenerating = generationStatus === 'generating';
  const showError = generationStatus === 'error' && generationError !== null;
  const showCancelled = generationStatus === 'cancelled';

  return (
    <div className="game-setup">
      <h1 className="title">Sudoku GenAI</h1>
      <p className="subtitle">Choose your puzzle size and difficulty</p>

      <div className="setup-section">
        <h2>Grid Size</h2>
        <div className="grid-size-options">
          {gridSizes.map(({ size, label }) => (
            <button
              key={size}
              type="button"
              className={`size-option ${selectedSize === size ? 'selected' : ''}`}
              aria-pressed={selectedSize === size}
              onClick={() => handleSizeSelect(size)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {needsDifficulty && (
        <div className="setup-section">
          <h2>Difficulty</h2>
          <div className="difficulty-options">
            <button
              type="button"
              className={`difficulty-option ${selectedDifficulty === 'easy' ? 'selected' : ''}`}
              aria-pressed={selectedDifficulty === 'easy'}
              onClick={() => setSelectedDifficulty('easy')}
            >
              Easy
            </button>
            <button
              type="button"
              className={`difficulty-option ${selectedDifficulty === 'hard' ? 'selected' : ''}`}
              aria-pressed={selectedDifficulty === 'hard'}
              onClick={() => setSelectedDifficulty('hard')}
            >
              Hard
            </button>
          </div>
        </div>
      )}

      <div className="setup-section" role="group" aria-label="Variant">
        <h2>Variant</h2>
        <div className="variant-options">
          <button
            type="button"
            className={`variant-option ${selectedVariant === 'classic' ? 'selected' : ''}`}
            aria-pressed={selectedVariant === 'classic'}
            onClick={() => setSelectedVariant('classic')}
          >
            Classic
          </button>
          <button
            type="button"
            className={`variant-option ${selectedVariant === 'anti_knight' ? 'selected' : ''}`}
            aria-pressed={selectedVariant === 'anti_knight'}
            disabled={!antiKnightAllowed}
            aria-describedby={
              antiKnightAllowed
                ? 'anti-knight-rule-text'
                : 'anti-knight-rule-text anti-knight-availability'
            }
            onClick={() => setSelectedVariant('anti_knight')}
          >
            Anti-Knight
          </button>
        </div>
        <p className="variant-explanation" id="anti-knight-rule-text">
          {ANTI_KNIGHT_RULE}
        </p>
        {!antiKnightAllowed && (
          <p className="variant-note" id="anti-knight-availability">
            Anti-Knight is available for 9×9 and 12×12 puzzles only.
          </p>
        )}
      </div>

      <button
        type="button"
        className="start-button"
        onClick={handleStartGame}
        disabled={isGenerating}
      >
        Start Game
      </button>

      {isGenerating && (
        <div className="generation-status" role="status">
          Generating your puzzle…
        </div>
      )}
      {isGenerating && onCancelGeneration && (
        <button type="button" className="cancel-button" onClick={onCancelGeneration}>
          Cancel
        </button>
      )}

      {showError && generationError && (
        <div className="generation-error" role="alert">
          {generationError.message}
        </div>
      )}
      {showError && generationError?.retryable && onRetryGeneration && (
        <button type="button" className="retry-button" onClick={onRetryGeneration}>
          Retry
        </button>
      )}
      {showError && onCancelGeneration && (
        <button type="button" className="cancel-button" onClick={onCancelGeneration}>
          Cancel
        </button>
      )}

      {showCancelled && (
        <div className="generation-status" role="status">
          Generation cancelled.
        </div>
      )}
      {showCancelled && onRetryGeneration && (
        <button type="button" className="retry-button" onClick={onRetryGeneration}>
          Retry
        </button>
      )}
    </div>
  );
};
