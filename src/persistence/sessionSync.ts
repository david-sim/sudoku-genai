// Session sync engine (REQ-050/052/053/055/056/057/088/089/091(7)).
//
// Pure-logic module (no React): the UI wrapper is `useSessionSync.ts`. The
// engine owns one *tracked* session at a time plus a bounded offline cache:
//
//  - Guests never hit the network: every debounced autosave writes the local
//    guest draft (validated through src/state/serializer.ts, 64 KB cap).
//  - Signed-in play PUTs /api/v1/sessions/{id} with optimistic `expectedVersion`
//    and a per-attempt `Idempotency-Key` (reused for retries of the same
//    parked record, so replays can never double-write, REQ-056).
//  - Autosave fires at most `debounceMs` (default 8 s ≤ the 10 s bound,
//    REQ-052) after the last committed move; `flushNow()` is the immediate
//    "Save & exit" path and additionally submits completion for finished
//    games (the BFF re-verifies; the client never asserts validity).
//  - Offline / 5xx / 429 / 401: the snapshot is parked in the unsynced cache,
//    labelled `unsynced`/`reauth`, retried on `retryUnsynced()` (e.g. after
//    the browser `online` event). A finished game parked with a `completion`
//    is retried save-then-complete and is never silently discarded.
//  - 409 VERSION_CONFLICT surfaces a deterministic conflict with the
//    server's current version; the user picks last-write-wins (`overwrite`)
//    or the server copy (`server`). Nothing is auto-discarded.
//  - The unsynced cache is a protected cache: `registerProtectedCacheCleaner`
//    makes sign-out wipe it, while the guest draft survives (REQ-044/046).

import type { SessionState } from '../types';
import type { SavedSessionV2 } from '../types';
import { serializeSession } from '../state/serializer';
import { isCanonicalUuidV4 } from '../state/validation';
import {
  completeSession,
  getSession,
  newIdempotencyKey,
  putSession,
  SessionConflictError,
} from '../api/sessions';
import type { LoadedSession, VersionConflictInfo } from '../api/sessions';
import { ApiError, isApiError } from '../api/errors';
import { registerProtectedCacheCleaner } from '../api/client';
import { createUnsyncedCache } from './offlineCache';
import type { UnsyncedCache, UnsyncedEntry } from './offlineCache';
import { saveGuestDraft } from './guestDraft';
import { resolveStorage } from './storage';
import type { StorageLike } from './storage';

/** REQ-052: persist after each committed move, debounced ≤ 10 s. */
export const DEFAULT_AUTOSAVE_DEBOUNCE_MS = 8000;
export const MAX_AUTOSAVE_DEBOUNCE_MS = 10000;

export type SyncState =
  | 'idle'
  | 'local'
  | 'pending'
  | 'saving'
  | 'synced'
  | 'unsynced'
  | 'failed'
  | 'conflict'
  | 'reauth'
  | 'rejected';

export interface SyncSnapshot {
  sessionId: string | null;
  state: SyncState;
  /** Entries parked in the local unsynced cache (labels in the session list). */
  pendingUnsynced: number;
  conflict: VersionConflictInfo | null;
  lastSyncedAt: string | null;
  /** ApiError code of the last failure (fixed copy is rendered, never raw). */
  lastError: string | null;
}

export type SyncOutcome =
  | { ok: true; status: 'synced' | 'local'; version: number | null }
  | { ok: false; status: SyncState; code: string };

export type ConflictResolution =
  | { ok: true; kind: 'kept-local'; session: null }
  | { ok: true; kind: 'used-server'; session: SessionState }
  | { ok: false; code: string };

export interface SessionSyncOptions {
  isSignedIn: () => boolean;
  storage?: StorageLike;
  /** Test seam; always clamped to ≤ MAX_AUTOSAVE_DEBOUNCE_MS. */
  debounceMs?: number;
  now?: () => Date;
  /** Client-generated canonical UUIDv4 (spec §4.4: ids are client-made). */
  createSessionId?: () => string;
  /** Test seam for the event source (defaults to window when present). */
  onlineTarget?: { addEventListener: (type: string, cb: () => void) => void; removeEventListener?: (type: string, cb: () => void) => void };
}

