// Bounded offline "unsynced" cache of account-session records (REQ-057/089).
//
// When the BFF is unreachable (offline, 5xx, rate-limit) the sync engine
// parks the latest local snapshot here instead of discarding it, and the UI
// labels the session as **Unsynced** until a retry succeeds. Rules:
//
// - Every stored record is re-validated through src/state/serializer.ts on
//   both write and read (allowlist + 64 KB cap; fail-closed).
// - The cache is bounded by entry count and total bytes. Eviction removes the
//   OLDEST plain save first. An entry whose game finished locally carries a
//   `completion` request and is NEVER evicted; if only completions remain the
//   cache reports `full` so the failure is surfaced, not silent (REQ-088).
// - This is a PROTECTED cache (account data): the sync engine registers a
//   cleaner via registerProtectedCacheCleaner so sign-out wipes it. The guest
//   draft is separate storage and survives sign-out (REQ-044/046).

import type { SavedSessionV2 } from '../types';
import { deserializeSession, measurePayloadBytes, serializeSession } from '../state/serializer';
import { isCanonicalUuidV4, isNonNegativeInteger, isRecord } from '../state/validation';
import { UNSYNCED_CACHE_KEY, readJson, resolveStorage, writeJson } from './storage';
import type { StorageLike } from './storage';

export const MAX_UNSYNCED_ENTRIES = 12;
export const MAX_UNSYNCED_TOTAL_BYTES = 262_144;

export type UnsyncedSyncStatus = 'unsynced' | 'failed';

export interface CachedCompletionRequest {
  expectedVersion: number;
  elapsedMs: number;
  mistakes?: number;
  hintsUsed?: number;
}

export interface UnsyncedEntry {
  sessionId: string;
  /** Latest local snapshot awaiting server acceptance (validated). */
  record: SavedSessionV2;
  /** Version this snapshot was based on; null = never accepted by server. */
  baseVersion: number | null;
  /** Present once the player finished the game locally: retried after the
   * save syncs. Completion is never dropped silently. */
  completion: CachedCompletionRequest | null;
  idempotencyKey: string;
  completionIdempotencyKey: string | null;
  syncStatus: UnsyncedSyncStatus;
  attempts: number;
  lastErrorCode: string | null;
  queuedAt: string;
}

export interface UnsyncedCache {
  /** Newest first (most recently queued shown first by the UI). */
  list(): UnsyncedEntry[];
  /** Insert or replace the snapshot for a session. Returns the evicted plain
   * save (if any) or null-with-full semantics: when `ok:false`, nothing was
   * stored and the caller must surface the failure. */
  upsert(entry: UnsyncedEntry): { ok: true; evicted: UnsyncedEntry | null } | { ok: false; reason: 'full' };
  update(sessionId: string, patch: Partial<Pick<UnsyncedEntry,
    'record' | 'baseVersion' | 'completion' | 'idempotencyKey' | 'completionIdempotencyKey' | 'syncStatus' | 'attempts' | 'lastErrorCode'
  >>): UnsyncedEntry | null;
  remove(sessionId: string): void;
  get(sessionId: string): UnsyncedEntry | null;
  clear(): void;
  count(): number;
  /** Records dropped during the last load because they failed validation. */
  droppedInvalidCount(): number;
}

function parseCompletion(value: unknown): CachedCompletionRequest | null {
  if (!isRecord(value)) return null;
  if (!isNonNegativeInteger(value.expectedVersion)) return null;
  if (!isNonNegativeInteger(value.elapsedMs)) return null;
  if (value.mistakes !== undefined && !isNonNegativeInteger(value.mistakes)) return null;
  if (value.hintsUsed !== undefined && !isNonNegativeInteger(value.hintsUsed)) return null;
  return {
    expectedVersion: value.expectedVersion,
    elapsedMs: value.elapsedMs,
    ...(value.mistakes !== undefined ? { mistakes: value.mistakes as number } : {}),
    ...(value.hintsUsed !== undefined ? { hintsUsed: value.hintsUsed as number } : {}),
  };
}

