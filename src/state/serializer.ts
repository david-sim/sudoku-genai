// Session serializer / validator (T-013, spec sections 16.4.3-16.4.5 and
// 16.10.7). Pure module: no storage, network or React.
//
// Validation is allowlist-based and fail-closed:
// - malformed / non-object input, wrong dimensions, out-of-range values,
//   unsupported sizes, invalid difficulty, invalid timerStatus, bad timestamps,
//   bad session UUIDs and puzzle/grid clue mismatches -> INVALID_SESSION
// - unknown schema versions -> UNSUPPORTED_SCHEMA_VERSION (never reinterpreted)
// - unknown variants, variantVersion != 1, anti_knight for 4/6 -> UNSUPPORTED_VARIANT
// - move history shape/count problems -> INVALID_MOVE_HISTORY
// - serialized JSON over 65,536 bytes -> PAYLOAD_TOO_LARGE
//
// Schema v1 records are read as classic / variantVersion 1, migrated in memory
// and always written back as schema v2 on the next serializeSession().

import {
  CompactMove,
  Difficulty,
  GuestDraftV2,
  SavedSessionV2,
  SessionErrorCode,
  SessionSchemaVersion,
  SessionState,
  SessionValidationError,
  TimerStatus,
  Variant,
} from '../types';
import { isAntiKnightSupportedSize, isSupportedSize } from '../sudoku/config';
import { gridToNumbers } from './session';
import {
  CURRENT_SESSION_SCHEMA_VERSION,
  MAX_CLIENT_VERSION_LENGTH,
  MAX_SESSION_MOVES,
  MAX_SESSION_PAYLOAD_BYTES,
  RETAINED_MOVES_LIMIT,
} from './limits';
import {
  isCanonicalUuidV4,
  isIsoTimestamp,
  isNonNegativeInteger,
  isPlainInteger,
  isRecord,
} from './validation';

export type SessionDeserializeResult =
  | { ok: true; session: SessionState; migratedFrom: SessionSchemaVersion }
  | { ok: false; error: SessionValidationError };

export type GuestDraftDeserializeResult =
  | { ok: true; session: SessionState; migratedFrom: 2 }
  | { ok: false; error: SessionValidationError };

function fail(code: SessionErrorCode, message: string): never {
  throw new SessionValidationError(code, message);
}

// ---------------------------------------------------------------------------
// Payload measurement (UTF-8 bytes of the serialized JSON, matching the 64 KB
// server cap). Implemented manually to avoid relying on TextEncoder/Buffer in
// the test environment.
// ---------------------------------------------------------------------------
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair encodes to 4 bytes; skip the low surrogate.
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function measurePayloadBytes(value: unknown): number {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    fail('INVALID_SESSION', 'Session payload is not serializable');
  }
  if (typeof json !== 'string') {
    fail('INVALID_SESSION', 'Session payload is not serializable');
  }
  return utf8ByteLength(json);
}

function coerceInput(input: unknown): unknown {
  if (typeof input !== 'string') return input;
  if (utf8ByteLength(input) > MAX_SESSION_PAYLOAD_BYTES) {
    fail('PAYLOAD_TOO_LARGE', 'Session payload exceeds 65,536 bytes');
  }
  try {
    return JSON.parse(input) as unknown;
  } catch {
    fail('INVALID_SESSION', 'Session payload is not valid JSON');
  }
}

// ---------------------------------------------------------------------------
// Field validators
// ---------------------------------------------------------------------------
function validateNumberGrid(
  value: unknown,
  size: number,
  label: string
): number[][] {
  if (!Array.isArray(value) || value.length !== size) {
    fail('INVALID_SESSION', `${label} must have exactly ${size} rows`);
  }
  const result: number[][] = [];
  for (let row = 0; row < size; row++) {
    const line: unknown = value[row];
    if (!Array.isArray(line) || line.length !== size) {
      fail('INVALID_SESSION', `${label} row ${row} must have exactly ${size} cells`);
    }
    const copy: number[] = [];
    for (let col = 0; col < size; col++) {
      const cell: unknown = line[col];
      if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell > size) {
        fail('INVALID_SESSION', `Invalid ${label} value at (${row}, ${col})`);
      }
      copy.push(cell);
    }
    result.push(copy);
  }
  return result;
}