export interface SessionSync {
  subscribe(listener: (snapshot: SyncSnapshot) => void): () => void;
  getSnapshot(): SyncSnapshot;
  /** Attach a session (new or resumed). `serverVersion` = current BFF version. */
  begin(session: SessionState, serverVersion?: number | null): void;
  /** Detach the tracked session (Save & exit / back to setup). */
  end(): void;
  /** Signal one committed move (starts/re-arms the autosave debounce). */
  notifyMove(session: SessionState): void;
  /** Immediate autosave ("Save & exit" path). Also submits completion. */
  flushNow(session: SessionState): Promise<SyncOutcome>;
  /** Retry every parked unsynced entry (online event / manual). */
  retryUnsynced(): Promise<void>;
  /** Deterministic 409 resolution: last-write-wins or adopt the server copy. */
  resolveConflict(choice: 'overwrite' | 'server'): Promise<ConflictResolution>;
  /** Entries currently parked (for the session list's sync labels). */
  unsyncedEntries(): UnsyncedEntry[];
  /** Drop a parked entry after the user explicitly deletes that session. */
  abandonUnsynced(sessionId: string): void;
  dispose(): void;
}

function initialSnapshot(): SyncSnapshot {
  return {
    sessionId: null,
    state: 'idle',
    pendingUnsynced: 0,
    conflict: null,
    lastSyncedAt: null,
    lastError: null,
  };
}

/** Client-generated canonical UUIDv4 for new sessions (spec §4.4). Shared by
 * the engine's fallback id path and the App so a game has a stable id from
 * the very first move. */
