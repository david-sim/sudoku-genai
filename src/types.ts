export type GridSize = 4 | 6 | 9 | 12;
export type Difficulty = 'easy' | 'hard';

// Rule-changing variants (REQ-091). Classic is the default; Anti-Knight is
// supported for 9x9 and 12x12 only (see src/sudoku/config.ts).
export type Variant = 'classic' | 'anti_knight';

export interface Cell {
  value: number;
  isFixed: boolean;
  row: number;
  col: number;
}

export interface Move {
  row: number;
  col: number;
  previousValue: number;
  newValue: number;
}

export interface GameState {
  grid: Cell[][];
  size: GridSize;
  difficulty?: Difficulty;
  variant?: Variant;
  variantVersion?: number;
  startTime: number;
  elapsedTime: number;
  isComplete: boolean;
  moveHistory: Move[];
}

export interface SudokuConfig {
  size: GridSize;
  difficulty?: Difficulty;
  variant?: Variant;
  variantVersion?: number;
}

// ---------------------------------------------------------------------------
// State / timer / session schema (T-013, spec sections 16.4.4/16.4.5,
// 16.10.7 and 16.10.8). All additions are additive: existing required
// GameState fields keep their meaning and the adapters in src/state/session.ts
// convert to/from GameState.
// ---------------------------------------------------------------------------

// Persisted timer state. "complete" is the spec's stopped state for a finished
// game; the timer model exposes stopTimer() which sets it.
export type TimerStatus = 'running' | 'paused' | 'complete';

// Saved-session schema versions. Version 1 has no variant metadata; version 2
// adds `variant` + `variantVersion` (classic is the default).
export type SessionSchemaVersion = 1 | 2;

// Compact move encoding: [row, col, previousValue, newValue]. Values are
// integers in 0..size (0 = empty).
export type CompactMove = [
  row: number,
  col: number,
  previousValue: number,
  newValue: number
];

// Structured session validation failures. Messages are safe for display and
// never contain stack traces or user secrets.
export type SessionErrorCode =
  | 'INVALID_SESSION'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'UNSUPPORTED_VARIANT'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_MOVE_HISTORY';

export class SessionValidationError extends Error {
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = 'SessionValidationError';
    this.code = code;
  }
}

// Schema v1 saved-session record (spec section 16.4.4). No variant fields.
export interface SavedSessionV1 {
  schemaVersion: 1;
  sessionId: string;
  size: GridSize;
  difficulty?: Difficulty;
  puzzle: number[][];
  grid: number[][];
  elapsedMs: number;
  timerStatus: TimerStatus;
  isComplete: boolean;
  moves: CompactMove[];
  mistakes?: number;
  hintsUsed?: number;
  createdAt: string;
  updatedAt: string;
  clientVersion?: string;
}

// Schema v2 saved-session record: v1 plus explicit variant metadata and an
// observable move-retention marker.
export interface SavedSessionV2 {
  schemaVersion: 2;
  sessionId: string;
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
  puzzle: number[][];
  grid: number[][];
  elapsedMs: number;
  timerStatus: TimerStatus;
  isComplete: boolean;
  moves: CompactMove[];
  movesTruncated?: boolean;
  droppedMoveCount?: number;
  mistakes?: number;
  hintsUsed?: number;
  createdAt: string;
  updatedAt: string;
  clientVersion?: string;
  version?: number;
}

// Guest draft schema v2 (local, pre-account). No sessionId/version because the
// account session UUID is created on import (REQ-046).
export interface GuestDraftV2 {
  schemaVersion: 2;
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
  puzzle: number[][];
  grid: number[][];
  elapsedMs: number;
  timerStatus: TimerStatus;
  isComplete: boolean;
  moves: CompactMove[];
  movesTruncated?: boolean;
  droppedMoveCount?: number;
  mistakes?: number;
  hintsUsed?: number;
  createdAt?: string;
  updatedAt: string;
  clientVersion?: string;
}

// In-memory session model (UI-agnostic, pure). The canonical puzzle snapshot
// is kept separately from the mutable grid so the original clues survive
// undo/reset. `sessionId` is absent for guest drafts until import.
export interface SessionState {
  sessionId?: string;
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
  puzzle: number[][];
  grid: Cell[][];
  elapsedMs: number;
  timerStatus: TimerStatus;
  isComplete: boolean;
  moves: CompactMove[];
  movesTruncated: boolean;
  droppedMoveCount: number;
  mistakes?: number;
  hintsUsed?: number;
  createdAt?: string;
  updatedAt: string;
  version?: number;
  clientVersion?: string;
}
