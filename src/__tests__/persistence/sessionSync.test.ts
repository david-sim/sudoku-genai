import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SavedSessionV2, SessionState } from '../../types';
import { applyMove, createSessionState } from '../../state/session';
import { serializeSession } from '../../state/serializer';
import {
  DEFAULT_AUTOSAVE_DEBOUNCE_MS,
  MAX_AUTOSAVE_DEBOUNCE_MS,
  createSessionSync,
} from '../../persistence/sessionSync';
import type { SessionSync } from '../../persistence/sessionSync';
import { GUEST_DRAFT_KEY, UNSYNCED_CACHE_KEY, createMemoryStorage } from '../../persistence/storage';
import type { StorageLike } from '../../persistence/storage';
import { clearProtectedCaches } from '../../api/client';
import { clearCsrfToken, setCsrfToken } from '../../api/csrf';
import {
  TEST_CSRF,
  createFetchHarness,
  errorEnvelope,
  stubFetch,
} from '../api/fetchMock';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  TEST_UPDATED_AT,
  puzzleCells,
} from '../helpers/stateFixtures';

type Mode = 'ok' | 'offline' | 'conflict' | 'reauth' | 'reject';

const SESSION_PATH = `/api/v1/sessions/${TEST_SESSION_ID}`;
const COMPLETE_PATH = `${SESSION_PATH}/complete`;

let storage: StorageLike;
let signedIn: boolean;
let clock: number;
let onlineHandlers: Array<() => void>;
let server: { put: Mode; complete: Mode; putVersion: number };
let engine: SessionSync | null;

function baseState(elapsedMs = 1000): SessionState {
  const base = createSessionState({
    sessionId: TEST_SESSION_ID,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    initialGrid: puzzleCells(4, [[0, 0, 1]]),
    elapsedMs,
    timerStatus: 'paused',
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: FIXED_NOW,
  });
  return applyMove(base, 0, 1, 2).state;
}

/** Fully-filled classic grid: serialization enforces a full board when
 * isComplete is true (the BFF re-verifies separately). */
function completedState(): SessionState {
  const grid = [
    [1, 2, 3, 4],
    [3, 4, 1, 2],
    [2, 3, 4, 1],
    [4, 1, 2, 3],
  ];
  return {
    sessionId: TEST_SESSION_ID,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    puzzle: grid.map((row) => [...row]),
    grid: grid.map((row, r) =>
      row.map((value, c) => ({ value, isFixed: r === 0 && c < 2, row: r, col: c }))
    ),
    elapsedMs: 8800,
    timerStatus: 'complete',
    isComplete: true,
    moves: [],
    movesTruncated: false,
    droppedMoveCount: 0,
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
  };
}

/** The server's competing copy (version 7) used for conflict resolution. */
function serverDetailRecord(): SavedSessionV2 {
  const state = applyMove(
    createSessionState({
      sessionId: TEST_SESSION_ID,
      size: 4,
      variant: 'classic',
      variantVersion: 1,
      initialGrid: puzzleCells(4, [[0, 0, 1]]),
      elapsedMs: 4321,
      timerStatus: 'paused',
      createdAt: TEST_CREATED_AT,
      updatedAt: '2026-02-02T00:00:00.000Z',
      now: FIXED_NOW,
    }),
    0,
    1,
    2
  ).state;
  return serializeSession(state);
}

function modeReply(mode: Mode, ok: () => { status: number; body: unknown }) {
  if (mode === 'offline') return { networkError: true };
  if (mode === 'conflict') {
    return {
      status: 409,
      body: {
        error: {
          code: 'VERSION_CONFLICT',
          message: 'stale version user@example.com raw',
          requestId: 'req-conflict',
          currentVersion: 7,
          updatedAt: '2026-02-02T00:00:00.000Z',
        },
      },
    };
  }
  if (mode === 'reauth') return { status: 401, body: errorEnvelope('REAUTH_REQUIRED') };
  if (mode === 'reject') return { status: 422, body: errorEnvelope('VALIDATION_FAILED') };
  return ok();
}

