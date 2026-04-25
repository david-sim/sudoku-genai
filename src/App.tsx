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
      startTime: Date.now(),
      elapsedTime: 0,
      isComplete: false,
      moveHistory: [],
    };
    setGameState(newGameState);
    setInitialGrid(JSON.parse(JSON.stringify(grid))); // Deep copy
  }, []);

  const handleCellChange = useCallback((row: number, col: number, value: number) => {
    if (!gameState) return;

    setGameState((prev) => {
      if (!prev) return prev;

      const previousValue = prev.grid[row][col].value;
      
      // Only track move if value actually changed and cell is not fixed
      const move: import('./types').Move | null = 
        !prev.grid[row][col].isFixed && previousValue !== value
          ? { row, col, previousValue, newValue: value }
          : null;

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

      return { 
        ...prev, 
        grid: newGrid, 
        isComplete,
        moveHistory: move ? [...prev.moveHistory, move] : prev.moveHistory
      };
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
    const allFilled = gameState.grid.every((row) => row.every((cell) => cell.value !== 0));
    const isValid = isGridValid(numberGrid, gameState.size);

    if (allFilled && isValid) {
      // Complete and correct
      alert('🎉 Congratulations! Your solution is correct!');
      setGameState((prev) => prev ? { ...prev, isComplete: true } : prev);
    } else if (allFilled && !isValid) {
      // Complete but has errors
      alert('❌ Your puzzle is complete but contains errors. Check for conflicts in rows, columns, or boxes.');
    } else if (!allFilled && isValid) {
      // Incomplete but no errors so far
      const filledCells = gameState.grid.flat().filter(cell => cell.value !== 0).length;
      const totalCells = gameState.size * gameState.size;
      const progress = Math.round((filledCells / totalCells) * 100);
      alert(`✅ Looking good so far! No conflicts detected.\n\nProgress: ${filledCells}/${totalCells} cells (${progress}%)\n\nKeep going!`);
    } else {
      // Incomplete and has errors
      alert('⚠️ There are conflicts in your current entries. Check for duplicate numbers in rows, columns, or boxes.');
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
        moveHistory: [],
      };
    });
  }, [initialGrid]);

  const handleUndo = useCallback(() => {
    if (!gameState || gameState.moveHistory.length === 0) return;

    setGameState((prev) => {
      if (!prev || prev.moveHistory.length === 0) return prev;

      const lastMove = prev.moveHistory[prev.moveHistory.length - 1];
      const newGrid = prev.grid.map((r, rIdx) =>
        r.map((cell, cIdx) => {
          if (rIdx === lastMove.row && cIdx === lastMove.col) {
            return { ...cell, value: lastMove.previousValue };
          }
          return cell;
        })
      );

      return {
        ...prev,
        grid: newGrid,
        isComplete: false,
        moveHistory: prev.moveHistory.slice(0, -1),
      };
    });
  }, [gameState]);

  const handleBackToSetup = useCallback(() => {
    setGameState(null);
    setInitialGrid(null);
  }, []);

  if (!gameState) {
    return <GameSetup onStartGame={startNewGame} />;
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
          onUndo={handleUndo}
          canUndo={gameState.moveHistory.length > 0}
          elapsedTime={gameState.elapsedTime}
          isComplete={gameState.isComplete}
        />
      </main>
    </div>
  );
}

export default App;
