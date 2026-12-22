import { useState, useEffect, useCallback, useRef } from 'react';
import { GameSetup, ANTI_KNIGHT_RULE, CLASSIC_RULE } from './components/GameSetup';
import { AccountPanel } from './components/AccountPanel';
import { SudokuGrid } from './components/SudokuGrid';
import { GameControls } from './components/GameControls';
import { SessionList } from './components/SessionList';
import { SaveExitButton } from './components/SaveExitButton';
import { GuestDraftMigrationGate } from './components/GuestDraftMigration';
import { ProgressView } from './components/ProgressView';
import { isGridValid } from './sudokuSolver';
import { GameState, GridSize, Difficulty, Cell, Variant, Move, SessionState } from './types';
import { usePuzzleGeneration } from './hooks/usePuzzleGeneration';
import type { WorkerLike } from './hooks/puzzleGenerationController';
import { messageForCode } from './api/errors';
import { createSessionSync, newClientSessionId } from './persistence/sessionSync';
import type { SessionSync } from './persistence/sessionSync';
import { useSessionSync, useSessions } from './persistence/useSessions';
import type { SessionItem } from './persistence/useSessions';
import { clearGuestDraft } from './persistence/guestDraft';
import { sessionStateFromGame, toResumedGameState } from './persistence/resume';
import { isSignedInNow, useAuthPresence } from './persistence/authBridge';
import './App.css';