function installServer() {
  server = { put: 'ok', complete: 'ok', putVersion: 1 };
  const harness = createFetchHarness((call) => {
    if (call.method === 'PUT' && call.url === SESSION_PATH) {
      return modeReply(server.put, () => {
        server.putVersion += 1;
        return {
          status: 200,
          body: { sessionId: TEST_SESSION_ID, version: server.putVersion, updatedAt: '2026-01-01T00:10:00.000Z' },
        };
      });
    }
    if (call.method === 'POST' && call.url === COMPLETE_PATH) {
      return modeReply(server.complete, () => ({
        status: 200,
        body: { gameId: 'game-1', completedAt: '2026-01-01T00:11:00.000Z' },
      }));
    }
    if (call.method === 'GET' && call.url === SESSION_PATH) {
      return {
        status: 200,
        body: {
          session: serverDetailRecord(),
          version: 7,
          updatedAt: '2026-02-02T00:00:00.000Z',
          schemaVersion: 2,
        },
      };
    }
    return { status: 500, body: errorEnvelope('INTERNAL_ERROR') };
  });
  stubFetch(harness.fetchMock);
  return harness;
}

let harness: ReturnType<typeof installServer>;

function makeEngine(): SessionSync {
  const onlineTarget = {
    addEventListener: (_type: string, cb: () => void) => {
      onlineHandlers.push(cb);
    },
    removeEventListener: () => undefined,
  };
  engine = createSessionSync({
    isSignedIn: () => signedIn,
    storage,
    now: () => new Date(clock),
    createSessionId: () => TEST_SESSION_ID,
    onlineTarget,
  });
  return engine;
}

function putCalls() {
  return harness.calls.filter((call) => call.method === 'PUT');
}
function postCalls() {
  return harness.calls.filter((call) => call.method === 'POST');
}
function getCalls() {
  return harness.calls.filter((call) => call.method === 'GET');
}

beforeEach(() => {
  vi.useFakeTimers();
  storage = createMemoryStorage();
  signedIn = true;
  clock = Date.parse('2026-01-01T00:00:00.000Z');
  onlineHandlers = [];
  engine = null;
  setCsrfToken(TEST_CSRF);
  harness = installServer();
});

afterEach(() => {
  engine?.dispose();
  engine = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearCsrfToken();
});

describe('session sync engine — autosave debounce (REQ-052)', () => {
  it('keeps the default autosave window at or below the 10 s bound', () => {
    expect(DEFAULT_AUTOSAVE_DEBOUNCE_MS).toBeLessThanOrEqual(MAX_AUTOSAVE_DEBOUNCE_MS);
    expect(DEFAULT_AUTOSAVE_DEBOUNCE_MS).toBeLessThanOrEqual(10_000);
  });

  it('coalesces rapid moves into one PUT carrying the latest elapsed time', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    e.notifyMove(baseState(2000));
    await vi.advanceTimersByTimeAsync(7_999);
    expect(putCalls()).toHaveLength(0);
    expect(e.getSnapshot().state).toBe('pending');

    await vi.advanceTimersByTimeAsync(2);
    expect(putCalls()).toHaveLength(1);
    const body = putCalls()[0].body as { session: { elapsedMs: number } };
    expect(body.session.elapsedMs).toBe(2000);
    expect(e.getSnapshot().state).toBe('synced');
    // Nothing fires again until another move is committed.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(putCalls()).toHaveLength(1);
  });

  it('flushNow cancels the pending debounce timer (Save & exit)', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    e.notifyMove(baseState(2000));
    const outcome = await e.flushNow(baseState(3000));
    expect(outcome.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(putCalls()).toHaveLength(1);
    const body = putCalls()[0].body as { session: { elapsedMs: number } };
    expect(body.session.elapsedMs).toBe(3000);
  });
});

describe('session sync engine — guest play (REQ-050/089)', () => {
  it('never hits the network and writes the validated local draft', async () => {
    signedIn = false;
    const e = makeEngine();
    e.begin(baseState(1000));
    expect(e.getSnapshot().state).toBe('local');

    e.notifyMove(baseState(1500));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(harness.calls).toHaveLength(0);
    expect(storage.getItem(GUEST_DRAFT_KEY)).toContain('schemaVersion');
    expect(e.getSnapshot().state).toBe('local');
  });

  it('reports a storage failure visibly instead of losing the write', async () => {
    signedIn = false;
    storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
      removeItem: () => undefined,
    };
    const e = makeEngine();
    e.begin(baseState(1000));
    const outcome = await e.flushNow(baseState(1000));
    expect(outcome).toEqual({ ok: false, status: 'failed', code: 'STORAGE_UNAVAILABLE' });
    expect(e.getSnapshot().state).toBe('failed');
  });
});

