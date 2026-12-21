import { describe, it, expect } from 'vitest';
import { GridSize, SessionState, Variant } from '../types';
import {
  deserializeSession,
  measurePayloadBytes,
  serializeSession,
} from '../state/serializer';
import {
  MAX_SESSION_MOVES,
  MAX_SESSION_PAYLOAD_BYTES,
  RETAINED_MOVES_LIMIT,
} from '../state/limits';
import { applyMove, createSessionState, gridToNumbers } from '../state/session';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  TEST_UPDATED_AT,
  emptyNumberGrid,
  puzzleCells,
  worstCaseTwelveState,
} from './helpers/stateFixtures';

function errorCodeOf(input: unknown): string {
  const result = deserializeSession(input);
  return result.ok ? 'OK' : result.error.code;
}

function numberGrids(size: number): { puzzle: number[][]; grid: number[][] } {
  const puzzle = emptyNumberGrid(size);
  puzzle[0][0] = 1;
  const grid = emptyNumberGrid(size);
  grid[0][0] = 1;
  grid[0][1] = 2;
  return { puzzle, grid };
}

function validV2Record(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const { puzzle, grid } = numberGrids(4);
  return {
    schemaVersion: 2,
    sessionId: TEST_SESSION_ID,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    puzzle,
    grid,
    elapsedMs: 12345,
    timerStatus: 'paused',
    isComplete: false,
    moves: [[0, 1, 0, 2]],
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    ...overrides,
  };
}

function validV1Record(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const { puzzle, grid } = numberGrids(9);
  return {
    schemaVersion: 1,
    sessionId: TEST_SESSION_ID,
    size: 9,
    difficulty: 'easy',
    puzzle,
    grid,
    elapsedMs: 4321,
    timerStatus: 'paused',
    isComplete: false,
    moves: [[0, 1, 0, 2]],
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    clientVersion: '1.0.0',
    ...overrides,
  };
}

function makeSession(size: GridSize, variant: Variant = 'classic'): SessionState {
  const base = createSessionState({
    sessionId: TEST_SESSION_ID,
    size,
    ...(size === 9 || size === 12 ? { difficulty: 'easy' as const } : {}),
    variant,
    variantVersion: 1,
    initialGrid: puzzleCells(size, [[0, 0, 1]]),
    elapsedMs: 12345,
    timerStatus: 'paused',
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: FIXED_NOW,
  });
  const moved = applyMove(base, 0, 1, 2);
  expect(moved.applied).toBe(true);
  return moved.state;
}

describe('session serializer round-trip', () => {
  it('round-trips classic sessions for 4/6/9/12 and preserves variant metadata', () => {
    for (const size of [4, 6, 9, 12] as GridSize[]) {
      const session = makeSession(size, 'classic');
      const record = serializeSession(session);
      expect(record.schemaVersion).toBe(2);
      expect(record.variant).toBe('classic');
      expect(record.variantVersion).toBe(1);

      const stored = JSON.parse(JSON.stringify(record)) as unknown;
      const result = deserializeSession(stored);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.migratedFrom).toBe(2);
        expect(result.session).toEqual(session);
        expect(result.session.variant).toBe('classic');
      }
    }
  });

  it('round-trips Anti-Knight 9 and 12 with variant and version preserved', () => {
    for (const size of [9, 12] as GridSize[]) {
      const session = makeSession(size, 'anti_knight');
      const record = serializeSession(session);
      expect(record.variant).toBe('anti_knight');
      expect(record.variantVersion).toBe(1);

      const result = deserializeSession(JSON.parse(JSON.stringify(record)) as unknown);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.session).toEqual(session);
        expect(result.session.variant).toBe('anti_knight');
        expect(result.session.variantVersion).toBe(1);
        expect(result.session.difficulty).toBe('easy');
      }
    }
  });

  it('migrates schema v1 records to classic/v1 in memory and writes v2 next', () => {
    const v1 = validV1Record();
    const result = deserializeSession(v1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(1);
    expect(result.session.variant).toBe('classic');
    expect(result.session.variantVersion).toBe(1);
    expect(result.session.size).toBe(9);
    expect(result.session.difficulty).toBe('easy');
    expect(result.session.elapsedMs).toBe(4321);
    expect(result.session.moves).toEqual([[0, 1, 0, 2]]);
    expect(result.session.createdAt).toBe(TEST_CREATED_AT);
    expect(result.session.clientVersion).toBe('1.0.0');

    const upgraded = serializeSession(result.session);
    expect(upgraded.schemaVersion).toBe(2);
    expect(upgraded.variant).toBe('classic');
    expect(upgraded.variantVersion).toBe(1);
    expect(upgraded.elapsedMs).toBe(4321);
    expect(upgraded.moves).toEqual([[0, 1, 0, 2]]);
    expect(upgraded.clientVersion).toBe('1.0.0');
    expect(upgraded.createdAt).toBe(TEST_CREATED_AT);
  });
});

