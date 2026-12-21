// In-memory session state model (REQ-050, REQ-051, REQ-058, REQ-059).
//
// The model is UI-agnostic and pure: every mutation returns a new SessionState
// and never touches React, storage or the network. The canonical puzzle
// snapshot is derived from the fixed clues of the generated puzzle and is kept
// separately from the mutable grid, so reset restores the original puzzle even
// after many moves. Timestamps are only changed by touchSession()/creation;
// mutation helpers stay deterministic.

import {
  Cell,
  CompactMove,
  Difficulty,
  GameState,
  GridSize,
  Move,
  SessionState,
  SessionValidationError,
  TimerStatus,
  Variant,
} from '../types';
import { isSupportedSize, resolveVariantOptions } from '../sudoku/config';
import { isGridValid } from '../sudoku/solverCore';
import { RETAINED_MOVES_LIMIT } from './limits';
import { isCanonicalUuidV4, isIsoTimestamp, isRecord } from './validation';

export type MoveRejectionReason =
  | 'OUT_OF_BOUNDS'
  | 'INVALID_VALUE'
  | 'FIXED_CELL'
  | 'UNCHANGED';

export interface MoveResult {
  state: SessionState;
  applied: boolean;
  reason?: MoveRejectionReason;
}

export interface CreateSessionOptions {
  sessionId: string;
  size: GridSize;
  difficulty?: Difficulty;
  variant?: Variant;
  variantVersion?: number;
  initialGrid: Cell[][];
  elapsedMs?: number;
  timerStatus?: TimerStatus;
  createdAt?: string;
  updatedAt?: string;
  version?: number;
  clientVersion?: string;
  mistakes?: number;
  hintsUsed?: number;
  now?: () => Date;
}

export interface ResetSessionOptions {
  timerStatus?: TimerStatus;
}

function fail(message: string): never {
  throw new SessionValidationError('INVALID_SESSION', message);
}

export function cloneGrid(grid: Cell[][]): Cell[][] {
  return grid.map((row) => row.map((cell) => ({ ...cell })));
}

export function gridToNumbers(grid: Cell[][]): number[][] {
  return grid.map((row) => row.map((cell) => cell.value));
}

// Canonical puzzle snapshot: original clue values only, independent of the
// mutable grid. Non-fixed cells become 0.
export function derivePuzzleSnapshot(grid: Cell[][]): number[][] {
  return grid.map((row) => row.map((cell) => (cell.isFixed ? cell.value : 0)));
}

function cellsFromPuzzle(puzzle: number[][]): Cell[][] {
  return puzzle.map((row, rowIndex) =>
    row.map((value, colIndex) => ({
      value,
      isFixed: value !== 0,
      row: rowIndex,
      col: colIndex,
    }))
  );
}

function validateDifficulty(
  size: GridSize,
  difficulty: Difficulty | undefined
): void {
  if (difficulty === undefined) return;
  if (difficulty !== 'easy' && difficulty !== 'hard') {
    fail(`Invalid difficulty: ${String(difficulty)}`);
  }
  // Difficulty is only meaningful for sizes that expose it (9 and 12).
  if (size === 4 || size === 6) {
    fail(`Difficulty is not supported for grid size ${size}`);
  }
}

function resolveSessionVariant(
  size: GridSize,
  variant: Variant | undefined,
  variantVersion: number | undefined
): { variant: Variant; variantVersion: number } {
  try {
    const resolved = resolveVariantOptions(size, { variant, variantVersion });
    return { variant: resolved.variant, variantVersion: resolved.variantVersion };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unsupported variant';
    throw new SessionValidationError('UNSUPPORTED_VARIANT', message);
  }
}

function validateInitialGrid(grid: unknown, size: GridSize): Cell[][] {
  if (!Array.isArray(grid) || grid.length !== size) {
    fail(`Initial grid must have exactly ${size} rows`);
  }
  for (let row = 0; row < size; row++) {
    const line = grid[row];
    if (!Array.isArray(line) || line.length !== size) {
      fail(`Initial grid row ${row} must have exactly ${size} cells`);
    }
    for (let col = 0; col < size; col++) {
      const cell: unknown = line[col];
      if (!isRecord(cell)) fail(`Initial grid cell (${row}, ${col}) is malformed`);
      const { value, isFixed } = cell;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > size) {
        fail(`Invalid initial value at (${row}, ${col}): ${String(value)}`);
      }
      if (typeof isFixed !== 'boolean') {
        fail(`Initial cell (${row}, ${col}) must declare isFixed`);
      }
      if (isFixed && value === 0) {
        fail(`Fixed clue at (${row}, ${col}) must have a value`);
      }
      if (!isFixed && value !== 0) {
        fail(`Non-fixed initial cell (${row}, ${col}) must be empty`);
      }
    }
  }
  return cloneGrid(grid as Cell[][]);
}

function validateTimestamp(value: unknown, label: string): string {
  if (!isIsoTimestamp(value)) fail(`${label} must be a valid timestamp`);
  return value;
}

function validateElapsed(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    fail('elapsedMs must be a finite non-negative integer');
  }
  return value;
}

function validateTimerStatus(value: unknown): TimerStatus {
  if (value !== 'running' && value !== 'paused' && value !== 'complete') {
    fail(`Invalid timerStatus: ${String(value)}`);
  }
  return value;
}