describe('session sync engine — version tracking and idempotency (REQ-055/056)', () => {
  it('tracks the server version across saves and uses fresh keys per attempt', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    await e.flushNow(baseState(1000));
    const first = putCalls()[0];
    expect((first.body as { expectedVersion: number }).expectedVersion).toBe(1);

    clock += 60_000;
    await e.flushNow(baseState(2000));
    const second = putCalls()[1];
    expect((second.body as { expectedVersion: number }).expectedVersion).toBe(2);
    expect(second.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key']);
    expect(second.headers['X-CSRF-Token']).toBe(TEST_CSRF);
    expect(second.credentials).toBe('same-origin');
  });

  it('reuses the parked Idempotency-Key when an offline retry replays the same body', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    const outcome = await e.flushNow(baseState(1000));
    expect(outcome).toEqual({ ok: false, status: 'unsynced', code: 'NETWORK_ERROR' });
    expect(e.getSnapshot().state).toBe('unsynced');
    expect(e.unsyncedEntries()).toHaveLength(1);

    server.put = 'ok';
    await e.retryUnsynced();
    expect(putCalls()).toHaveLength(2);
    expect(putCalls()[1].headers['Idempotency-Key']).toBe(putCalls()[0].headers['Idempotency-Key']);
    expect(e.getSnapshot().state).toBe('synced');
    expect(e.unsyncedEntries()).toHaveLength(0);
  });

  it('issues a fresh key for a changed body while still offline', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    await e.flushNow(baseState(1000));
    clock += 30_000;
    await e.flushNow(baseState(2000));
    expect(putCalls()[1].headers['Idempotency-Key']).not.toBe(putCalls()[0].headers['Idempotency-Key']);
    expect(e.unsyncedEntries()).toHaveLength(1);
    expect((e.unsyncedEntries()[0].record as { grid: unknown[][] }).grid).toBeDefined();
  });
});

describe('session sync engine — offline cache and retry (REQ-057)', () => {
  it('transport failures park the snapshot as unsynced (never silent loss)', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    harness.calls.length = 0;
    server.put = 'offline';
    await e.flushNow(baseState(1000));
    expect(e.getSnapshot().state).toBe('unsynced');
    expect(e.getSnapshot().pendingUnsynced).toBe(1);
    expect(JSON.parse(String(storage.getItem(UNSYNCED_CACHE_KEY)))).toHaveLength(1);
  });

  it('retries automatically on the online event', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    await e.flushNow(baseState(1000));
    expect(e.getSnapshot().state).toBe('unsynced');

    server.put = 'ok';
    for (const handler of onlineHandlers) handler();
    await vi.waitFor(() => expect(e.getSnapshot().state).toBe('synced'));
    expect(e.unsyncedEntries()).toHaveLength(0);
  });

  it('sign-out wipes the unsynced cache but keeps the guest draft (REQ-044/046/083)', async () => {
    const e = makeEngine();
    // Guest history written while signed out.
    signedIn = false;
    e.begin(baseState(1000));
    await e.flushNow(baseState(1000));
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull();

    signedIn = true;
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    await e.flushNow(baseState(1000));
    expect(e.unsyncedEntries()).toHaveLength(1);

    clearProtectedCaches();
    expect(e.unsyncedEntries()).toHaveLength(0);
    expect(e.getSnapshot().state).toBe('idle');
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull();
  });
});

describe('session sync engine — 409 conflicts (REQ-055)', () => {
  it('surfaces the server version and parks the local copy', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'conflict';
    const outcome = await e.flushNow(baseState(1000));
    expect(outcome).toEqual({ ok: false, status: 'conflict', code: 'VERSION_CONFLICT' });
    expect(e.getSnapshot().conflict?.serverVersion).toBe(7);
    expect(e.unsyncedEntries()).toHaveLength(1);
  });

  it('overwrite resolves last-write-wins against the current server version', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'conflict';
    await e.flushNow(baseState(1000));

    server.put = 'ok';
    const resolution = await e.resolveConflict('overwrite');
    expect(resolution.ok).toBe(true);
    if (resolution.ok) expect(resolution.kind).toBe('kept-local');
    const lastPut = putCalls()[putCalls().length - 1];
    expect((lastPut.body as { expectedVersion: number }).expectedVersion).toBe(7);
    expect(e.getSnapshot().state).toBe('synced');
    expect(e.getSnapshot().conflict).toBeNull();
    expect(e.unsyncedEntries()).toHaveLength(0);
  });

  it('server choice adopts the exact server copy and releases the park', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'conflict';
    await e.flushNow(baseState(1000));

    const resolution = await e.resolveConflict('server');
    expect(resolution.ok).toBe(true);
    if (!resolution.ok || resolution.kind !== 'used-server') return;
    expect(resolution.session.elapsedMs).toBe(4321);
    expect(resolution.session.puzzle).toEqual(serverDetailRecord().puzzle);
    expect(getCalls()).toHaveLength(1);
    expect(e.unsyncedEntries()).toHaveLength(0);
    expect(e.getSnapshot().state).toBe('synced');
  });
});

