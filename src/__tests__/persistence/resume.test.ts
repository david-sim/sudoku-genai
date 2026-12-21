import { describe, expect, it } from 'vitest';

import { applyMove, createSessionState, toCompactMove } from '../../state/session';
import { getElapsedMs } from '../../state/timer';
import { serializeSession, deserializeSession } from '../../state/serializer';
import {
  elapsedMsFromGameState,
  resumedTimer,
  sessionStateFromGame,
  toResumedGameState,
} from '../../persistence/resume';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  TEST_UPDATED_AT,
  puzzleCells,
} from '../helpers/stateFixtures';

const RESUME_NOW = 1_000_000;

function playedState() {
  const base = createSessionState({
    sessionId: TEST_SESSION_ID,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    initialGrid: puzzleCells(4, [[0, 0, 1]]),
    elapsedMs: 7777,
    timerStatus: 'running',
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: FIXED_NOW,
  });
  return applyMove(base, 0, 1, 2).state;
}

describe('resume adapter (REQ-051/058)', () => {
  it('restores puzzle, entries, size, difficulty and variant EXACTLY', () => {
    const state = playedState();
    const game = toResumedGameState(state, () => RESUME_NOW);
    expect(game.size).toBe(4);
    expect(game.difficulty ?? null).toBeNull();
    expect(game.variant).toBe('classic');
    expect(game.variantVersion).toBe(1);
    expect(game.grid).toEqual(state.grid);
    expect(game.isComplete).toBe(false);
    expect(game.moveHistory).toHaveLength(state.moves.length);
    // Move history round-trips through the compact encoding unchanged.
    expect(game.moveHistory.map(toCompactMove)).toEqual(state.moves);
  });

  it('never regenerates from the puzzle: after a serialize→deserialize round trip the grid is identical', () => {
    const state = playedState();
    const record = serializeSession(state);
    const back = deserializeSession(JSON.parse(JSON.stringify(record)) as unknown);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(toResumedGameState(back.session, () => RESUME_NOW).grid).toEqual(state.grid);
  });

  it('back-dates the timer anchor so the stored elapsed continues (no wall-clock jump)', () => {
    const state = playedState();
    const game = toResumedGameState(state, () => RESUME_NOW);
    expect(game.startTime).toBe(RESUME_NOW - 7777);
    // At the moment of resume the implied elapsed equals the stored value.
    expect(elapsedMsFromGameState(game, () => RESUME_NOW)).toBe(7777);
    // Time passing after resume counts; time closed did not.
    expect(elapsedMsFromGameState(game, () => RESUME_NOW + 5_000)).toBe(12_777);
  });

  it('resumed timer keeps ticking for unfinished games', () => {
    const timer = resumedTimer(playedState(), () => RESUME_NOW);
    expect(timer.status).toBe('running');
    expect(timer.elapsedMs).toBe(7777);
    expect(getElapsedMs(timer, () => RESUME_NOW + 3_000)).toBe(10_777);
  });

  it('resumed timer stays frozen for completed games', () => {
    const done = { ...playedState(), isComplete: true, timerStatus: 'complete' as const };
    const timer = resumedTimer(done, () => RESUME_NOW);
    expect(timer.status).toBe('complete');
    expect(getElapsedMs(timer, () => RESUME_NOW + 600_000)).toBe(7777);
  });

  it('sessionStateFromGame replays live edits without touching puzzle/metadata', () => {
    const base = playedState();
    const editedState = applyMove(base, 1, 0, 3).state;
    const game = toResumedGameState(editedState, () => RESUME_NOW);
    const next = sessionStateFromGame(base, game, () => new Date('2026-03-03T00:00:00.000Z'));

    expect(next.sessionId).toBe(TEST_SESSION_ID);
    expect(next.puzzle).toEqual(base.puzzle);
    expect(next.variant).toBe('classic');
    expect(next.variantVersion).toBe(1);
    expect(next.difficulty ?? null).toBeNull();
    expect(next.grid).toEqual(game.grid);
    expect(next.moves).toEqual(editedState.moves);
    expect(next.updatedAt).toBe('2026-03-03T00:00:00.000Z');
    expect(next.elapsedMs).toBeGreaterThanOrEqual(7777);
  });
});