function revalidateEntry(raw: unknown): UnsyncedEntry | null {
  if (!isRecord(raw) || !isCanonicalUuidV4(raw.sessionId)) return null;
  const sessionId = raw.sessionId;
  const deserialized = deserializeSession(raw.record);
  if (!deserialized.ok) return null;
  // Canonicalize through the serializer (bounds moves, strips nothing else).
  let record: SavedSessionV2;
  try {
    record = serializeSession(deserialized.session);
  } catch {
    return null;
  }
  const syncStatus = raw.syncStatus === 'failed' ? 'failed' : 'unsynced';
  return {
    sessionId,
    record,
    baseVersion:
      isNonNegativeInteger(raw.baseVersion) && (raw.baseVersion as number) >= 1
        ? (raw.baseVersion as number)
        : null,
    completion: parseCompletion(raw.completion),
    idempotencyKey:
      typeof raw.idempotencyKey === 'string' && raw.idempotencyKey.length > 0 && raw.idempotencyKey.length <= 200
        ? raw.idempotencyKey
        : '',
    completionIdempotencyKey:
      typeof raw.completionIdempotencyKey === 'string' &&
      raw.completionIdempotencyKey.length > 0 &&
      raw.completionIdempotencyKey.length <= 200
        ? raw.completionIdempotencyKey
        : null,
    syncStatus,
    attempts: isNonNegativeInteger(raw.attempts) ? raw.attempts : 0,
    lastErrorCode: typeof raw.lastErrorCode === 'string' ? raw.lastErrorCode.slice(0, 64) : null,
    queuedAt: typeof raw.queuedAt === 'string' ? raw.queuedAt.slice(0, 64) : '',
  };
}

function totalBytes(entries: UnsyncedEntry[]): number {
  return entries.reduce((sum, entry) => sum + measurePayloadBytes(entry.record), 0);
}

export function createUnsyncedCache(storageOverride?: StorageLike): UnsyncedCache {
  const storage = resolveStorage(storageOverride);
  let dropped = 0;

  const load = (): UnsyncedEntry[] => {
    const raw = readJson(storage, UNSYNCED_CACHE_KEY);
    if (!Array.isArray(raw)) {
      if (raw !== null) dropped += 1;
      return [];
    }
    const entries: UnsyncedEntry[] = [];
    for (const item of raw) {
      const entry = revalidateEntry(item);
      if (entry === null) {
        dropped += 1;
        continue;
      }
      if (entry.idempotencyKey.length === 0) {
        // A queue entry without a usable key would break idempotent retries;
        // treat as invalid rather than sending a keyless mutation.
        dropped += 1;
        continue;
      }
      entries.push(entry);
    }
    return entries;
  };

  const persist = (entries: UnsyncedEntry[]): boolean =>
    writeJson(storage, UNSYNCED_CACHE_KEY, entries);

  return {
    list() {
      const entries = load();
      if (entries.length !== rawCountOf(storage)) {
        // Persist the cleaned view when validation dropped anything.
        persist(entries);
      }
      return [...entries].sort((a, b) => (a.queuedAt < b.queuedAt ? 1 : -1));
    },

    upsert(entry) {
      const deserialized = deserializeSession(entry.record);
      if (!deserialized.ok) {
        return { ok: false, reason: 'full' };
      }
      const canonical = { ...entry, record: serializeSession(deserialized.session) };

      let entries = load();
      entries = entries.filter((item) => item.sessionId !== canonical.sessionId);

      let evicted: UnsyncedEntry | null = null;
      const withRoom = (): boolean =>
        entries.length < MAX_UNSYNCED_ENTRIES &&
        totalBytes(entries) + measurePayloadBytes(canonical.record) <= MAX_UNSYNCED_TOTAL_BYTES;

      if (!withRoom()) {
        // Evict oldest plain saves (never completions of finished games).
        const evictable = [...entries]
          .filter((item) => item.completion === null)
          .sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : 1));
        for (const candidate of evictable) {
          evicted = candidate;
          entries = entries.filter((item) => item.sessionId !== candidate.sessionId);
          if (withRoom()) break;
        }
      }
      if (!withRoom()) {
        // Only protected completions remain: surface the failure (no silent
        // loss of finished games, REQ-088).
        return { ok: false, reason: 'full' };
      }

      entries.push(canonical);
      persist(entries);
      return { ok: true, evicted };
    },

    update(sessionId, patch) {
      const entries = load();
      const index = entries.findIndex((item) => item.sessionId === sessionId);
      if (index === -1) return null;
      const merged: UnsyncedEntry = { ...entries[index], ...patch, sessionId };
      const check = deserializeSession(merged.record);
      if (!check.ok) return null;
      entries[index] = merged;
      persist(entries);
      return merged;
    },

    remove(sessionId) {
      const entries = load().filter((item) => item.sessionId !== sessionId);
      persist(entries);
    },

    get(sessionId) {
      return load().find((item) => item.sessionId === sessionId) ?? null;
    },

    clear() {
      persist([]);
    },

    count() {
      return load().length;
    },

    droppedInvalidCount() {
      return dropped;
    },
  };
}

function rawCountOf(storage: StorageLike): number {
  const raw = readJson(storage, UNSYNCED_CACHE_KEY);
  return Array.isArray(raw) ? raw.length : 0;
}