describe('session serializer validation (schema and variant)', () => {
  it('rejects unknown/unsupported schema versions without reinterpreting them', () => {
    expect(errorCodeOf(validV2Record({ schemaVersion: 3 }))).toBe(
      'UNSUPPORTED_SCHEMA_VERSION'
    );
    expect(errorCodeOf(validV2Record({ schemaVersion: 0 }))).toBe(
      'UNSUPPORTED_SCHEMA_VERSION'
    );
    expect(errorCodeOf(validV2Record({ schemaVersion: '2' }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ schemaVersion: undefined }))).toBe('INVALID_SESSION');
    const missing = validV2Record();
    delete missing.schemaVersion;
    expect(errorCodeOf(missing)).toBe('INVALID_SESSION');
  });

  it('rejects unknown variants, unsupported variant versions and anti_knight for 4/6', () => {
    expect(errorCodeOf(validV2Record({ variant: 'diagonal' }))).toBe('UNSUPPORTED_VARIANT');
    expect(errorCodeOf(validV2Record({ variant: undefined }))).toBe('UNSUPPORTED_VARIANT');
    expect(errorCodeOf(validV2Record({ variantVersion: 2 }))).toBe('UNSUPPORTED_VARIANT');
    expect(errorCodeOf(validV2Record({ variantVersion: undefined }))).toBe('UNSUPPORTED_VARIANT');
    expect(errorCodeOf(validV2Record({ variant: 'anti_knight', size: 4 }))).toBe(
      'UNSUPPORTED_VARIANT'
    );

    const six = numberGrids(6);
    expect(
      errorCodeOf(
        validV2Record({
          size: 6,
          variant: 'anti_knight',
          puzzle: six.puzzle,
          grid: six.grid,
          moves: [[0, 1, 0, 2]],
        })
      )
    ).toBe('UNSUPPORTED_VARIANT');

    const nine = numberGrids(9);
    expect(
      errorCodeOf(
        validV2Record({
          size: 9,
          difficulty: 'easy',
          variant: 'anti_knight',
          variantVersion: 1,
          puzzle: nine.puzzle,
          grid: nine.grid,
          moves: [[0, 1, 0, 2]],
        })
      )
    ).toBe('OK');
  });

  it('rejects v1 records that declare a non-classic variant', () => {
    expect(errorCodeOf(validV1Record({ variant: 'anti_knight' }))).toBe(
      'UNSUPPORTED_VARIANT'
    );
  });
});