function validateClues(puzzle: number[][], grid: number[][]): void {
  for (let row = 0; row < puzzle.length; row++) {
    for (let col = 0; col < puzzle.length; col++) {
      if (puzzle[row][col] !== 0 && grid[row][col] !== puzzle[row][col]) {
        fail(
          'INVALID_SESSION',
          `Puzzle clue at (${row}, ${col}) is not preserved in the current grid`
        );
      }
    }
  }
}

function validateMoves(value: unknown, size: number): CompactMove[] {
  if (!Array.isArray(value)) {
    fail('INVALID_MOVE_HISTORY', 'moves must be an array');
  }
  if (value.length > MAX_SESSION_MOVES) {
    fail('INVALID_MOVE_HISTORY', `Move history exceeds ${MAX_SESSION_MOVES} entries`);
  }
  const moves: CompactMove[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry: unknown = value[index];
    if (!Array.isArray(entry) || entry.length !== 4) {
      fail('INVALID_MOVE_HISTORY', `Move ${index} must be a 4-tuple`);
    }
    const [row, col, previousValue, newValue] = entry as unknown[];
    if (!isPlainInteger(row) || row < 0 || row >= size) {
      fail('INVALID_MOVE_HISTORY', `Move ${index} has an out-of-range row`);
    }
    if (!isPlainInteger(col) || col < 0 || col >= size) {
      fail('INVALID_MOVE_HISTORY', `Move ${index} has an out-of-range column`);
    }
    if (!isPlainInteger(previousValue) || previousValue < 0 || previousValue > size) {
      fail('INVALID_MOVE_HISTORY', `Move ${index} has an invalid previous value`);
    }
    if (!isPlainInteger(newValue) || newValue < 0 || newValue > size) {
      fail('INVALID_MOVE_HISTORY', `Move ${index} has an invalid new value`);
    }
    moves.push([row, col, previousValue, newValue]);
  }
  return moves;
}

function validateDifficultyField(
  value: unknown,
  size: number
): Difficulty | undefined {
  if (value === undefined || value === null) return undefined;
  if (value !== 'easy' && value !== 'hard') {
    fail('INVALID_SESSION', `Invalid difficulty: ${String(value)}`);
  }
  if (size === 4 || size === 6) {
    fail('INVALID_SESSION', `Difficulty is not supported for grid size ${size}`);
  }
  return value;
}

function validateVariantFields(
  size: number,
  variant: unknown,
  variantVersion: unknown
): { variant: Variant; variantVersion: number } {
  if (variant !== 'classic' && variant !== 'anti_knight') {
    fail('UNSUPPORTED_VARIANT', `Unsupported variant: ${String(variant)}`);
  }
  if (variantVersion !== 1) {
    fail(
      'UNSUPPORTED_VARIANT',
      `Unsupported variant version: ${String(variantVersion)}`
    );
  }
  if (variant === 'anti_knight' && !isAntiKnightSupportedSize(size as 4 | 6 | 9 | 12)) {
    fail('UNSUPPORTED_VARIANT', `Anti-Knight is not supported for grid size ${size}`);
  }
  return { variant, variantVersion };
}

function validateElapsedField(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isInteger(value)
  ) {
    fail('INVALID_SESSION', 'elapsedMs must be a finite non-negative integer');
  }
  return value;
}

function validateTimerStatusField(value: unknown): TimerStatus {
  if (value !== 'running' && value !== 'paused' && value !== 'complete') {
    fail('INVALID_SESSION', `Invalid timerStatus: ${String(value)}`);
  }
  return value;
}

function validateBooleanField(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail('INVALID_SESSION', `${label} must be a boolean`);
  return value;
}

function validateOptionalCount(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (!isNonNegativeInteger(value)) {
    fail('INVALID_SESSION', `${label} must be a non-negative integer`);
  }
  return value;
}

