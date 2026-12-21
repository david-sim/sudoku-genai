// Resume adapter (REQ-051, REQ-058, REQ-091(7)).
//
// Bridges a persisted SessionState (from the BFF via src/api/sessions.ts or
// from the guest draft) into the shapes the game components consume:
//
//  - The puzzle, current entries, undo history, size/difficulty and the
//    variant + variantVersion are restored EXACTLY (never regenerated).
//  - The timer continues from the stored `elapsedMs`: the legacy GameState
//    `startTime` anchor is back-dated so `Date.now() - startTime` equals the
//    stored elapsed at the moment of resume. Time spent closed therefore
//    never counts (no wall-clock jump), while a running timer keeps ticking
//    from the restored value (REQ-058).

import type { GameState, SessionState } from '../types';
import { cloneGrid } from '../state/session';
import { fromCompactMove, toCompactMove } from '../state/session';
import { restoreTimer } from '../state/timer';
import type { TimerState } from '../state/timer';

/**
 * Convert a resumed SessionState into the legacy GameState used by the
 * board components. `now` is injectable for deterministic tests
 * (Date.now() default).
 */
export function toResumedGameState(state: SessionState, now: () => number = Date.now): GameState {
  const elapsedMs = Math.max(0, Math.floor(state.elapsedMs));
  return {
    grid: cloneGrid(state.grid),
    size: state.size,
    difficulty: state.difficulty,
    variant: state.variant,
    variantVersion: state.variantVersion,
    // Back-dated anchor: the timer continues from the stored elapsed value
    // instead of jumping to wall-clock time (REQ-051/058).
    startTime: now() - elapsedMs,
    elapsedTime: Math.floor(elapsedMs / 1000),
    isComplete: state.isComplete,
    moveHistory: state.moves.map(fromCompactMove),
  };
}

/** Elapsed seconds implied by a (legacy) GameState timer anchor. */
export function elapsedMsFromGameState(game: GameState, now: () => number = Date.now): number {
  if (!Number.isFinite(game.startTime)) return game.elapsedTime * 1000;
  return Math.max(game.elapsedTime * 1000, now() - game.startTime);
}

/** Replay the current grid of a resumed game back into a SessionState after
 * live edits (keeps the canonical puzzle + metadata untouched). */
export function sessionStateFromGame(
  base: SessionState,
  game: GameState,
  now: () => Date = () => new Date()
): SessionState {
  return {
    ...base,
    grid: cloneGrid(game.grid),
    difficulty: game.difficulty ?? base.difficulty,
    variant: game.variant ?? base.variant,
    variantVersion: game.variantVersion ?? base.variantVersion,
    elapsedMs: elapsedMsFromGameState(game, () => now().getTime()),
    timerStatus: game.isComplete ? 'complete' : base.timerStatus === 'complete' ? 'complete' : base.timerStatus,
    isComplete: game.isComplete,
    moves: game.moveHistory.map(toCompactMove),
    // Truncation bookkeeping belongs to the retention policy applied when
    // serializing (boundMoves); the live history never lowers past marks.
    movesTruncated: base.movesTruncated,
    droppedMoveCount: base.droppedMoveCount,
    updatedAt: now().toISOString(),
  };
}

/**
 * Timer model restore: exact stored elapsed with a fresh local anchor.
 * A completed game stays frozen; an unfinished running game continues.
 */
export function resumedTimer(state: SessionState, now?: () => number): TimerState {
  const finished = state.isComplete || state.timerStatus === 'complete';
  return restoreTimer(state.elapsedMs, {
    status: finished ? 'complete' : 'running',
    ...(now !== undefined ? { now } : {}),
  });
}