describe('session serializer validation (shape and bounds)', () => {
  it('rejects malformed/non-object input', () => {
    expect(errorCodeOf(null)).toBe('INVALID_SESSION');
    expect(errorCodeOf(undefined)).toBe('INVALID_SESSION');
    expect(errorCodeOf([])).toBe('INVALID_SESSION');
    expect(errorCodeOf(42)).toBe('INVALID_SESSION');
    expect(errorCodeOf('not-json')).toBe('INVALID_SESSION');
    expect(errorCodeOf({})).toBe('INVALID_SESSION');
  });

  it('rejects unsupported sizes and invalid difficulty', () => {
    expect(errorCodeOf(validV2Record({ size: 5 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ size: 16 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ size: '4' }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ difficulty: 'easy' }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ difficulty: 'medium' }))).toBe('INVALID_SESSION');

    const nine = numberGrids(9);
    expect(
      errorCodeOf(
        validV2Record({
          size: 9,
          difficulty: 'easy',
          puzzle: nine.puzzle,
          grid: nine.grid,
          moves: [[0, 1, 0, 2]],
        })
      )
    ).toBe('OK');

    const six = numberGrids(6);
    expect(
      errorCodeOf(
        validV2Record({
          size: 6,
          difficulty: 'easy',
          puzzle: six.puzzle,
          grid: six.grid,
          moves: [[0, 1, 0, 2]],
        })
      )
    ).toBe('INVALID_SESSION');
  });

  it('rejects malformed grids, out-of-range values and wrong dimensions', () => {
    const base = validV2Record();
    expect(errorCodeOf({ ...base, puzzle: [[1, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] })).toBe(
      'INVALID_SESSION'
    );
    expect(errorCodeOf({ ...base, puzzle: [[1, 0, 0, 0]] })).toBe('INVALID_SESSION');
    const badValue = numberGrids(4);
    badValue.grid[1][1] = 5;
    expect(errorCodeOf({ ...base, grid: badValue.grid })).toBe('INVALID_SESSION');
    const negative = numberGrids(4);
    negative.grid[1][1] = -1;
    expect(errorCodeOf({ ...base, grid: negative.grid })).toBe('INVALID_SESSION');
    const fractional = numberGrids(4);
    fractional.grid[1][1] = 1.5;
    expect(errorCodeOf({ ...base, grid: fractional.grid })).toBe('INVALID_SESSION');
    const nonNumber = numberGrids(4);
    (nonNumber.grid[1] as unknown[])[1] = '2';
    expect(errorCodeOf({ ...base, grid: nonNumber.grid })).toBe('INVALID_SESSION');
  });

  it('rejects puzzle clues that are not preserved in the current grid', () => {
    const { puzzle, grid } = numberGrids(4);
    grid[0][0] = 2;
    expect(errorCodeOf(validV2Record({ puzzle, grid }))).toBe('INVALID_SESSION');
    // Non-clue cells may differ between puzzle (0) and grid (player entry).
    const withEntry = numberGrids(4);
    withEntry.grid[2][2] = 3;
    expect(errorCodeOf(validV2Record(withEntry))).toBe('OK');
  });

  it('rejects invalid elapsedMs and timerStatus', () => {
    expect(errorCodeOf(validV2Record({ elapsedMs: -1 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ elapsedMs: 1.5 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ elapsedMs: '100' }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ elapsedMs: Number.POSITIVE_INFINITY }))).toBe(
      'INVALID_SESSION'
    );
    expect(errorCodeOf(validV2Record({ elapsedMs: Number.NaN }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ timerStatus: 'stopped' }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ timerStatus: undefined }))).toBe('INVALID_SESSION');
  });

  it('rejects invalid sessionId, timestamps and metadata', () => {
    expect(errorCodeOf(validV2Record({ sessionId: 'not-a-uuid' }))).toBe('INVALID_SESSION');
    expect(
      errorCodeOf(validV2Record({ sessionId: '123e4567-e89b-12d3-a456-426614174000' }))
    ).toBe('INVALID_SESSION'); // UUID v1, not v4
    expect(errorCodeOf(validV2Record({ createdAt: 'yesterday' }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ updatedAt: 123 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ version: 0 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ version: 3 }))).toBe('OK');
    expect(errorCodeOf(validV2Record({ mistakes: -1 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ hintsUsed: 1.5 }))).toBe('INVALID_SESSION');
    expect(errorCodeOf(validV2Record({ isComplete: 'no' }))).toBe('INVALID_SESSION');
  });

  it('rejects completed sessions with an incomplete grid', () => {
    expect(
      errorCodeOf(validV2Record({ isComplete: true, timerStatus: 'complete' }))
    ).toBe('INVALID_SESSION');

    const full = emptyNumberGrid(4).map(() => [1, 1, 1, 1]);
    const puzzle = emptyNumberGrid(4);
    puzzle[0][0] = 1;
    expect(
      errorCodeOf(
        validV2Record({
          puzzle,
          grid: full,
          isComplete: true,
          timerStatus: 'complete',
        })
      )
    ).toBe('OK');
  });

  it('rejects invalid and oversized move history', () => {
    expect(errorCodeOf(validV2Record({ moves: 'nope' }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[0, 1, 0]] }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[0, 1, 0, 2, 9]] }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[-1, 1, 0, 2]] }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[0, 4, 0, 2]] }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[0, 1, 0, 5]] }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[0, 1, 0, 1.5]] }))).toBe('INVALID_MOVE_HISTORY');
    expect(errorCodeOf(validV2Record({ moves: [[0, 1, 0, '2']] }))).toBe('INVALID_MOVE_HISTORY');

    const missing = validV2Record();
    delete missing.moves;
    expect(errorCodeOf(missing)).toBe('INVALID_MOVE_HISTORY');

    // Count above the spec bound is rejected even when the payload is large.
    const tooManyWorstCase = {
      ...validV2Record(),
      size: 12,
      puzzle: worstCaseTwelveState().puzzle,
      grid: gridToNumbers(worstCaseTwelveState().grid),
      moves: Array.from({ length: MAX_SESSION_MOVES + 1 }, () => [11, 11, 12, 12]),
    };
    expect(errorCodeOf(tooManyWorstCase)).toBe('INVALID_MOVE_HISTORY');
  });

  it('rejects inconsistent truncation markers', () => {
    expect(
      errorCodeOf(validV2Record({ movesTruncated: true }))
    ).toBe('INVALID_SESSION');
    expect(
      errorCodeOf(validV2Record({ movesTruncated: true, droppedMoveCount: 0 }))
    ).toBe('INVALID_SESSION');
    expect(
      errorCodeOf(validV2Record({ droppedMoveCount: 2 }))
    ).toBe('INVALID_SESSION');
    expect(
      errorCodeOf(validV2Record({ movesTruncated: true, droppedMoveCount: 2 }))
    ).toBe('OK');
  });

  it('ignores unknown extra fields without corrupting the session', () => {
    const record = validV2Record({ futureField: { nested: true }, extra: [1, 2, 3] });
    const result = deserializeSession(record);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('futureField' in result.session).toBe(false);
      expect(result.session.sessionId).toBe(TEST_SESSION_ID);
    }
  });
});

