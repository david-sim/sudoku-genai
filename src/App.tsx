import { useState, useEffect, useCallback, useRef } from 'react';
import { GameSetup, ANTI_KNIGHT_RULE, CLASSIC_RULE } from './components/GameSetup';
import { AccountPanel } from './components/AccountPanel';
import { SudokuGrid } from './components/SudokuGrid';
import { GameControls } from './components/GameControls';
import { isGridValid } from './sudokuSolver';
import { GameState, GridSize, Difficulty, Cell, Variant, Move } from './types';
import { usePuzzleGeneration } from './hooks/usePuzzleGeneration';
import type { WorkerLike } from './hooks/puzzleGenerationController';
import './App.css';

// Test seam: jsdom has no Web Worker, so tests inject a fake worker factory
// (and a deterministic request-id factory) through these optional props.
export interface AppProps {
  workerFactory?: () => WorkerLike;
  createRequestId?: () => string;
}

interface Feedback {
  tone: 'info' | 'success' | 'error';
  text: string;
}

function cloneGrid(grid: Cell[][]): Cell[][] {
  return grid.map((row) => row.map((cell) => ({ ...cell })));
}

function toNumberGrid(grid: Cell[][]): number[][] {
  return grid.map((row) => row.map((cell) => cell.value));
}

// Completion uses the variant-aware validator so Anti-Knight conflicts are
// detected (REQ-091(5) client-side UX; server verification happens later).
function isPuzzleComplete(
  grid: Cell[][],
  size: GridSize,
  variant: Variant,
  variantVersion: number
): boolean {
  const allFilled = grid.every((row) => row.every((cell) => cell.value !== 0));
  if (!allFilled) return false;
  return isGridValid(toNumberGrid(grid), size, { variant, variantVersion });
}