function validateOptionalVersion(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!isPlainInteger(value) || value < 1) {
    fail('INVALID_SESSION', 'version must be a positive integer');
  }
  return value;
}

function validateOptionalClientVersion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > MAX_CLIENT_VERSION_LENGTH) {
    fail('INVALID_SESSION', 'clientVersion is invalid');
  }
  return value;
}

function validateTimestampField(value: unknown, label: string): string {
  if (!isIsoTimestamp(value)) fail('INVALID_SESSION', `${label} must be a valid timestamp`);
  return value;
}

function validateTruncation(
  truncatedValue: unknown,
  droppedValue: unknown
): { movesTruncated: boolean; droppedMoveCount: number } {
  if (truncatedValue !== undefined && typeof truncatedValue !== 'boolean') {
    fail('INVALID_SESSION', 'movesTruncated must be a boolean');
  }
  if (droppedValue !== undefined && !isNonNegativeInteger(droppedValue)) {
    fail('INVALID_SESSION', 'droppedMoveCount must be a non-negative integer');
  }
  const movesTruncated = truncatedValue === true;
  const droppedMoveCount = droppedValue === undefined ? 0 : (droppedValue as number);
  if (movesTruncated && droppedMoveCount <= 0) {
    fail('INVALID_SESSION', 'Truncated move history must report droppedMoveCount');
  }
  if (!movesTruncated && droppedMoveCount > 0) {
    fail('INVALID_SESSION', 'droppedMoveCount requires movesTruncated');
  }
  return { movesTruncated, droppedMoveCount };
}

// ---------------------------------------------------------------------------
// Saved-session validation (v1 -> v2 migration)
// ---------------------------------------------------------------------------
interface ValidatedSavedRecord {
  record: SavedSessionV2;
  migratedFrom: SessionSchemaVersion;
}

