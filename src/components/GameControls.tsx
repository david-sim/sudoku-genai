import React from 'react';
import './GameControls.css';

interface GameControlsProps {
  onNewGame: () => void;
  onCheckSolution: () => void;
  onReset: () => void;
  onUndo: () => void;
  canUndo: boolean;
  elapsedTime: number;
  isComplete: boolean;
}

export const GameControls: React.FC<GameControlsProps> = ({
  onNewGame,
  onCheckSolution,
  onReset,
  onUndo,
  canUndo,
  elapsedTime,
  isComplete,
}) => {
  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="game-controls">
      <div className="timer">
        Time: {formatTime(elapsedTime)}
      </div>
      
      {isComplete && (
        <div className="completion-message" role="status">
          🎉 Congratulations! Puzzle solved in {formatTime(elapsedTime)}!
        </div>
      )}

      <div className="button-group">
        <button onClick={onNewGame} className="control-button new-game">
          New Game
        </button>
        <button onClick={onReset} className="control-button reset">
          Reset
        </button>
        <button 
          onClick={onUndo} 
          className="control-button undo"
          disabled={!canUndo}
        >
          Undo
        </button>
        <button onClick={onCheckSolution} className="control-button check">
          Check Solution
        </button>
      </div>
    </div>
  );
};
