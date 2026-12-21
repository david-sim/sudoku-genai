import { beforeEach, describe, expect, it } from 'vitest';

import type { SavedSessionV2 } from '../../types';
import { applyMove, createSessionState } from '../../state/session';
import { serializeSession } from '../../state/serializer';
import {
  MAX_UNSYNCED_ENTRIES,
  createUnsyncedCache,
} from '../../persistence/offlineCache';
import type { UnsyncedEntry } from '../../persistence/offlineCache';
import { UNSYNCED_CACHE_KEY, createMemoryStorage } from '../../persistence/storage';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  TEST_UPDATED_AT,
  puzzleCells,
} from '../helpers/stateFixtures';
import { RETAINED_MOVES_LIMIT } from '../../state/limits';

function makeRecord(sessionId: string): SavedSessionV2 {
  const base = createSessionState({
    sessionId,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    initialGrid: puzzleCells(4, [[0, 0, 1]]),
    elapsedMs: 1000,
    timerStatus: 'paused',
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: FIXED_NOW,
  });
  return serializeSession(applyMove(base, 0, 1, 2).state);
}

let counter = 0;
function nextUuid(): string {
  counter += 1;
  const tail = counter.toString(16).padStart(12, '0');
  return `11111111-1111-4111-8111-${tail}`;
}

function makeEntry(sessionId: string, overrides: Partial<UnsyncedEntry> = {}): UnsyncedEntry {
  return {
    sessionId,
    record: makeRecord(sessionId),
    baseVersion: 1,
    completion: null,
    idempotencyKey: `key-${sessionId}`,
    completionIdempotencyKey: null,
    syncStatus: 'unsynced',
    attempts: 0,
    lastErrorCode: null,
    queuedAt: new Date(Date.parse(TEST_UPDATED_AT) + counter * 1000).toISOString(),
    ...overrides,
  };
}