describe('session serializer payload cap and move retention', () => {
  it('keeps a worst-case 12x12 payload with the maximum retained moves under 65,536 bytes', () => {
    const state = worstCaseTwelveState();
    expect(state.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    const record = serializeSession(state);
    const bytes = measurePayloadBytes(record);
    console.log(
      `[T-013] worst-case 12x12 payload at ${RETAINED_MOVES_LIMIT} retained moves: ${bytes} bytes (cap ${MAX_SESSION_PAYLOAD_BYTES})`
    );
    expect(record.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    expect(bytes).toBeLessThanOrEqual(MAX_SESSION_PAYLOAD_BYTES);

    const result = deserializeSession(JSON.parse(JSON.stringify(record)) as unknown);
    expect(result.ok).toBe(true);
  });

  it('rejects oversized payloads with PAYLOAD_TOO_LARGE', () => {
    const state = worstCaseTwelveState();
    const overLimit = {
      schemaVersion: 2,
      sessionId: state.sessionId,
      size: 12,
      variant: 'classic',
      variantVersion: 1,
      puzzle: state.puzzle,
      grid: gridToNumbers(state.grid),
      elapsedMs: state.elapsedMs,
      timerStatus: 'paused',
      isComplete: false,
      moves: Array.from({ length: 5000 }, () => [11, 11, 12, 12]),
      createdAt: TEST_CREATED_AT,
      updatedAt: TEST_UPDATED_AT,
    };
    expect(errorCodeOf(overLimit)).toBe('PAYLOAD_TOO_LARGE');
    expect(errorCodeOf(JSON.stringify(overLimit))).toBe('PAYLOAD_TOO_LARGE');

    // Unknown extra data is measured against the cap too.
    expect(
      errorCodeOf(validV2Record({ futureField: 'x'.repeat(MAX_SESSION_PAYLOAD_BYTES) }))
    ).toBe('PAYLOAD_TOO_LARGE');
  });

  it('truncates over-limit move history in the serializer and marks it observably', () => {
    const base = worstCaseTwelveState();
    const overLimitMoves = Array.from(
      { length: RETAINED_MOVES_LIMIT + 7 },
      () => [11, 11, 12, 12] as [number, number, number, number]
    );
    const record = serializeSession({ ...base, moves: overLimitMoves });
    expect(record.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    expect(record.movesTruncated).toBe(true);
    expect(record.droppedMoveCount).toBe(7);

    const result = deserializeSession(JSON.parse(JSON.stringify(record)) as unknown);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.session.movesTruncated).toBe(true);
      expect(result.session.droppedMoveCount).toBe(7);
      expect(result.session.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    }
  });

  it('preserves truncation markers produced by the session model', () => {
    const state: SessionState = {
      ...worstCaseTwelveState(),
      moves: [[11, 11, 12, 11]],
      movesTruncated: true,
      droppedMoveCount: 4,
    };
    const record = serializeSession(state);
    expect(record.movesTruncated).toBe(true);
    expect(record.droppedMoveCount).toBe(4);
  });
});
