import { useState, useEffect, useCallback } from 'react';
import { GameSetup } from './components/GameSetup';
import { SudokuGrid } from './components/SudokuGrid';
import { GameControls } from './components/GameControls';
import { generateSudoku } from './sudokuGenerator';
import { isGridValid } from './sudokuSolver';
import { GameState, GridSize, Difficulty, Cell } from './types';
import './App.css';

function App() {
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [initialGrid, setInitialGrid] = useState<Cell[][] | null>(null);
  const [isPremium] = useState(false); // TODO: Integrate with payment system

  // Timer effect
  useEffect(() => {
    if (!gameState || gameState.isComplete) return;

    const interval = setInterval(() => {
      setGameState((prev) => {
        if (!prev) return prev;
        const elapsed = Math.floor((Date.now() - prev.startTime) / 1000);
        return { ...prev, elapsedTime: elapsed };
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [gameState?.isComplete]);

  const startNewGame = useCallback((size: GridSize, difficulty?: Difficulty) => {
    const grid = generateSudoku(size, difficulty);
    const newGameState: GameState = {
      grid,
      size,
      difficulty,
      isPremium,
      startTime: Date.now(),
      elapsedTime: 0,
      isComplete: false,
    };
    setGameState(newGameState);
    setInitialGrid(JSON.parse(JSON.stringify(grid))); // Deep copy
  }, [isPremium]);

  const handleCellChange = useCallback((row: number, col: number, value: number) => {
    if (!gameState) return;

    setGameState((prev) => {
      if (!prev) return prev;

      const newGrid = prev.grid.map((r, rIdx) =>
        r.map((cell, cIdx) => {
          if (rIdx === row && cIdx === col && !cell.isFixed) {
            return { ...cell, value };
          }
          return cell;
        })
      );

      // Check if puzzle is complete
      const isComplete = checkCompletion(newGrid, prev.size);

      return { ...prev, grid: newGrid, isComplete };
    });
  }, [gameState]);

  const checkCompletion = (grid: Cell[][], size: GridSize): boolean => {
    // Check if all cells are filled
    const allFilled = grid.every((row) => row.every((cell) => cell.value !== 0));
    if (!allFilled) return false;

    // Check if solution is valid
    const numberGrid = grid.map((row) => row.map((cell) => cell.value));
    return isGridValid(numberGrid, size);
  };

  const handleCheckSolution = useCallback(() => {
    if (!gameState) return;

    const numberGrid = gameState.grid.map((row) => row.map((cell) => cell.value));
    const isValid = isGridValid(numberGrid, gameState.size);

    if (isValid && gameState.grid.every((row) => row.every((cell) => cell.value !== 0))) {
      alert('🎉 Congratulations! Your solution is correct!');
      setGameState((prev) => prev ? { ...prev, isComplete: true } : prev);
    } else {
      alert('Not quite right. Keep trying!');
    }
  }, [gameState]);

  const handleReset = useCallback(() => {
    if (!initialGrid) return;

    setGameState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        grid: JSON.parse(JSON.stringify(initialGrid)),
        startTime: Date.now(),
        elapsedTime: 0,
        isComplete: false,
      };
    });
  }, [initialGrid]);

  const handleBackToSetup = useCallback(() => {
    setGameState(null);
    setInitialGrid(null);
  }, []);

  if (!gameState) {
    return <GameSetup onStartGame={startNewGame} isPremium={isPremium} />;
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>Sudoku GenAI</h1>
        <div className="game-info">
          <span className="info-item">Grid: {gameState.size}×{gameState.size}</span>
          {gameState.difficulty && (
            <span className="info-item">
              Difficulty: {gameState.difficulty.charAt(0).toUpperCase() + gameState.difficulty.slice(1)}
            </span>
          )}
          <button className="back-button" onClick={handleBackToSetup}>
            ← Back
          </button>
        </div>
      </header>

      <main className="app-main">
        <SudokuGrid
          grid={gameState.grid}
          size={gameState.size}
          onCellChange={handleCellChange}
        />

        <GameControls
          onNewGame={handleBackToSetup}
          onCheckSolution={handleCheckSolution}
          onReset={handleReset}
          elapsedTime={gameState.elapsedTime}
          isComplete={gameState.isComplete}
        />
      </main>

      {!isPremium && (
        <footer className="app-footer">
          <p>Want access to 12×12, 16×16, and AI-powered hints? Upgrade to Premium! 🌟</p>
        </footer>
      )}
    </div>
  );
}

export default App;
