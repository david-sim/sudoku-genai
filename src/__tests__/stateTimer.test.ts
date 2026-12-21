import { describe, it, expect } from 'vitest';
import {
  createTimerState,
  getElapsedMs,
  isTimerRunning,
  normalizeElapsedMs,
  pauseTimer,
  resetTimer,
  restoreTimer,
  resumeTimer,
  startTimer,
  stopTimer,
} from '../state/timer';

// A controllable injected clock; no wall-clock dependency in these tests.
function makeClock(start: number): { now: () => number; advance: (ms: number) => void; set: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (ms: number) => {
      current = ms;
    },
  };
}

describe('timer model', () => {
  it('creates a paused timer at zero by default', () => {
    const timer = createTimerState();
    expect(timer).toEqual({ status: 'paused', elapsedMs: 0, anchorMs: null });
    expect(getElapsedMs(timer)).toBe(0);
    expect(isTimerRunning(timer)).toBe(false);
  });

  it('accumulates only active play time across start/pause/resume', () => {
    const clock = makeClock(1000);
    let timer = createTimerState({ now: clock.now });

    timer = startTimer(timer, clock.now);
    expect(isTimerRunning(timer)).toBe(true);
    expect(timer.anchorMs).toBe(1000);

    clock.advance(5000); // 5 s of active play
    expect(getElapsedMs(timer, clock.now)).toBe(5000);

    timer = pauseTimer(timer, clock.now);
    expect(timer.status).toBe('paused');
    expect(timer.anchorMs).toBeNull();

    clock.advance(60000); // long gap while paused: must not count
    expect(getElapsedMs(timer, clock.now)).toBe(5000);

    timer = resumeTimer(timer, clock.now);
    expect(timer.status).toBe('running');
    clock.advance(2000); // 2 more seconds
    expect(getElapsedMs(timer, clock.now)).toBe(7000);
  });

  it('start/pause/resume are idempotent', () => {
    const clock = makeClock(500);
    let timer = createTimerState({ now: clock.now });
    timer = startTimer(timer, clock.now);
    const anchor = timer.anchorMs;
    clock.advance(300);
    expect(startTimer(timer, clock.now)).toBe(timer);
    expect(timer.anchorMs).toBe(anchor);

    timer = pauseTimer(timer, clock.now);
    expect(pauseTimer(timer, clock.now)).toBe(timer);
  });

  it('stop freezes elapsed and marks the timer complete; complete timers do not restart', () => {
    const clock = makeClock(0);
    let timer = startTimer(createTimerState({ now: clock.now }), clock.now);
    clock.advance(4200);
    timer = stopTimer(timer, clock.now);
    expect(timer.status).toBe('complete');
    expect(timer.anchorMs).toBeNull();
    expect(getElapsedMs(timer, clock.now)).toBe(4200);

    clock.advance(10000);
    expect(getElapsedMs(timer, clock.now)).toBe(4200);
    expect(startTimer(timer, clock.now)).toBe(timer);
    expect(resumeTimer(timer, clock.now)).toBe(timer);
    expect(stopTimer(timer, clock.now)).toBe(timer);
  });

  it('restores stored elapsed and resumes exactly without a wall-clock jump', () => {
    let wallClock = 1_000_000_000_000; // "app closed" and reopened much later
    const now = () => wallClock;
    const restored = restoreTimer(12345, { status: 'running', now });
    wallClock += 250; // 250 ms of new active play
    expect(getElapsedMs(restored, now)).toBe(12595);

    const pausedRestore = restoreTimer(12345, { status: 'paused', now });
    wallClock += 60000; // closed while paused: no jump
    expect(getElapsedMs(pausedRestore, now)).toBe(12345);
  });

  it('reset returns elapsed to zero and clears the anchor', () => {
    const clock = makeClock(7000);
    const reset = resetTimer({ now: clock.now });
    expect(reset).toEqual({ status: 'paused', elapsedMs: 0, anchorMs: null });

    const runningReset = resetTimer({ status: 'running', now: clock.now });
    expect(runningReset).toEqual({ status: 'running', elapsedMs: 0, anchorMs: 7000 });
    clock.advance(1500);
    expect(getElapsedMs(runningReset, clock.now)).toBe(1500);
  });

  it('never counts backwards clock movement or non-finite deltas', () => {
    const clock = makeClock(1000);
    const timer = startTimer(createTimerState({ now: clock.now }), clock.now);
    clock.set(500);
    expect(getElapsedMs(timer, clock.now)).toBe(0);
    clock.set(Number.NaN);
    expect(getElapsedMs(timer, clock.now)).toBe(0);
    clock.set(Number.POSITIVE_INFINITY);
    expect(getElapsedMs(timer, clock.now)).toBe(0);
  });

  it('returns non-negative finite integer milliseconds', () => {
    const clock = makeClock(0);
    const timer = startTimer(createTimerState({ now: clock.now }), clock.now);
    clock.advance(1234.9);
    const elapsed = getElapsedMs(timer, clock.now);
    expect(Number.isInteger(elapsed)).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(elapsed)).toBe(true);
    expect(elapsed).toBe(1234);
  });

  it('normalizes invalid stored durations to non-negative integers', () => {
    expect(normalizeElapsedMs(10.9)).toBe(10);
    expect(normalizeElapsedMs(-5)).toBe(0);
    expect(normalizeElapsedMs(Number.NaN)).toBe(0);
    expect(normalizeElapsedMs(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeElapsedMs('100' as never)).toBe(0);
  });
});