// Test seam: jsdom has no Web Worker, so tests inject a fake worker factory
// (and a deterministic request-id factory) through these optional props.
export interface AppProps {
  workerFactory?: () => WorkerLike;
  createRequestId?: () => string;
  /** Test seam for the autosave debounce (engine clamps to the ≤10s bound). */
  autosaveDebounceMs?: number;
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

// The reset baseline for a resumed game: the stored puzzle (fixed cells),
// with every editable cell emptied. Falls back to the resumed grid's own
// fixed cells when a payload carries no separate puzzle matrix.
function initialGridFromSession(session: SessionState): Cell[][] {
  const size = session.grid.length;
  const puzzle =
    Array.isArray(session.puzzle) && session.puzzle.length === size
      ? session.puzzle
      : session.grid.map((row) => row.map((cell) => (cell.isFixed ? cell.value : 0)));
  return puzzle.map((row, r) =>
    row.map((value, c) => ({
      value,
      isFixed: value !== 0,
      row: r,
      col: c,
    }))
  );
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

/** Seed the persistence SessionState for a freshly generated puzzle (REQ-050). */
function sessionFromGenerated(
  grid: Cell[][],
  size: GridSize,
  difficulty: Difficulty | undefined,
  variant: Variant,
  variantVersion: number
): SessionState {
  const nowIso = new Date().toISOString();
  return {
    sessionId: newClientSessionId(),
    size,
    // Difficulty only applies to 9×9/12×12 (4×4/6×6 are always trivially easy).
    ...(difficulty !== undefined && (size === 9 || size === 12) ? { difficulty } : {}),
    variant,
    variantVersion,
    puzzle: toNumberGrid(grid),
    grid: cloneGrid(grid),
    elapsedMs: 0,
    timerStatus: 'running',
    isComplete: false,
    moves: [],
    movesTruncated: false,
    droppedMoveCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Saved-games list for the setup screen (REQ-053/057). Mounted only once the
 * single T-009 auth bootstrap has resolved (authBridge), so guest screens run
 * zero `/api/v1/*` traffic and add no live regions while auth is pending.
 */
function SetupSessions(props: {
  sync: SessionSync;
  onAdopt: (session: SessionState, version: number | null) => void;
  onNotice: (message: string | null) => void;
  /** Bumped by the App after a guest-draft import so the list refreshes. */
  refreshToken?: number;
}) {
  const { sync, onAdopt, onNotice, refreshToken } = props;
  const { authPresent } = useAuthPresence();
  const sessions = useSessions({ sync, isSignedIn: isSignedInNow });
  const reloadedRef = useRef(false);
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    if (authPresent && !reloadedRef.current) {
      reloadedRef.current = true;
      void sessions.reload();
    }
  }, [authPresent, sessions]);

  useEffect(() => {
    if (
      refreshToken !== undefined &&
      refreshToken > 0 &&
      lastRefreshRef.current !== refreshToken
    ) {
      lastRefreshRef.current = refreshToken;
      void sessions.reload();
    }
  }, [refreshToken, sessions]);

  if (!authPresent && sessions.items.length === 0) return null;

  return (
    <SessionList
      items={sessions.items}
      loading={sessions.loading}
      error={sessions.error}
      onResume={(item: SessionItem) => {
        void (async () => {
          const result = await sessions.resume(item);
          if (!result.ok) {
            onNotice(messageForCode(result.code));
            return;
          }
          onNotice(null);
          onAdopt(result.session, result.version);
        })();
      }}
      onDelete={async (item: SessionItem) => {
        const result = await sessions.remove(item);
        void sessions.reload();
        return result;
      }}
      onRetrySync={() => void sessions.retrySync()}
      onReload={() => void sessions.reload()}
    />
  );
}

/** Sync badge + "Save & exit" + conflict controls for the in-game screen. */
function GameSyncBar(props: {
  sync: SessionSync;
  onSaveExit: () => void | Promise<void>;
  onResolveConflict: (choice: 'overwrite' | 'server') => void | Promise<void>;
}) {
  const { snapshot } = useSessionSync(props.sync);
  return (
    <SaveExitButton
      snapshot={snapshot}
      onSaveExit={props.onSaveExit}
      onResolveConflict={props.onResolveConflict}
    />
  );
}

function App({ workerFactory, createRequestId, autosaveDebounceMs }: AppProps) {
  const generation = usePuzzleGeneration({ workerFactory, createRequestId });
  const { status, puzzle, metadata, requestId, error, attempt, generate, cancel, retry } =
    generation;

  const [gameState, setGameState] = useState<GameState | null>(null);
  const [initialGrid, setInitialGrid] = useState<Cell[][] | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [dismissedAttempt, setDismissedAttempt] = useState<number | null>(null);
  const [setupNotice, setSetupNotice] = useState<string | null>(null);
  // Bumped once per successful guest-draft import (T-013) so the saved-games
  // list re-reads the server after the imported session is created.
  const [migrationEpoch, setMigrationEpoch] = useState(0);
  const handleMigrationImported = useCallback(() => {
    setMigrationEpoch((n) => n + 1);
  }, []);
  const processedRequestRef = useRef<string | null>(null);

  // --- Persistence wiring (T-011) --------------------------------------
  // ONE sync engine per app instance, created on mount (StrictMode-safe:
  // the disposed clone is replaced before any gameplay can reach it). All
  // engine access is guarded on refs so every call is a no-op while signed
  // out with no active game or before the engine exists. The engine reads
  // auth presence from the T-009 bootstrap's in-memory CSRF token instead
  // of running a second session request.
  const [engine, setEngine] = useState<SessionSync | null>(null);
  const engineRef = useRef<SessionSync | null>(null);
  useEffect(() => {
    const sync = createSessionSync({
      isSignedIn: isSignedInNow,
      ...(autosaveDebounceMs !== undefined ? { debounceMs: autosaveDebounceMs } : {}),
    });
    engineRef.current = sync;
    setEngine(sync);
    return () => {
      if (engineRef.current === sync) engineRef.current = null;
      sync.dispose();
    };
  }, [autosaveDebounceMs]);

  // Tracked base for the active game: the SessionState the engine saves on
  // (puzzle + metadata fixed; live grid/moves replayed via
  // sessionStateFromGame). `lastNotifyRef` suppresses duplicate engine
  // calls: timer ticks rebuild `gameState` but keep the `moveHistory` array
  // identity, so autosave only re-arms after a real move/completion change.
  const sessionBaseRef = useRef<SessionState | null>(null);
  const lastNotifyRef = useRef<{ moves: Move[]; complete: boolean } | null>(null);
  const gameStateRef = useRef<GameState | null>(null);
  gameStateRef.current = gameState;

  // Notify the engine about committed moves; flush once on completion so the
  // server can re-verify the finish (REQ-052/088).
  useEffect(() => {
    const sync = engineRef.current;
    const base = sessionBaseRef.current;
    if (sync === null || base === null || gameState === null) return;
    const last = lastNotifyRef.current;
    const movesChanged = last === null || last.moves !== gameState.moveHistory;
    const completeChanged = last === null || last.complete !== gameState.isComplete;
    if (!movesChanged && !completeChanged) return;
    lastNotifyRef.current = { moves: gameState.moveHistory, complete: gameState.isComplete };
    const session = sessionStateFromGame(base, gameState);
    sync.notifyMove(session);
    if (gameState.isComplete && !last?.complete) {
      void sync.flushNow(session);
    }
  }, [gameState]);

  /** Adopt a persisted/refreshed session as the active game (REQ-051/057). */
  const adoptSession = useCallback((session: SessionState, version: number | null) => {
    const game = toResumedGameState(session);
    sessionBaseRef.current = session;
    lastNotifyRef.current = { moves: game.moveHistory, complete: game.isComplete };
    engineRef.current?.begin(session, version);
    setGameState(game);
    setInitialGrid(initialGridFromSession(session));
    setFeedback(null);
    setDismissedAttempt(null);
    setSetupNotice(null);
  }, []);

  // Leave the active game. `flush` asks the engine for an immediate save;
  // the detach is guarded so a newer session (started before the flush
  // resolved) is never torn down by this navigation.
  const leaveGame = useCallback((opts: { flush: boolean; clearDraft: boolean }) => {
    const sync = engineRef.current;
    const base = sessionBaseRef.current;
    const game = gameStateRef.current;
    let trackedId: string | null = null;
    if (sync !== null && base !== null && game !== null) {
      trackedId = base.sessionId ?? sync.getSnapshot().sessionId;
      if (opts.flush) {
        const session = sessionStateFromGame(base, game);
        void sync.flushNow(session).finally(() => {
          const current = engineRef.current;
          if (current !== null && current.getSnapshot().sessionId === trackedId) {
            current.end();
          }
        });
      } else {
        sync.end();
      }
    }
    if (opts.clearDraft) clearGuestDraft();
    sessionBaseRef.current = null;
    lastNotifyRef.current = null;
    setGameState(null);
    setInitialGrid(null);
    setFeedback(null);
    setDismissedAttempt(null);
  }, []);

  // "Save & exit" (REQ-052): flush the latest move to the server first, then
  // detach. The guest draft is the durable copy while signed out or while the
  // save could not reach the server, so it is only cleared when the flush was
  // actually stored server-side — progress is never silently discarded.
  const handleSaveExit = useCallback(async () => {
    const sync = engineRef.current;
    const base = sessionBaseRef.current;
    const game = gameStateRef.current;
    if (sync !== null && base !== null && game !== null) {
      const session = sessionStateFromGame(base, game);
      let storedOnServer = false;
      try {
        const outcome = await sync.flushNow(session);
        storedOnServer = outcome.ok && outcome.status === 'synced';
      } catch {
        storedOnServer = false;
      }
      sync.end();
      if (storedOnServer) clearGuestDraft();
    } else if (sync !== null) {
      sync.end();
    }
    sessionBaseRef.current = null;
    lastNotifyRef.current = null;
    setGameState(null);
    setInitialGrid(null);
    setFeedback(null);
    setDismissedAttempt(null);
  }, []);

  // Deterministic 409 resolution (REQ-057): "Use the saved version" swaps the
  // server copy into the active game WITHOUT re-running begin() (that would
  // reset the tracked serverVersion the engine just reconciled).
  const handleResolveConflict = useCallback(async (choice: 'overwrite' | 'server') => {
    const sync = engineRef.current;
    if (sync === null) return;
    const result = await sync.resolveConflict(choice);
    if (result.ok && result.kind === 'used-server') {
      const session: SessionState = {
        ...result.session,
        sessionId: result.session.sessionId ?? sync.getSnapshot().sessionId ?? undefined,
      };
      const game = toResumedGameState(session);
      sessionBaseRef.current = session;
      lastNotifyRef.current = { moves: game.moveHistory, complete: game.isComplete };
      setGameState(game);
      setInitialGrid(initialGridFromSession(session));
      setFeedback(null);
    }
  }, []);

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

    const session = sessionFromGenerated(
      puzzle,
      metadata.size,
      metadata.difficulty,
      metadata.variant,
      metadata.variantVersion
    );
    const game: GameState = {
      grid: cloneGrid(puzzle),
      size: metadata.size,
      difficulty: metadata.difficulty,
      variant: metadata.variant,
      variantVersion: metadata.variantVersion,
      startTime: Date.now(),
      elapsedTime: 0,
      isComplete: false,
      moveHistory: [],
    };
    // Track the fresh session; suppress an autosave until the first real
    // move so an untouched puzzle never hits the network.
    sessionBaseRef.current = session;
    lastNotifyRef.current = { moves: game.moveHistory, complete: false };
    engineRef.current?.begin(session, null);

    setGameState(game);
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

  // Leaving via "← Back" / "New Game" flushes the current progress but keeps
  // the guest draft as the crash-recovery copy (REQ-046/050).
  const handleBackToSetup = useCallback(() => {
    leaveGame({ flush: true, clearDraft: false });
  }, [leaveGame]);

  // --- Progress view refresh (T-015/REQ-054) ------------------------------
  // Bump exactly on the in-progress → complete transition. Timer ticks
  // rebuild `gameState` every second and moves change it constantly, so only
  // the completion FLAG flips drive a refetch (REQ-090 rate safety). The
  // server owns the progress numbers; the view simply re-reads the API.
  const [progressEpoch, setProgressEpoch] = useState(0);
  const completedEpochRef = useRef(false);
  useEffect(() => {
    const complete = gameState !== null && gameState.isComplete;
    if (complete === completedEpochRef.current) return;
    completedEpochRef.current = complete;
    if (complete) setProgressEpoch((n) => n + 1);
  }, [gameState]);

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
        {/* Same element index in both branches → one persistent gate instance
            (survives setup↔game switches, like AccountPanel above). */}
        <GuestDraftMigrationGate onImported={handleMigrationImported} />
        {/* T-015: signed-in progress dashboard (REQ-054/086). Same element
            index in both branches keeps ONE instance across setup↔game, and
            it renders nothing (zero network) while signed out. */}
        <ProgressView refreshToken={progressEpoch} />
        <GameSetup
          onStartGame={startNewGame}
          generationStatus={displayStatus}
          generationError={displayError}
          onCancelGeneration={handleCancelGeneration}
          onRetryGeneration={handleRetryGeneration}
        />
        {setupNotice !== null ? (
          <p className="setup-notice" role="status">
            {setupNotice}
          </p>
        ) : null}
        {engine !== null ? (
          <SetupSessions
            sync={engine}
            onAdopt={adoptSession}
            onNotice={setSetupNotice}
            refreshToken={migrationEpoch}
          />
        ) : null}
      </div>
    );
  }

  const variant = gameState.variant ?? 'classic';
  const variantLabel = variant === 'anti_knight' ? 'Anti-Knight' : 'Classic';
  const instructions = variant === 'anti_knight' ? ANTI_KNIGHT_RULE : CLASSIC_RULE;

  return (
    <div className="app">
      <AccountPanel />
      {/* See setup branch: identical index keeps the gate instance alive. */}
      <GuestDraftMigrationGate onImported={handleMigrationImported} />
      {/* T-015: same instance/index as the setup branch — navigating into a
          game never remounts or refetches the progress data. */}
      <ProgressView refreshToken={progressEpoch} />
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

        {engine !== null ? (
          <GameSyncBar
            sync={engine}
            onSaveExit={handleSaveExit}
            onResolveConflict={handleResolveConflict}
          />
        ) : null}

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