export function createSessionState(options: CreateSessionOptions): SessionState {
  if (!isCanonicalUuidV4(options.sessionId)) {
    fail('sessionId must be a canonical UUID v4');
  }
  if (!isSupportedSize(options.size)) {
    fail(`Unsupported grid size: ${String(options.size)}`);
  }
  const size = options.size;
  validateDifficulty(size, options.difficulty);
  const { variant, variantVersion } = resolveSessionVariant(
    size,
    options.variant,
    options.variantVersion
  );
  const grid = validateInitialGrid(options.initialGrid, size);
  const puzzle = derivePuzzleSnapshot(grid);

  const now = options.now ?? (() => new Date());
  const timestamp = now().toISOString();
  const createdAt = validateTimestamp(options.createdAt ?? timestamp, 'createdAt');
  const updatedAt = validateTimestamp(options.updatedAt ?? timestamp, 'updatedAt');
  const elapsedMs = validateElapsed(options.elapsedMs ?? 0);
  const timerStatus = validateTimerStatus(options.timerStatus ?? 'running');

  return {
    sessionId: options.sessionId,
    size,
    ...(options.difficulty ? { difficulty: options.difficulty } : {}),
    variant,
    variantVersion,
    puzzle,
    grid,
    elapsedMs,
    timerStatus,
    isComplete: false,
    moves: [],
    movesTruncated: false,
    droppedMoveCount: 0,
    ...(options.mistakes !== undefined ? { mistakes: options.mistakes } : {}),
    ...(options.hintsUsed !== undefined ? { hintsUsed: options.hintsUsed } : {}),
    createdAt,
    updatedAt,
    ...(options.version !== undefined ? { version: options.version } : {}),
    ...(options.clientVersion !== undefined
      ? { clientVersion: options.clientVersion }
      : {}),
  };
}

function computeCompletion(
  grid: Cell[][],
  size: GridSize,
  variant: Variant,
  variantVersion: number
): boolean {
  for (const row of grid) {
    for (const cell of row) {
      if (cell.value === 0) return false;
    }
  }
  return isGridValid(gridToNumbers(grid), size, { variant, variantVersion });
}

export function isSessionComplete(state: SessionState): boolean {
  return computeCompletion(state.grid, state.size, state.variant, state.variantVersion);
}

export function applyMove(
  state: SessionState,
  row: number,
  col: number,
  value: number
): MoveResult {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= state.size || col >= state.size) {
    return { state, applied: false, reason: 'OUT_OF_BOUNDS' };
  }
  if (!Number.isInteger(value) || value < 0 || value > state.size) {
    return { state, applied: false, reason: 'INVALID_VALUE' };
  }

  const target = state.grid[row][col];
  if (target.isFixed) {
    return { state, applied: false, reason: 'FIXED_CELL' };
  }
  if (target.value === value) {
    return { state, applied: false, reason: 'UNCHANGED' };
  }

  const previousValue = target.value;
  const grid = state.grid.map((line, rowIndex) =>
    rowIndex === row
      ? line.map((cell, colIndex) =>
          colIndex === col ? { ...cell, value } : cell
        )
      : [...line]
  );

  const move: CompactMove = [row, col, previousValue, value];
  const combined = [...state.moves, move];
  const overflow = Math.max(0, combined.length - RETAINED_MOVES_LIMIT);
  const moves = overflow > 0 ? combined.slice(overflow) : combined;

  const next: SessionState = {
    ...state,
    grid,
    moves,
    movesTruncated: state.movesTruncated || overflow > 0,
    droppedMoveCount: state.droppedMoveCount + overflow,
    isComplete: computeCompletion(grid, state.size, state.variant, state.variantVersion),
  };

  return { state: next, applied: true };
}

export function undoMove(state: SessionState): SessionState {
  if (state.moves.length === 0) return state;

  const last = state.moves[state.moves.length - 1];
  const [row, col, previousValue] = last;
  const grid = state.grid.map((line, rowIndex) =>
    rowIndex === row
      ? line.map((cell, colIndex) =>
          colIndex === col ? { ...cell, value: previousValue } : cell
        )
      : [...line]
  );

  return {
    ...state,
    grid,
    moves: state.moves.slice(0, -1),
    isComplete: computeCompletion(grid, state.size, state.variant, state.variantVersion),
  };
}

export function resetSession(
  state: SessionState,
  options?: ResetSessionOptions
): SessionState {
  const grid = cellsFromPuzzle(state.puzzle);
  return {
    ...state,
    grid,
    elapsedMs: 0,
    timerStatus: options?.timerStatus ?? 'running',
    isComplete: false,
    moves: [],
    movesTruncated: false,
    droppedMoveCount: 0,
  };
}

export function touchSession(
  state: SessionState,
  now: () => Date = () => new Date()
): SessionState {
  return { ...state, updatedAt: now().toISOString() };
}

export function toCompactMove(move: Move): CompactMove {
  return [move.row, move.col, move.previousValue, move.newValue];
}

export function fromCompactMove(move: CompactMove): Move {
  return {
    row: move[0],
    col: move[1],
    previousValue: move[2],
    newValue: move[3],
  };
}

// Adapter preserving the existing GameState shape used by components.
// `startTime` is not meaningful in an elapsed-based model; elapsedTime is the
// authoritative value (whole seconds).
export function toGameState(state: SessionState): GameState {
  return {
    grid: cloneGrid(state.grid),
    size: state.size,
    difficulty: state.difficulty,
    variant: state.variant,
    variantVersion: state.variantVersion,
    startTime: 0,
    elapsedTime: Math.floor(state.elapsedMs / 1000),
    isComplete: state.isComplete,
    moveHistory: state.moves.map(fromCompactMove),
  };
}
