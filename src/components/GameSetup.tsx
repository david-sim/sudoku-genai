import React, { useState } from 'react';
import { GridSize, Difficulty } from '../types';
import './GameSetup.css';

interface GameSetupProps {
  onStartGame: (size: GridSize, difficulty?: Difficulty) => void;
  isPremium: boolean;
}

export const GameSetup: React.FC<GameSetupProps> = ({ onStartGame, isPremium }) => {
  const [selectedSize, setSelectedSize] = useState<GridSize>(9);
  const [selectedDifficulty, setSelectedDifficulty] = useState<Difficulty>('easy');

  const gridSizes: { size: GridSize; label: string; premium: boolean }[] = [
    { size: 4, label: '4×4', premium: false },
    { size: 6, label: '6×6', premium: false },
    { size: 9, label: '9×9', premium: false },
    { size: 12, label: '12×12', premium: true },
    { size: 16, label: '16×16', premium: true },
  ];

  const needsDifficulty = selectedSize >= 9;

  const handleStartGame = () => {
    if (needsDifficulty) {
      onStartGame(selectedSize, selectedDifficulty);
    } else {
      onStartGame(selectedSize);
    }
  };

  return (
    <div className="game-setup">
      <h1 className="title">Sudoku GenAI</h1>
      <p className="subtitle">Choose your puzzle size and difficulty</p>

      <div className="setup-section">
        <h2>Grid Size</h2>
        <div className="grid-size-options">
          {gridSizes.map(({ size, label, premium }) => {
            const isDisabled = premium && !isPremium;
            return (
              <button
                key={size}
                className={`size-option ${selectedSize === size ? 'selected' : ''} ${
                  isDisabled ? 'disabled' : ''
                }`}
                onClick={() => !isDisabled && setSelectedSize(size)}
                disabled={isDisabled}
              >
                {label}
                {premium && (
                  <span className="premium-badge">
                    {isPremium ? '⭐' : '🔒'}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {needsDifficulty && (
        <div className="setup-section">
          <h2>Difficulty</h2>
          <div className="difficulty-options">
            <button
              className={`difficulty-option ${selectedDifficulty === 'easy' ? 'selected' : ''}`}
              onClick={() => setSelectedDifficulty('easy')}
            >
              Easy
            </button>
            <button
              className={`difficulty-option ${selectedDifficulty === 'hard' ? 'selected' : ''}`}
              onClick={() => setSelectedDifficulty('hard')}
            >
              Hard
            </button>
          </div>
        </div>
      )}

      {!isPremium && (
        <div className="premium-info">
          <p>
            🌟 Upgrade to Premium to unlock 12×12 and 16×16 grids, plus AI-powered hints!
          </p>
        </div>
      )}

      <button className="start-button" onClick={handleStartGame}>
        Start Game
      </button>
    </div>
  );
};
