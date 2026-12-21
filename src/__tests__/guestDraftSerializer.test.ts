import { describe, it, expect } from 'vitest';
import { GridSize, SessionState, Variant } from '../types';
import {
  deserializeGuestDraft,
  measurePayloadBytes,
  serializeGuestDraft,
} from '../state/serializer';
import {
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

function guestErrorCodeOf(input: unknown): string {
  const result = deserializeGuestDraft(input);
  return result.ok ? 'OK' : result.error.code;
}

function makeSession(size: GridSize, variant: Variant = 'classic'): SessionState {
  const base = createSessionState({
    sessionId: TEST_SESSION_ID,
    size,
    ...(size === 9 || size === 12 ? { difficulty: 'hard' as const } : {}),
    variant,
    variantVersion: 1,
    initialGrid: puzzleCells(size, [[0, 0, 1]]),
    elapsedMs: 7777,
    timerStatus: 'running',
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: FIXED_NOW,
  });
  return applyMove(base, 0, 1, 2).state;
}

function validGuestDraft(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const { puzzle, grid } = (() => {
    const p = emptyNumberGrid(4);
    p[0][0] = 1;
    const g = emptyNumberGrid(4);
    g[0][0] = 1;
    g[0][1] = 2;
    return { puzzle: p, grid: g };
  })();
  return {
    schemaVersion: 2,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    puzzle,
    grid,
    elapsedMs: 1000,
    timerStatus: 'paused',
    isComplete: false,
    moves: [[0, 1, 0, 2]],
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    ...overrides,
  };
}

describe('guest draft v2 serializer', () => {
  it('round-trips a classic 4x4 guest draft', () => {
    const session = makeSession(4, 'classic');
    const draft = serializeGuestDraft(session);
    expect(draft.schemaVersion).toBe(2);
    expect('sessionId' in draft).toBe(false);
    expect(draft.variant).toBe('classic');
    expect(draft.variantVersion).toBe(1);

    const result = deserializeGuestDraft(JSON.parse(JSON.stringify(draft)) as unknown);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(2);
    expect(result.session.sessionId).toBeUndefined();
    expect(result.session.size).toBe(4);
    expect(result.session.variant).toBe('classic');
    expect(result.session.variantVersion).toBe(1);
    expect(result.session.puzzle).toEqual(session.puzzle);
    expect(gridToNumbers(result.session.grid)).toEqual(gridToNumbers(session.grid));
    expect(result.session.moves).toEqual(session.moves);
    expect(result.session.elapsedMs).toBe(7777);
    expect(result.session.timerStatus).toBe('running');
    expect(result.session.createdAt).toBe(TEST_CREATED_AT);
    expect(result.session.updatedAt).toBe(TEST_UPDATED_AT);
  });

  it('round-trips an Anti-Knight 9x9 guest draft with variant preserved', () => {
    const session = makeSession(9, 'anti_knight');
    const draft = serializeGuestDraft(session);
    expect(draft.variant).toBe('anti_knight');
    expect(draft.variantVersion).toBe(1);
    expect(draft.difficulty).toBe('hard');

    const result = deserializeGuestDraft(JSON.parse(JSON.stringify(draft)) as unknown);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.session.variant).toBe('anti_knight');
      expect(result.session.variantVersion).toBe(1);
      expect(result.session.difficulty).toBe('hard');
      expect(result.session.moves).toEqual(session.moves);
    }
  });

  it('rejects unsupported schema versions and variants', () => {
    expect(guestErrorCodeOf(validGuestDraft({ schemaVersion: 1 }))).toBe(
      'UNSUPPORTED_SCHEMA_VERSION'
    );
    expect(guestErrorCodeOf(validGuestDraft({ schemaVersion: 3 }))).toBe(
      'UNSUPPORTED_SCHEMA_VERSION'
    );
    expect(guestErrorCodeOf(validGuestDraft({ schemaVersion: '2' }))).toBe(
      'INVALID_SESSION'
    );
    expect(guestErrorCodeOf(validGuestDraft({ variant: 'diagonal' }))).toBe(
      'UNSUPPORTED_VARIANT'
    );
    expect(guestErrorCodeOf(validGuestDraft({ variantVersion: 2 }))).toBe(
      'UNSUPPORTED_VARIANT'
    );
    expect(guestErrorCodeOf(validGuestDraft({ variant: undefined }))).toBe(
      'UNSUPPORTED_VARIANT'
    );
    expect(
      guestErrorCodeOf(validGuestDraft({ variant: 'anti_knight', size: 4 }))
    ).toBe('UNSUPPORTED_VARIANT');
  });

  it('rejects the same malformed fields as saved sessions', () => {
    expect(guestErrorCodeOf(null)).toBe('INVALID_SESSION');
    expect(guestErrorCodeOf([])).toBe('INVALID_SESSION');
    expect(guestErrorCodeOf(validGuestDraft({ size: 5 }))).toBe('INVALID_SESSION');
    expect(guestErrorCodeOf(validGuestDraft({ elapsedMs: -1 }))).toBe('INVALID_SESSION');
    expect(guestErrorCodeOf(validGuestDraft({ timerStatus: 'stopped' }))).toBe(
      'INVALID_SESSION'
    );
    expect(guestErrorCodeOf(validGuestDraft({ updatedAt: 'unknown' }))).toBe(
      'INVALID_SESSION'
    );

    const badGrid = emptyNumberGrid(4);
    expect(guestErrorCodeOf(validGuestDraft({ grid: badGrid }))).toBe(
      'INVALID_SESSION'
    ); // clue at (0,0) not preserved

    expect(guestErrorCodeOf(validGuestDraft({ moves: [[0, 1, 0]] }))).toBe(
      'INVALID_MOVE_HISTORY'
    );
    expect(guestErrorCodeOf(validGuestDraft({ moves: [[0, 1, 0, 5]] }))).toBe(
      'INVALID_MOVE_HISTORY'
    );
    expect(guestErrorCodeOf(validGuestDraft({ movesTruncated: true }))).toBe(
      'INVALID_SESSION'
    );
  });

  it('enforces the 64 KB cap and observable move retention on guest drafts', () => {
    const state = worstCaseTwelveState();
    const draft = serializeGuestDraft(state);
    expect(draft.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    expect(measurePayloadBytes(draft)).toBeLessThanOrEqual(MAX_SESSION_PAYLOAD_BYTES);
    expect(deserializeGuestDraft(JSON.parse(JSON.stringify(draft)) as unknown).ok).toBe(true);

    const overLimit = {
      ...validGuestDraft(),
      size: 12,
      puzzle: state.puzzle,
      grid: gridToNumbers(state.grid),
      moves: Array.from({ length: 5000 }, () => [11, 11, 12, 12]),
    };
    expect(guestErrorCodeOf(overLimit)).toBe('PAYLOAD_TOO_LARGE');

    const overRetention = serializeGuestDraft({
      ...state,
      moves: Array.from(
        { length: RETAINED_MOVES_LIMIT + 3 },
        () => [11, 11, 12, 12] as [number, number, number, number]
      ),
    });
    expect(overRetention.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    expect(overRetention.movesTruncated).toBe(true);
    expect(overRetention.droppedMoveCount).toBe(3);
  });
});