describe('session sync engine — completion submit (REQ-056/091(5)/088)', () => {
  it('PUTs the final save first, then relays completion; the server re-verifies', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    const outcome = await e.flushNow(completedState());
    expect(outcome.ok).toBe(true);

    expect(putCalls()).toHaveLength(1);
    expect(postCalls()).toHaveLength(1);
    expect(harness.calls.indexOf(putCalls()[0])).toBeLessThan(harness.calls.indexOf(postCalls()[0]));
    const completeBody = postCalls()[0].body as { expectedVersion: number; elapsedMs: number };
    expect(completeBody.expectedVersion).toBe(2);
    expect(completeBody.elapsedMs).toBe(8800);
    // The PUT body never claims completion itself.
    expect('isComplete' in (putCalls()[0].body as { session: Record<string, unknown> }).session).toBe(false);
    expect(e.getSnapshot().state).toBe('synced');
  });

  it('offline completion parks with completion intent and finishes on retry', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    const outcome = await e.flushNow(completedState());
    expect(outcome.ok).toBe(false);
    expect(e.getSnapshot().state).toBe('unsynced');
    const entry = e.unsyncedEntries()[0];
    expect(entry.completion).not.toBeNull();

    server.put = 'ok';
    await e.retryUnsynced();
    expect(postCalls()).toHaveLength(1);
    const completeBody = postCalls()[0].body as { expectedVersion: number };
    expect(completeBody.expectedVersion).toBe(2);
    expect(e.unsyncedEntries()).toHaveLength(0);
    expect(e.getSnapshot().state).toBe('synced');
  });

  it('server-rejected completion (422) is surfaced as rejected, never silent', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.complete = 'reject';
    const outcome = await e.flushNow(completedState());
    expect(outcome).toEqual({ ok: false, status: 'rejected', code: 'VALIDATION_FAILED' });
    expect(e.getSnapshot().state).toBe('rejected');
    expect(e.getSnapshot().lastError).toBe('VALIDATION_FAILED');
    // The accepted save is NOT parked (it synced); only the failed claim is reported.
    expect(e.unsyncedEntries()).toHaveLength(0);
  });

  it('transient completion failure keeps only the completion for retry', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.complete = 'offline';
    await e.flushNow(completedState());
    expect(e.getSnapshot().state).toBe('unsynced');
    expect(e.unsyncedEntries()).toHaveLength(1);
    expect(e.unsyncedEntries()[0].completion).not.toBeNull();

    server.complete = 'ok';
    await e.retryUnsynced();
    expect(postCalls()).toHaveLength(2);
    expect(e.unsyncedEntries()).toHaveLength(0);
  });
});

describe('session sync engine — auth and protocol failures', () => {
  it('401 parks the snapshot and reports reauth (no client-internal listener needed)', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'reauth';
    const outcome = await e.flushNow(baseState(1000));
    expect(outcome).toEqual({ ok: false, status: 'reauth', code: 'REAUTH_REQUIRED' });
    expect(e.getSnapshot().state).toBe('reauth');
    expect(e.unsyncedEntries()).toHaveLength(1);
  });

  it('422 save rejection keeps a local fallback copy and fails visibly', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'reject';
    const outcome = await e.flushNow(baseState(1000));
    expect(outcome).toEqual({ ok: false, status: 'failed', code: 'VALIDATION_FAILED' });
    expect(e.getSnapshot().state).toBe('failed');
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull();
    expect(e.unsyncedEntries()).toHaveLength(1);
  });

  it('end() detaches tracking without touching the cache', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    await e.flushNow(baseState(1000));
    e.end();
    expect(e.getSnapshot().sessionId).toBeNull();
    expect(e.getSnapshot().state).toBe('idle');
    expect(e.unsyncedEntries()).toHaveLength(1);
    // Still retried later (e.g. sign-in elsewhere / next resume).
    server.put = 'ok';
    await e.retryUnsynced();
    expect(e.unsyncedEntries()).toHaveLength(0);
    expect(e.getSnapshot().state).toBe('idle');
  });

  it('abandonUnsynced drops a parked entry after explicit deletion (REQ-053)', async () => {
    const e = makeEngine();
    e.begin(baseState(1000), 1);
    server.put = 'offline';
    await e.flushNow(baseState(1000));
    expect(e.unsyncedEntries()).toHaveLength(1);
    e.abandonUnsynced(TEST_SESSION_ID);
    expect(e.unsyncedEntries()).toHaveLength(0);
    expect(e.getSnapshot().pendingUnsynced).toBe(0);
  });
});