function validateSavedRecord(input: unknown): ValidatedSavedRecord {
  const raw = coerceInput(input);
  const rawBytes = measurePayloadBytes(raw);

  if (!isRecord(raw)) {
    fail('INVALID_SESSION', 'Session must be an object');
  }

  const schemaVersion: unknown = raw.schemaVersion;
  if (!isPlainInteger(schemaVersion)) {
    fail('INVALID_SESSION', 'schemaVersion must be an integer');
  }
  if (schemaVersion !== 1 && schemaVersion !== 2) {
    fail('UNSUPPORTED_SCHEMA_VERSION', `Unsupported schema version: ${String(schemaVersion)}`);
  }

  // Cheap move-count guard before any per-move work or payload traversal.
  if (Array.isArray(raw.moves) && raw.moves.length > MAX_SESSION_MOVES) {
    fail('INVALID_MOVE_HISTORY', `Move history exceeds ${MAX_SESSION_MOVES} entries`);
  }
  if (rawBytes > MAX_SESSION_PAYLOAD_BYTES) {
    fail('PAYLOAD_TOO_LARGE', 'Session payload exceeds 65,536 bytes');
  }

  const size: unknown = raw.size;
  if (!isSupportedSize(size)) {
    fail('INVALID_SESSION', `Unsupported grid size: ${String(size)}`);
  }

  const difficulty = validateDifficultyField(raw.difficulty, size);

  let variant: Variant;
  let variantVersion: number;
  if (schemaVersion === 1) {
    if (raw.variant !== undefined && raw.variant !== 'classic') {
      fail('UNSUPPORTED_VARIANT', 'Schema version 1 records cannot declare a non-classic variant');
    }
    variant = 'classic';
    variantVersion = 1;
  } else {
    const resolved = validateVariantFields(size, raw.variant, raw.variantVersion);
    variant = resolved.variant;
    variantVersion = resolved.variantVersion;
  }

  if (!isCanonicalUuidV4(raw.sessionId)) {
    fail('INVALID_SESSION', 'sessionId must be a canonical UUID v4');
  }
  const sessionId = raw.sessionId;

  const puzzle = validateNumberGrid(raw.puzzle, size, 'puzzle');
  const grid = validateNumberGrid(raw.grid, size, 'grid');
  validateClues(puzzle, grid);

  const elapsedMs = validateElapsedField(raw.elapsedMs);
  const timerStatus = validateTimerStatusField(raw.timerStatus);
  const isComplete = validateBooleanField(raw.isComplete, 'isComplete');
  if (isComplete) {
    for (const row of grid) {
      for (const value of row) {
        if (value === 0) fail('INVALID_SESSION', 'A completed session must have a full grid');
      }
    }
  }

  const moves = validateMoves(raw.moves, size);
  const mistakes = validateOptionalCount(raw.mistakes, 'mistakes');
  const hintsUsed = validateOptionalCount(raw.hintsUsed, 'hintsUsed');
  const version = validateOptionalVersion(raw.version);
  const clientVersion = validateOptionalClientVersion(raw.clientVersion);
  const createdAt = validateTimestampField(raw.createdAt, 'createdAt');
  const updatedAt = validateTimestampField(raw.updatedAt, 'updatedAt');

  let movesTruncated = false;
  let droppedMoveCount = 0;
  if (schemaVersion === 2) {
    const truncation = validateTruncation(raw.movesTruncated, raw.droppedMoveCount);
    movesTruncated = truncation.movesTruncated;
    droppedMoveCount = truncation.droppedMoveCount;
  }

  const record: SavedSessionV2 = {
    schemaVersion: CURRENT_SESSION_SCHEMA_VERSION,
    sessionId,
    size,
    ...(difficulty ? { difficulty } : {}),
    variant,
    variantVersion,
    puzzle,
    grid,
    elapsedMs,
    timerStatus,
    isComplete,
    moves,
    ...(movesTruncated ? { movesTruncated: true, droppedMoveCount } : {}),
    ...(mistakes !== undefined ? { mistakes } : {}),
    ...(hintsUsed !== undefined ? { hintsUsed } : {}),
    createdAt,
    updatedAt,
    ...(clientVersion !== undefined ? { clientVersion } : {}),
    ...(version !== undefined ? { version } : {}),
  };

  if (measurePayloadBytes(record) > MAX_SESSION_PAYLOAD_BYTES) {
    fail('PAYLOAD_TOO_LARGE', 'Session payload exceeds 65,536 bytes');
  }

  return { record, migratedFrom: schemaVersion };
}

// ---------------------------------------------------------------------------
// Guest-draft validation (schema v2 only)
// ---------------------------------------------------------------------------
interface ValidatedGuestDraft {
  record: GuestDraftV2;
}