describe('bounded offline unsynced cache (REQ-057/088/089)', () => {
  let storage: ReturnType<typeof createMemoryStorage>;
  let cache: ReturnType<typeof createUnsyncedCache>;

  beforeEach(() => {
    storage = createMemoryStorage();
    cache = createUnsyncedCache(storage);
  });

  it('round-trips a parked snapshot through web storage', () => {
    const entry = makeEntry(TEST_SESSION_ID);
    expect(cache.upsert(entry)).toEqual({ ok: true, evicted: null });
    const stored = cache.get(TEST_SESSION_ID);
    expect(stored).not.toBeNull();
    expect(stored?.record).toEqual(entry.record);
    expect(stored?.syncStatus).toBe('unsynced');
    expect(JSON.parse(String(storage.getItem(UNSYNCED_CACHE_KEY)))).toHaveLength(1);
  });

  it('replaces the snapshot for the same session (latest wins) and orders newest first', () => {
    cache.upsert(makeEntry(TEST_SESSION_ID, { queuedAt: '2026-01-01T00:00:00.000Z' }));
    const other = nextUuid();
    cache.upsert(makeEntry(other, { queuedAt: '2026-01-02T00:00:00.000Z' }));
    const refreshed = makeEntry(TEST_SESSION_ID, {
      queuedAt: '2026-01-03T00:00:00.000Z',
      attempts: 4,
    });
    cache.upsert(refreshed);

    expect(cache.count()).toBe(2);
    expect(cache.get(TEST_SESSION_ID)?.attempts).toBe(4);
    expect(cache.list().map((item) => item.sessionId)).toEqual([TEST_SESSION_ID, other]);
  });

  it('updates fields in place and refuses corrupt replacement records', () => {
    cache.upsert(makeEntry(TEST_SESSION_ID));
    const updated = cache.update(TEST_SESSION_ID, { syncStatus: 'failed', lastErrorCode: 'NETWORK' });
    expect(updated?.syncStatus).toBe('failed');
    expect(updated?.lastErrorCode).toBe('NETWORK');
    expect(cache.update(TEST_SESSION_ID, { record: { junk: true } as unknown as SavedSessionV2 })).toBeNull();
    // The bad patch did not half-apply: original record still validated.
    expect(cache.get(TEST_SESSION_ID)?.syncStatus).toBe('failed');
    expect(cache.update('00000000-0000-4000-8000-000000000000', {})).toBeNull();
  });

  it('removes entries and clears everything (retry success / sign-out)', () => {
    cache.upsert(makeEntry(TEST_SESSION_ID));
    cache.upsert(makeEntry(nextUuid()));
    cache.remove(TEST_SESSION_ID);
    expect(cache.get(TEST_SESSION_ID)).toBeNull();
    expect(cache.count()).toBe(1);
    cache.clear();
    expect(cache.count()).toBe(0);
    expect(JSON.parse(String(storage.getItem(UNSYNCED_CACHE_KEY)))).toEqual([]);
  });

  it('evicts the oldest plain save when the entry bound is reached', () => {
    const ids: string[] = [];
    for (let i = 0; i < MAX_UNSYNCED_ENTRIES; i += 1) {
      const id = nextUuid();
      ids.push(id);
      cache.upsert(makeEntry(id, { queuedAt: new Date(1_700_000_000_000 + i * 1000).toISOString() }));
    }
    expect(cache.count()).toBe(MAX_UNSYNCED_ENTRIES);

    const newcomer = makeEntry(nextUuid(), { queuedAt: '2026-01-01T00:00:00.000Z' });
    const result = cache.upsert(newcomer);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.evicted?.sessionId).toBe(ids[0]);
    expect(cache.count()).toBe(MAX_UNSYNCED_ENTRIES);
    expect(cache.get(ids[0])).toBeNull();
  });

  it('never evicts finished-game completions; reports full instead (REQ-088)', () => {
    for (let i = 0; i < MAX_UNSYNCED_ENTRIES; i += 1) {
      cache.upsert(
        makeEntry(nextUuid(), {
          queuedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
          completion: { expectedVersion: 2, elapsedMs: 5000 },
        })
      );
    }
    const result = cache.upsert(makeEntry(nextUuid()));
    expect(result).toEqual({ ok: false, reason: 'full' });
    expect(cache.count()).toBe(MAX_UNSYNCED_ENTRIES);
  });

  it('drops stored entries that fail re-validation and persists the cleaned view', () => {
    const good = makeEntry(TEST_SESSION_ID);
    const junk = [
      { ...good, sessionId: 'not-a-uuid' },
      { ...good, record: { schemaVersion: 99 } },
      { ...good, idempotencyKey: '', sessionId: nextUuid() },
    ];
    storage.setItem(UNSYNCED_CACHE_KEY, JSON.stringify([good, ...junk]));

    const fresh = createUnsyncedCache(storage);
    expect(fresh.list().map((item) => item.sessionId)).toEqual([TEST_SESSION_ID]);
    expect(fresh.droppedInvalidCount()).toBe(3);
    expect(JSON.parse(String(storage.getItem(UNSYNCED_CACHE_KEY)))).toHaveLength(1);
  });

  it('treats malformed storage content as empty without throwing', () => {
    storage.setItem(UNSYNCED_CACHE_KEY, '}{ not json');
    const fresh = createUnsyncedCache(storage);
    expect(fresh.list()).toEqual([]);
    expect(fresh.count()).toBe(0);
  });

  it('canonicalizes oversized move history on upsert (serializer bound)', () => {
    const base = createSessionState({
      sessionId: TEST_SESSION_ID,
      size: 4,
      variant: 'classic',
      variantVersion: 1,
      initialGrid: puzzleCells(4, [[0, 0, 1]]),
      elapsedMs: 1000,
      timerStatus: 'paused',
      createdAt: TEST_CREATED_AT,
      updatedAt: TEST_UPDATED_AT,
      now: FIXED_NOW,
    });
    const bloated: SavedSessionV2 = {
      ...serializeSession(base),
      moves: Array.from({ length: RETAINED_MOVES_LIMIT + 50 }, () => [0, 1, 0, 2] as [number, number, number, number]),
      movesTruncated: false,
      droppedMoveCount: 0,
    };
    cache.upsert(makeEntry(TEST_SESSION_ID, { record: bloated }));
    const stored = cache.get(TEST_SESSION_ID);
    expect(stored?.record.moves.length).toBeLessThanOrEqual(RETAINED_MOVES_LIMIT);
    expect(stored?.record.movesTruncated).toBe(true);
  });
});