function App({ workerFactory, createRequestId }: AppProps) {
  const generation = usePuzzleGeneration({ workerFactory, createRequestId });
  const { status, puzzle, metadata, requestId, error, attempt, generate, cancel, retry } =
    generation;

  const [gameState, setGameState] = useState<GameState | null>(null);
  const [initialGrid, setInitialGrid] = useState<Cell[][] | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [dismissedAttempt, setDismissedAttempt] = useState<number | null>(null);
  const processedRequestRef = useRef<string | null>(null);

  // Timer effect (unchanged behaviour from the original app).
  const isGameActive = gameState !== null && !gameState.isComplete;
  useEffect(() => {
    if (!isGameActive) return;

    const interval = setInterval(() => {
      setGameState((prev) => {
        if (!prev) return prev;
        const elapsed = Math.floor((Date.now() - prev.startTime) / 1000);
        return { ...prev, elapsedTime: elapsed };
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [isGameActive]);

  // Adopt a successfully generated puzzle exactly once. The controller has
  // already dropped stale/cancelled results; the ref guards re-adopting the
  // same success when returning to the setup screen.
  useEffect(() => {
    if (gameState !== null) return;
    if (status !== 'success' || puzzle === null || metadata === null) return;
    if (requestId === null || processedRequestRef.current === requestId) return;
    processedRequestRef.current = requestId;

    setGameState({
      grid: cloneGrid(puzzle),
      size: metadata.size,
      difficulty: metadata.difficulty,
      variant: metadata.variant,
      variantVersion: metadata.variantVersion,
      startTime: Date.now(),
      elapsedTime: 0,
      isComplete: false,
      moveHistory: [],
    });
    setInitialGrid(cloneGrid(puzzle));
    setFeedback(null);
    setDismissedAttempt(null);
  }, [status, puzzle, metadata, requestId, gameState]);

  const startNewGame = useCallback(
    (size: GridSize, difficulty?: Difficulty, variant?: Variant) => {
      setFeedback(null);
      setDismissedAttempt(null);
      // Generation runs in the worker (REQ-085): 4x4/6x6 omit difficulty and
      // always use Classic; 9x9/12x12 pass difficulty and the chosen variant.
      generate({
        size,
        ...(difficulty !== undefined ? { difficulty } : {}),
        variant: variant ?? 'classic',
        variantVersion: 1,
      });
    },
    [generate]
  );

  const handleCancelGeneration = useCallback(() => {
    if (status === 'error' || status === 'cancelled') {
      // The worker is already stopped; "Cancel" just dismisses the notice so
      // the setup screen returns to a clean state.
      setDismissedAttempt(attempt);
      return;
    }
    cancel();
  }, [status, attempt, cancel]);

  const handleRetryGeneration = useCallback(() => {
    setDismissedAttempt(null);
    retry();
  }, [retry]);

  const handleCellChange = useCallback((row: number, col: number, value: number) => {
    setGameState((prev) => {
      if (prev === null) return prev;
      const target = prev.grid[row]?.[col];
      if (target === undefined || target.isFixed || target.value === value) return prev;

      // Only the edited row gets a new reference so memoized rows/cells skip
      // unrelated re-renders (REQ-066 input latency).
      const newGrid = prev.grid.map((currentRow, rowIndex) =>
        rowIndex === row
          ? currentRow.map((cell, colIndex) =>
              colIndex === col ? { ...cell, value } : cell
            )
          : currentRow
      );

      const move: Move = { row, col, previousValue: target.value, newValue: value };
      const variant = prev.variant ?? 'classic';
      const variantVersion = prev.variantVersion ?? 1;
      const isComplete = isPuzzleComplete(newGrid, prev.size, variant, variantVersion);

      return {
        ...prev,
        grid: newGrid,
        isComplete,
        moveHistory: [...prev.moveHistory, move],
      };
    });
  }, []);

  const handleCheckSolution = useCallback(() => {
    if (gameState === null) return;

    const numberGrid = toNumberGrid(gameState.grid);
    const allFilled = gameState.grid.every((row) =>
      row.every((cell) => cell.value !== 0)
    );
    const variant = gameState.variant ?? 'classic';
    const variantVersion = gameState.variantVersion ?? 1;
    const isValid = isGridValid(numberGrid, gameState.size, { variant, variantVersion });
    // Generic messages only: never leak the solution or conflict positions.
    const extraRules = variant === 'anti_knight' ? ' and knight moves' : '';

    if (allFilled && isValid) {
      setFeedback({
        tone: 'success',
        text: '🎉 Congratulations! Your solution is correct!',
      });
      setGameState((prev) => (prev ? { ...prev, isComplete: true } : prev));
    } else if (allFilled && !isValid) {
      setFeedback({
        tone: 'error',
        text: `❌ Your puzzle is complete but contains errors. Check for conflicts in rows, columns, boxes${extraRules}.`,
      });
    } else if (!allFilled && isValid) {
      const filledCells = gameState.grid
        .flat()
        .filter((cell) => cell.value !== 0).length;
      const totalCells = gameState.size * gameState.size;
      const progress = Math.round((filledCells / totalCells) * 100);
      setFeedback({
        tone: 'info',
        text: `✅ Looking good so far! No conflicts detected. Progress: ${filledCells}/${totalCells} cells (${progress}%). Keep going!`,
      });
    } else {
      setFeedback({
        tone: 'error',
        text: `⚠️ There are conflicts in your current entries. Check for duplicate numbers in rows, columns, boxes${extraRules}.`,
      });
    }
  }, [gameState]);

  const handleReset = useCallback(() => {
    if (initialGrid === null) return;
    setGameState((prev) => {
      if (prev === null) return prev;
      return {
        ...prev,
        grid: cloneGrid(initialGrid),
        startTime: Date.now(),
        elapsedTime: 0,
        isComplete: false,
        moveHistory: [],
      };
    });
    setFeedback(null);
  }, [initialGrid]);

  const handleUndo = useCallback(() => {
    setFeedback(null);
    setGameState((prev) => {
      if (prev === null || prev.moveHistory.length === 0) return prev;

      const lastMove = prev.moveHistory[prev.moveHistory.length - 1];
      const newGrid = prev.grid.map((currentRow, rowIndex) =>
        rowIndex === lastMove.row
          ? currentRow.map((cell, colIndex) =>
              colIndex === lastMove.col
                ? { ...cell, value: lastMove.previousValue }
                : cell
            )
          : currentRow
      );

      return {
        ...prev,
        grid: newGrid,
        isComplete: false,
        moveHistory: prev.moveHistory.slice(0, -1),
      };
    });
  }, []);

  const handleBackToSetup = useCallback(() => {
    setGameState(null);
    setInitialGrid(null);
    setFeedback(null);
    setDismissedAttempt(null);
  }, []);

  if (gameState === null) {
    const displayStatus =
      (status === 'error' || status === 'cancelled') && dismissedAttempt === attempt
        ? 'idle'
        : status;
    const displayError =
      status === 'error' && dismissedAttempt !== attempt ? error : null;

    // T-009: the `.app` root + AccountPanel are returned from BOTH branches
    // in the same element position so React keeps a SINGLE AccountPanel
    // instance across the setup↔game switch (no remount, no duplicate
    // session bootstrap on load). The account area drives its own BFF
    // state and never touches game state/props.
    return (
      <div className="app">
        <AccountPanel />
        <GameSetup
          onStartGame={startNewGame}
          generationStatus={displayStatus}
          generationError={displayError}
          onCancelGeneration={handleCancelGeneration}
          onRetryGeneration={handleRetryGeneration}
        />
      </div>
    );
  }

  const variant = gameState.variant ?? 'classic';
  const variantLabel = variant === 'anti_knight' ? 'Anti-Knight' : 'Classic';
  const instructions = variant === 'anti_knight' ? ANTI_KNIGHT_RULE : CLASSIC_RULE;

  return (
    <div className="app">
      <AccountPanel />
      <header className="app-header">
        <h1>Sudoku GenAI</h1>
        <div className="game-info">
          <span className="info-item">Grid: {gameState.size}×{gameState.size}</span>
          {gameState.difficulty && (
            <span className="info-item">
              Difficulty:{' '}
              {gameState.difficulty.charAt(0).toUpperCase() +
                gameState.difficulty.slice(1)}
            </span>
          )}
          <span className="info-item">Variant: {variantLabel}</span>
          <button type="button" className="back-button" onClick={handleBackToSetup}>
            ← Back
          </button>
        </div>
      </header>

      <main className="app-main">
        {/* Visible, plain-language rule text linked to the grid through
            aria-describedby (REQ-091(6), spec section 16.10.7). */}
        <p className="variant-rule" id="game-instructions">
          {instructions}
        </p>

        <SudokuGrid
          grid={gameState.grid}
          size={gameState.size}
          variant={variant}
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

        {/* Inline live region replacing every former alert dialog (REQ-086).
            Errors use role="alert"; info/completion use role="status". */}
        {feedback !== null &&
          (feedback.tone === 'error' ? (
            <div className="feedback feedback-error" role="alert">
              {feedback.text}
            </div>
          ) : (
            <div
              key={feedback.tone}
              className={`feedback ${feedback.tone === 'success' ? 'feedback-success' : ''}`}
              role="status"
            >
              {feedback.text}
            </div>
          ))}
      </main>
    </div>
  );
}

export default App;