function validateGuestDraftRecord(input: unknown): ValidatedGuestDraft {
  const raw = coerceInput(input);
  const rawBytes = measurePayloadBytes(raw);

  if (!isRecord(raw)) {
    fail('INVALID_SESSION', 'Guest draft must be an object');
  }

  const schemaVersion: unknown = raw.schemaVersion;
  if (!isPlainInteger(schemaVersion)) {
    fail('INVALID_SESSION', 'schemaVersion must be an integer');
  }
  if (schemaVersion !== 2) {
    fail('UNSUPPORTED_SCHEMA_VERSION', `Unsupported guest draft schema version: ${String(schemaVersion)}`);
  }

  if (Array.isArray(raw.moves) && raw.moves.length > MAX_SESSION_MOVES) {
    fail('INVALID_MOVE_HISTORY', `Move history exceeds ${MAX_SESSION_MOVES} entries`);
  }
  if (rawBytes > MAX_SESSION_PAYLOAD_BYTES) {
    fail('PAYLOAD_TOO_LARGE', 'Guest draft payload exceeds 65,536 bytes');
  }

  const size: unknown = raw.size;
  if (!isSupportedSize(size)) {
    fail('INVALID_SESSION', `Unsupported grid size: ${String(size)}`);
  }

  const difficulty = validateDifficultyField(raw.difficulty, size);
  const { variant, variantVersion } = validateVariantFields(
    size,
    raw.variant,
    raw.variantVersion
  );

  const puzzle = validateNumberGrid(raw.puzzle, size, 'puzzle');
  const grid = validateNumberGrid(raw.grid, size, 'grid');
  validateClues(puzzle, grid);

  const elapsedMs = validateElapsedField(raw.elapsedMs);
  const timerStatus = validateTimerStatusField(raw.timerStatus);
  const isComplete = validateBooleanField(raw.isComplete, 'isComplete');
  if (isComplete) {
    for (const row of grid) {
      for (const value of row) {
        if (value === 0) fail('INVALID_SESSION', 'A completed guest draft must have a full grid');
      }
    }
  }

  const moves = validateMoves(raw.moves, size);
  const mistakes = validateOptionalCount(raw.mistakes, 'mistakes');
  const hintsUsed = validateOptionalCount(raw.hintsUsed, 'hintsUsed');
  const clientVersion = validateOptionalClientVersion(raw.clientVersion);
  const updatedAt = validateTimestampField(raw.updatedAt, 'updatedAt');
  const createdAt =
    raw.createdAt === undefined
      ? undefined
      : validateTimestampField(raw.createdAt, 'createdAt');
  const { movesTruncated, droppedMoveCount } = validateTruncation(
    raw.movesTruncated,
    raw.droppedMoveCount
  );

  const record: GuestDraftV2 = {
    schemaVersion: 2,
    size,
    ...(difficulty ? { difficulty } : {}),
    variant,
    variantVersion,
    puzzle,
    grid,
    elapsedMs,
    timerStatus,
    isComplete,
    moves,
    ...(movesTruncated ? { movesTruncated: true, droppedMoveCount } : {}),
    ...(mistakes !== undefined ? { mistakes } : {}),
    ...(hintsUsed !== undefined ? { hintsUsed } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    updatedAt,
    ...(clientVersion !== undefined ? { clientVersion } : {}),
  };

  if (measurePayloadBytes(record) > MAX_SESSION_PAYLOAD_BYTES) {
    fail('PAYLOAD_TOO_LARGE', 'Guest draft payload exceeds 65,536 bytes');
  }

  return { record };
}

// ---------------------------------------------------------------------------
// Record -> SessionState adapter
// ---------------------------------------------------------------------------
interface SessionRecordFields {
  sessionId?: string;
  size: number;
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
  version?: number;
  clientVersion?: string;
}

function recordToSessionState(record: SessionRecordFields): SessionState {
  const size = record.size as 4 | 6 | 9 | 12;
  const grid = record.grid.map((row, rowIndex) =>
    row.map((value, colIndex) => ({
      value,
      isFixed: record.puzzle[rowIndex][colIndex] !== 0,
      row: rowIndex,
      col: colIndex,
    }))
  );

  return {
    ...(record.sessionId !== undefined ? { sessionId: record.sessionId } : {}),
    size,
    ...(record.difficulty ? { difficulty: record.difficulty } : {}),
    variant: record.variant,
    variantVersion: record.variantVersion,
    puzzle: record.puzzle.map((row) => [...row]),
    grid,
    elapsedMs: record.elapsedMs,
    timerStatus: record.timerStatus,
    isComplete: record.isComplete,
    moves: record.moves.map((move) => [...move] as CompactMove),
    movesTruncated: record.movesTruncated === true,
    droppedMoveCount: record.droppedMoveCount ?? 0,
    ...(record.mistakes !== undefined ? { mistakes: record.mistakes } : {}),
    ...(record.hintsUsed !== undefined ? { hintsUsed: record.hintsUsed } : {}),
    ...(record.createdAt !== undefined ? { createdAt: record.createdAt } : {}),
    updatedAt: record.updatedAt,
    ...(record.version !== undefined ? { version: record.version } : {}),
    ...(record.clientVersion !== undefined
      ? { clientVersion: record.clientVersion }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Move retention
// ---------------------------------------------------------------------------
interface BoundedMoves {
  moves: CompactMove[];
  movesTruncated: boolean;
  droppedMoveCount: number;
}

function boundMoves(
  moves: CompactMove[],
  truncated: boolean,
  droppedMoveCount: number
): BoundedMoves {
  const overflow = Math.max(0, moves.length - RETAINED_MOVES_LIMIT);
  const retained = overflow > 0 ? moves.slice(overflow) : moves;
  return {
    moves: retained.map((move) => [...move] as CompactMove),
    movesTruncated: truncated || droppedMoveCount > 0 || overflow > 0,
    droppedMoveCount: droppedMoveCount + overflow,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
export function serializeSession(state: SessionState): SavedSessionV2 {
  const bounded = boundMoves(state.moves, state.movesTruncated, state.droppedMoveCount);
  const candidate: SavedSessionV2 = {
    schemaVersion: CURRENT_SESSION_SCHEMA_VERSION,
    sessionId: state.sessionId ?? '',
    size: state.size,
    ...(state.difficulty ? { difficulty: state.difficulty } : {}),
    variant: state.variant,
    variantVersion: state.variantVersion,
    puzzle: state.puzzle.map((row) => [...row]),
    grid: gridToNumbers(state.grid),
    elapsedMs: state.elapsedMs,
    timerStatus: state.timerStatus,
    isComplete: state.isComplete,
    moves: bounded.moves,
    ...(bounded.movesTruncated
      ? { movesTruncated: true, droppedMoveCount: bounded.droppedMoveCount }
      : {}),
    ...(state.mistakes !== undefined ? { mistakes: state.mistakes } : {}),
    ...(state.hintsUsed !== undefined ? { hintsUsed: state.hintsUsed } : {}),
    createdAt: state.createdAt ?? '',
    updatedAt: state.updatedAt,
    ...(state.clientVersion !== undefined
      ? { clientVersion: state.clientVersion }
      : {}),
    ...(state.version !== undefined ? { version: state.version } : {}),
  };

  return validateSavedRecord(candidate).record;
}

export function deserializeSession(input: unknown): SessionDeserializeResult {
  try {
    const validated = validateSavedRecord(input);
    return {
      ok: true,
      session: recordToSessionState(validated.record),
      migratedFrom: validated.migratedFrom,
    };
  } catch (error) {
    if (error instanceof SessionValidationError) {
      return { ok: false, error };
    }
    throw error;
  }
}

export function serializeGuestDraft(state: SessionState): GuestDraftV2 {
  const bounded = boundMoves(state.moves, state.movesTruncated, state.droppedMoveCount);
  const candidate: GuestDraftV2 = {
    schemaVersion: 2,
    size: state.size,
    ...(state.difficulty ? { difficulty: state.difficulty } : {}),
    variant: state.variant,
    variantVersion: state.variantVersion,
    puzzle: state.puzzle.map((row) => [...row]),
    grid: gridToNumbers(state.grid),
    elapsedMs: state.elapsedMs,
    timerStatus: state.timerStatus,
    isComplete: state.isComplete,
    moves: bounded.moves,
    ...(bounded.movesTruncated
      ? { movesTruncated: true, droppedMoveCount: bounded.droppedMoveCount }
      : {}),
    ...(state.mistakes !== undefined ? { mistakes: state.mistakes } : {}),
    ...(state.hintsUsed !== undefined ? { hintsUsed: state.hintsUsed } : {}),
    ...(state.createdAt !== undefined ? { createdAt: state.createdAt } : {}),
    updatedAt: state.updatedAt,
    ...(state.clientVersion !== undefined
      ? { clientVersion: state.clientVersion }
      : {}),
  };

  return validateGuestDraftRecord(candidate).record;
}

export function deserializeGuestDraft(input: unknown): GuestDraftDeserializeResult {
  try {
    const validated = validateGuestDraftRecord(input);
    return {
      ok: true,
      session: recordToSessionState(validated.record),
      migratedFrom: 2,
    };
  } catch (error) {
    if (error instanceof SessionValidationError) {
      return { ok: false, error };
    }
    throw error;
  }
}
