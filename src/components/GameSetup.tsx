import React, { useState } from 'react';
import { GridSize, Difficulty } from '../types';
import './GameSetup.css';

interface GameSetupProps {
  onStartGame: (size: GridSize, difficulty?: Difficulty) => void;
}

export const GameSetup: React.FC<GameSetupProps> = ({ onStartGame }) => {
  const [selectedSize, setSelectedSize] = useState<GridSize>(9);
  const [selectedDifficulty, setSelectedDifficulty] = useState<Difficulty>('easy');

  const gridSizes: { size: GridSize; label: string }[] = [
    { size: 4, label: '4×4' },
    { size: 6, label: '6×6' },
    { size: 9, label: '9×9' },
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
          {gridSizes.map(({ size, label }) => (
            <button
              key={size}
              className={`size-option ${selectedSize === size ? 'selected' : ''}`}
              onClick={() => setSelectedSize(size)}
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

      <button className="start-button" onClick={handleStartGame}>
        Start Game
      </button>
    </div>
  );
};
