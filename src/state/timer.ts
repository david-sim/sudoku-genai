// Elapsed-based timer model (REQ-051, REQ-058, spec section 16.4.5).
//
// The timer never derives elapsed time from a stored wall-clock start. It keeps
// a committed `elapsedMs` value plus a local monotonic anchor while running, so
// closing the app or pausing for a long time does not add play time. All
// helpers are pure and accept an injected clock for deterministic tests.

import { TimerStatus } from '../types';

export type Clock = () => number;

// `performance.now()` is monotonic within a page; Date.now() is the fallback
// (still clamped against negative deltas). Anchors are only compared within a
// single timer value, never with stored wall-clock timestamps.
export const defaultClock: Clock = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

export interface TimerState {
  status: TimerStatus;
  // Committed active-play milliseconds (integer, non-negative).
  elapsedMs: number;
  // Local monotonic anchor while status === 'running', otherwise null.
  anchorMs: number | null;
}

export interface CreateTimerOptions {
  elapsedMs?: number;
  status?: TimerStatus;
  now?: Clock;
}

export interface ResetTimerOptions {
  status?: TimerStatus;
  now?: Clock;
}

// Normalizes a stored/derived duration to a non-negative finite integer.
// Non-finite or negative input becomes 0 rather than propagating NaN.
export function normalizeElapsedMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

export function createTimerState(options?: CreateTimerOptions): TimerState {
  const now = options?.now ?? defaultClock;
  const status = options?.status ?? 'paused';
  const elapsedMs = normalizeElapsedMs(options?.elapsedMs ?? 0);
  return {
    status,
    elapsedMs,
    anchorMs: status === 'running' ? now() : null,
  };
}

export function isTimerRunning(timer: TimerState): boolean {
  return timer.status === 'running' && timer.anchorMs !== null;
}

// Committed elapsed plus the live delta while running. Backwards clocks and
// non-finite deltas never subtract time.
export function getElapsedMs(timer: TimerState, now: Clock = defaultClock): number {
  const committed = normalizeElapsedMs(timer.elapsedMs);
  if (!isTimerRunning(timer) || timer.anchorMs === null) return committed;

  const delta = now() - timer.anchorMs;
  if (!Number.isFinite(delta) || delta <= 0) return committed;
  return normalizeElapsedMs(committed + delta);
}

export function startTimer(timer: TimerState, now: Clock = defaultClock): TimerState {
  if (timer.status === 'running' || timer.status === 'complete') return timer;
  return {
    status: 'running',
    elapsedMs: normalizeElapsedMs(timer.elapsedMs),
    anchorMs: now(),
  };
}

// Resuming is starting from a paused timer; completed timers stay frozen.
export function resumeTimer(timer: TimerState, now: Clock = defaultClock): TimerState {
  return startTimer(timer, now);
}

export function pauseTimer(timer: TimerState, now: Clock = defaultClock): TimerState {
  if (timer.status !== 'running') return timer;
  return {
    status: 'paused',
    elapsedMs: getElapsedMs(timer, now),
    anchorMs: null,
  };
}

export function stopTimer(timer: TimerState, now: Clock = defaultClock): TimerState {
  if (timer.status === 'complete') return timer;
  return {
    status: 'complete',
    elapsedMs: getElapsedMs(timer, now),
    anchorMs: null,
  };
}

export function resetTimer(options?: ResetTimerOptions): TimerState {
  const now = options?.now ?? defaultClock;
  const status = options?.status ?? 'paused';
  return {
    status,
    elapsedMs: 0,
    anchorMs: status === 'running' ? now() : null,
  };
}

// Restores a stored elapsed value exactly and sets a fresh local anchor. Time
// the game was closed is never counted (no wall-clock jump).
export function restoreTimer(
  storedElapsedMs: number,
  options?: CreateTimerOptions
): TimerState {
  return createTimerState({ ...options, elapsedMs: storedElapsedMs });
}