export function newClientSessionId(): string {
  const uuid = globalThis.crypto?.randomUUID;
  if (typeof uuid === 'function') {
    const value = uuid.call(globalThis.crypto);
    if (isCanonicalUuidV4(value)) return value;
  }
  // Deterministic-enough v4 fallback (jsdom without SubtleCrypto etc.).
  const hex = (length: number): string =>
    Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${((8 + Math.floor(Math.random() * 4))).toString(16)}${hex(3)}-${hex(12)}`;
}

/** Errors that mean "try again later, keep the data" (offline bucket). */
function isTransient(err: unknown): boolean {
  if (!isApiError(err)) return false;
  return (
    err.offline ||
    err.code === 'NETWORK_ERROR' ||
    err.code === 'RATE_LIMITED' ||
    err.code === 'DEPENDENCY_UNAVAILABLE' ||
    err.code === 'INTERNAL_ERROR' ||
    err.status >= 500
  );
}

function isReauthError(err: unknown): boolean {
  return (
    isApiError(err) &&
    (err.code === 'REAUTH_REQUIRED' || err.code === 'AUTH_REQUIRED' || err.status === 401)
  );
}

export function createSessionSync(options: SessionSyncOptions): SessionSync {
  const storage = resolveStorage(options.storage);
  const now = options.now ?? (() => new Date());
  const createSessionId = options.createSessionId ?? newClientSessionId;
  const debounceMs = Math.min(
    MAX_AUTOSAVE_DEBOUNCE_MS,
    Math.max(0, options.debounceMs ?? DEFAULT_AUTOSAVE_DEBOUNCE_MS)
  );
  const cache: UnsyncedCache = createUnsyncedCache(storage);

  let snapshot: SyncSnapshot = initialSnapshot();
  const listeners = new Set<(next: SyncSnapshot) => void>();

  let trackedSessionId: string | null = null;
  let serverVersion: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<SyncOutcome> | null = null;
  let trailingState: SessionState | null = null;

  const setSnapshot = (patch: Partial<SyncSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch {
        // Listener isolation: UI errors never break the sync path.
      }
    }
  };

  const detachCleaner = registerProtectedCacheCleaner(() => {
    // Sign-out wipes protected caches (unsynced account records + tracked
    // session). The guest draft is untouched (REQ-044/046).
    cancelTimer();
    cache.clear();
    trackedSessionId = null;
    serverVersion = null;
    snapshot = initialSnapshot();
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch {
        // Isolated.
      }
    }
  });

  function cancelTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function touchTimestamp(state: SessionState): SessionState {
    return { ...state, updatedAt: now().toISOString() };
  }

  /** Guest path: validated local draft write, no network. */
  function persistLocal(state: SessionState): SyncOutcome {
    try {
      const result = saveGuestDraft(state, { storage, now });
      if (!result.persisted) {
        setSnapshot({
          state: 'failed',
          lastError: 'STORAGE_UNAVAILABLE',
          conflict: null,
        });
        return { ok: false, status: 'failed', code: 'STORAGE_UNAVAILABLE' };
      }
      setSnapshot({ state: 'local', conflict: null, lastError: null });
      return { ok: true, status: 'local', version: null };
    } catch (error) {
      const code = apiCodeOf(error);
      setSnapshot({ state: 'failed', lastError: code, conflict: null });
      return { ok: false, status: 'failed', code };
    }
  }

  function apiCodeOf(error: unknown): string {
    if (isApiError(error)) return error.code;
    if (error instanceof Error && error.name === 'SessionValidationError') {
      return (error as { code?: string }).code ?? 'INVALID_SESSION';
    }
    return 'INTERNAL_ERROR';
  }

  /** True when the parked entry represents the SAME logical attempt (identical
   * record body). Retrying the identical body with the identical
   * Idempotency-Key is what makes replays safe; a changed body MUST get a
   * fresh key (the BFF answers 409 IDEMPOTENCY_CONFLICT on key reuse with a
   * different fingerprint). */
  function sameAttemptAs(existing: UnsyncedEntry | null, record: SavedSessionV2): boolean {
    return existing !== null && existing.record.updatedAt === record.updatedAt;
  }

  /** Park the snapshot in the unsynced cache (bounded, validated).
   * `attemptIdempotencyKey` is the key the failed request actually carried:
   * the transport may have died after the server processed it, so the retry
   * MUST replay under the same key (REQ-056). A different body gets a fresh
   * key instead. */
  function park(
    state: SessionState,
    sessionId: string,
    completion: UnsyncedEntry['completion'],
    lastErrorCode: string,
    attemptIdempotencyKey: string
  ): void {
    let record: SavedSessionV2;
    try {
      record = serializeSession({ ...state, sessionId });
    } catch {
      return; // already surfaced by the caller; nothing valid to park
    }
    const existing = cache.get(sessionId);
    const entry: UnsyncedEntry = {
      sessionId,
      record,
      baseVersion: existing?.baseVersion ?? serverVersion ?? null,
      completion: completion ?? existing?.completion ?? null,
      idempotencyKey: sameAttemptAs(existing, record)
        ? (existing as UnsyncedEntry).idempotencyKey
        : attemptIdempotencyKey,
      completionIdempotencyKey: existing?.completionIdempotencyKey ?? null,
      syncStatus: 'unsynced',
      attempts: (existing?.attempts ?? 0) + (existing ? 1 : 0),
      lastErrorCode: lastErrorCode.slice(0, 64),
      queuedAt: existing?.queuedAt ?? now().toISOString(),
    };
    const result = cache.upsert(entry);
    setSnapshot({
      state: result.ok ? 'unsynced' : 'failed',
      pendingUnsynced: cache.list().length,
      lastError: lastErrorCode.slice(0, 64),
    });
  }

  async function syncRecord(sessionId: string, state: SessionState): Promise<SyncOutcome> {
    const existing = cache.get(sessionId);
    const expectedVersion = existing?.baseVersion ?? serverVersion ?? 0;

    let record: SavedSessionV2;
    try {
      record = serializeSession({ ...state, sessionId, ...(serverVersion !== null ? { version: serverVersion } : {}) });
    } catch (error) {
      // Oversized/invalid record: keep a local copy, surface visibly.
      saveGuestDraft(state, { storage, now });
      const code = apiCodeOf(error);
      setSnapshot({ state: 'failed', lastError: code, conflict: null });
      return { ok: false, status: 'failed', code };
    }

    // Reuse the parked attempt key ONLY for a byte-identical retry; a changed
    // record (or version) must carry a fresh key so the BFF's idempotency
    // replay never mistakes it for the previous attempt (§4.6).
    const idemKey = sameAttemptAs(existing, record) &&
      (existing as UnsyncedEntry).baseVersion === (expectedVersion > 0 ? expectedVersion : null)
      ? (existing as UnsyncedEntry).idempotencyKey
      : newIdempotencyKey();

    let completionKeyUsed: string | null = null;
    try {
      const result = await putSession(sessionId, record, { expectedVersion, idempotencyKey: idemKey });
      serverVersion = result.version;
      let completionCode: string | null = null;

      if (state.isComplete) {
        const completionKey = existing?.completionIdempotencyKey ?? newIdempotencyKey();
        completionKeyUsed = completionKey;
        try {
          await completeSession(sessionId, {
            expectedVersion: result.version ?? expectedVersion,
            idempotencyKey: completionKey,
            elapsedMs: state.elapsedMs,
            ...(state.mistakes !== undefined ? { mistakes: state.mistakes } : {}),
            ...(state.hintsUsed !== undefined ? { hintsUsed: state.hintsUsed } : {}),
          });
        } catch (error) {
          if (isTransient(error) || isReauthError(error)) {
            // Park WITH completion intent so the finished game is retried.
            completionCode = apiCodeOf(error);
          } else {
            // Server rejected the completion claim (422/400): keep the save
            // (already stored) but surface the rejection. Never silent.
            const code = apiCodeOf(error);
            cache.update(sessionId, { completion: null });
            setSnapshot({ state: 'rejected', lastError: code, conflict: null });
            return { ok: false, status: 'rejected', code };
          }
        }
      }

      cache.remove(sessionId);
      if (completionCode !== null) {
        // Save succeeded, completion deferred: keep an entry carrying ONLY
        // the completion so retry finishes it.
        const stillEntry: UnsyncedEntry = {
          sessionId,
          record,
          baseVersion: result.version,
          completion: {
            expectedVersion: result.version ?? expectedVersion,
            elapsedMs: state.elapsedMs,
            ...(state.mistakes !== undefined ? { mistakes: state.mistakes } : {}),
            ...(state.hintsUsed !== undefined ? { hintsUsed: state.hintsUsed } : {}),
          },
          idempotencyKey: newIdempotencyKey(),
          completionIdempotencyKey: completionKeyUsed ?? newIdempotencyKey(),
          syncStatus: 'unsynced',
          attempts: 0,
          lastErrorCode: completionCode.slice(0, 64),
          queuedAt: now().toISOString(),
        };
        cache.upsert(stillEntry);
        setSnapshot({
          state: 'unsynced',
          pendingUnsynced: cache.list().length,
          lastError: completionCode,
          conflict: null,
        });
        return { ok: false, status: 'unsynced', code: completionCode };
      }

      setSnapshot({
        state: 'synced',
        pendingUnsynced: cache.list().length,
        conflict: null,
        lastError: null,
        lastSyncedAt: result.updatedAt ?? now().toISOString(),
      });
      return { ok: true, status: 'synced', version: result.version };
    } catch (error) {
      if (error instanceof SessionConflictError) {
        // Park the local snapshot so a crash before resolution cannot lose
        // it (a finished game especially), then surface the explicit choice.
        park(state, sessionId, state.isComplete ? completionRequestOf(state) : null, 'VERSION_CONFLICT', idemKey);
        setSnapshot({
          state: 'conflict',
          conflict: error.conflict,
          lastError: 'VERSION_CONFLICT',
        });
        return { ok: false, status: 'conflict', code: 'VERSION_CONFLICT' };
      }
      if (isReauthError(error)) {
        park(state, sessionId, state.isComplete ? completionRequestOf(state) : null, 'REAUTH_REQUIRED', idemKey);
        setSnapshot({ state: 'reauth', conflict: null, lastError: 'REAUTH_REQUIRED' });
        return { ok: false, status: 'reauth', code: 'REAUTH_REQUIRED' };
      }
      if (isTransient(error)) {
        park(state, sessionId, state.isComplete ? completionRequestOf(state) : null, apiCodeOf(error), idemKey);
        return { ok: false, status: 'unsynced', code: apiCodeOf(error) };
      }
      // 4xx protocol rejections (VALIDATION_FAILED, PAYLOAD_TOO_LARGE,
      // UNSUPPORTED_*): park for visibility + local fallback copy.
      saveGuestDraft(state, { storage, now });
      park(state, sessionId, null, apiCodeOf(error), idemKey);
      const code = apiCodeOf(error);
      setSnapshot({ state: 'failed', lastError: code, conflict: null });
      return { ok: false, status: 'failed', code };
    }
  }

  function completionRequestOf(state: SessionState): UnsyncedEntry['completion'] {
    return {
      expectedVersion: serverVersion ?? 0,
      elapsedMs: state.elapsedMs,
      ...(state.mistakes !== undefined ? { mistakes: state.mistakes } : {}),
      ...(state.hintsUsed !== undefined ? { hintsUsed: state.hintsUsed } : {}),
    };
  }

  async function runFlush(state: SessionState): Promise<SyncOutcome> {
    if (!options.isSignedIn()) {
      return persistLocal(state);
    }

    let sessionId = state.sessionId ?? trackedSessionId;
    if (sessionId === null || !isCanonicalUuidV4(sessionId)) {
      // Client generates the canonical UUIDv4 for idempotent creation.
      sessionId = createSessionId();
    }
    if (trackedSessionId === null) trackedSessionId = sessionId;

    setSnapshot({ sessionId, state: 'saving', conflict: null });
    return syncRecord(sessionId, state);
  }

  const onOnline = (): void => {
    void retryUnsynced();
  };
  let onlineAttached = false;
  const eventTarget =
    options.onlineTarget ??
    (typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? (window as unknown as NonNullable<SessionSyncOptions['onlineTarget']>) : null);
  if (eventTarget !== null) {
    eventTarget.addEventListener('online', onOnline);
    onlineAttached = true;
  }

  async function retryUnsynced(): Promise<void> {
    const entries = [...cache.list()].reverse(); // oldest first
    let sawConflict = false;
    let sawReauth = false;

    for (const entry of entries) {
      const expectedVersion = entry.baseVersion ?? 0;
      try {
        const result = await putSession(entry.sessionId, entry.record, {
          expectedVersion,
          idempotencyKey: entry.idempotencyKey,
        });
        let completionPending = false;
        if (entry.completion !== null) {
          const completionKey = entry.completionIdempotencyKey ?? newIdempotencyKey();
          try {
            await completeSession(entry.sessionId, {
              expectedVersion: result.version ?? expectedVersion,
              idempotencyKey: completionKey,
              elapsedMs: entry.completion.elapsedMs,
              ...(entry.completion.mistakes !== undefined ? { mistakes: entry.completion.mistakes } : {}),
              ...(entry.completion.hintsUsed !== undefined ? { hintsUsed: entry.completion.hintsUsed } : {}),
            });
          } catch (error) {
            if (isReauthError(error)) {
              sawReauth = true;
              cache.update(entry.sessionId, {
                baseVersion: result.version,
                completionIdempotencyKey: completionKey,
                lastErrorCode: 'REAUTH_REQUIRED',
              });
              completionPending = true;
            } else if (isTransient(error)) {
              cache.update(entry.sessionId, { baseVersion: result.version, completionIdempotencyKey: completionKey, attempts: entry.attempts + 1 });
              completionPending = true;
            } else {
              // Rejected completion claim: drop the intent but keep nothing
              // silently — the code is surfaced; the save itself succeeded.
              cache.remove(entry.sessionId);
              setSnapshot({ lastError: apiCodeOf(error), state: entry.sessionId === trackedSessionId ? 'rejected' : snapshot.state });
            }
          }
          if (!completionPending) cache.remove(entry.sessionId);
        } else {
          cache.remove(entry.sessionId);
        }
        if (entry.sessionId === trackedSessionId) {
          serverVersion = result.version;
          setSnapshot({
            state: 'synced',
            pendingUnsynced: cache.list().length,
            conflict: null,
            lastError: null,
            lastSyncedAt: result.updatedAt ?? now().toISOString(),
          });
        }
      } catch (error) {
        if (error instanceof SessionConflictError) {
          sawConflict = true;
          cache.update(entry.sessionId, {
            baseVersion: error.conflict.serverVersion,
            lastErrorCode: 'VERSION_CONFLICT',
            syncStatus: 'failed',
            attempts: entry.attempts + 1,
          });
          if (entry.sessionId === trackedSessionId) {
            setSnapshot({ state: 'conflict', conflict: error.conflict, lastError: 'VERSION_CONFLICT' });
          }
          continue;
        }
        if (isReauthError(error)) {
          sawReauth = true;
          cache.update(entry.sessionId, { syncStatus: 'unsynced', lastErrorCode: 'REAUTH_REQUIRED', attempts: entry.attempts + 1 });
          continue;
        }
        if (isTransient(error)) {
          cache.update(entry.sessionId, { syncStatus: 'unsynced', attempts: entry.attempts + 1, lastErrorCode: apiCodeOf(error) });
          continue;
        }
        cache.update(entry.sessionId, { syncStatus: 'failed', attempts: entry.attempts + 1, lastErrorCode: apiCodeOf(error) });
      }
    }

    const pending = cache.list().length;
    setSnapshot({
      pendingUnsynced: pending,
      state:
        pending === 0
          ? sawReauth
            ? 'reauth'
            : trackedSessionId !== null
              ? 'synced'
              : 'idle'
          : sawConflict && snapshot.state !== 'conflict'
            ? 'conflict'
            : sawReauth && snapshot.state !== 'conflict'
              ? 'reauth'
              : snapshot.state === 'conflict' ||
                  snapshot.state === 'reauth' ||
                  snapshot.state === 'rejected'
                ? snapshot.state
                : 'unsynced',
      lastError: sawConflict
        ? 'VERSION_CONFLICT'
        : sawReauth
          ? 'REAUTH_REQUIRED'
          : snapshot.lastError,
    });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot() {
      return snapshot;
    },

    begin(session, version = null) {
      cancelTimer();
      trackedSessionId = session.sessionId ?? null;
      serverVersion = version;
      setSnapshot({
        sessionId: trackedSessionId,
        state: options.isSignedIn() ? 'idle' : 'local',
        conflict: null,
        lastError: null,
        pendingUnsynced: cache.list().length,
      });
    },

    end() {
      cancelTimer();
      trackedSessionId = null;
      serverVersion = null;
      setSnapshot({ sessionId: null, state: 'idle', conflict: null });
    },

    notifyMove(session) {
      trailingState = session;
      cancelTimer();
      if (snapshot.state !== 'pending' && !flushing) {
        setSnapshot({
          sessionId: session.sessionId ?? trackedSessionId,
          state: 'pending',
        });
      } else {
        setSnapshot({ state: 'pending', sessionId: session.sessionId ?? trackedSessionId });
      }
      timer = setTimeout(() => {
        timer = null;
        const latest = trailingState;
        if (latest === null) return;
        flushing = runFlush(touchTimestamp(latest)).finally(() => {
          flushing = null;
        });
      }, debounceMs);
    },

    async flushNow(session) {
      trailingState = null;
      cancelTimer();
      const inFlight = flushing;
      if (inFlight !== null) {
        await inFlight.catch(() => undefined);
      }
      flushing = runFlush(touchTimestamp(session));
      try {
        return await flushing;
      } finally {
        flushing = null;
      }
    },

    retryUnsynced: () => retryUnsynced(),

    async resolveConflict(choice) {
      const sessionId = trackedSessionId;
      if (sessionId === null) return { ok: false, code: 'INVALID_SESSION' };
      try {
        const loaded: LoadedSession = await getSession(sessionId);
        if (choice === 'server') {
          // Explicit user choice: adopt the server copy; the parked local
          // record is released only now (nothing discarded silently).
          cache.remove(sessionId);
          serverVersion = loaded.version;
          setSnapshot({
            state: 'synced',
            conflict: null,
            lastError: null,
            pendingUnsynced: cache.list().length,
          });
          return { ok: true, kind: 'used-server', session: loaded.session };
        }
        // last-write-wins: re-PUT the newest local snapshot over the server's
        // CURRENT version (freshly read above) using a fresh idempotency key.
        serverVersion = loaded.version;
        if (cache.get(sessionId) !== null) {
          // The parked attempt targeted the old version; a resolution PUT is
          // a NEW attempt (different body/version) and needs a fresh key.
          cache.update(sessionId, {
            baseVersion: loaded.version,
            idempotencyKey: newIdempotencyKey(),
          });
        }
        const latest = trailingState ?? loaded.session;
        const outcome = await syncRecord(sessionId, touchTimestamp(latest));
        if (outcome.ok) {
          setSnapshot({ conflict: null, state: 'synced' });
          return { ok: true, kind: 'kept-local', session: null };
        }
        return { ok: false, code: outcome.code };
      } catch (error) {
        return { ok: false, code: apiCodeOf(error) };
      }
    },

    unsyncedEntries() {
      return cache.list();
    },

    abandonUnsynced(sessionId) {
      cache.remove(sessionId);
      setSnapshot({ pendingUnsynced: cache.list().length });
    },

    dispose() {
      cancelTimer();
      listeners.clear();
      detachCleaner();
      if (eventTarget !== null && onlineAttached) {
        try {
          eventTarget.removeEventListener?.('online', onOnline);
        } catch {
          // ignore
        }
        onlineAttached = false;
      }
    },
  };
}

// Re-exported for tests/consumers that only need the error taxonomy.
export { ApiError };
