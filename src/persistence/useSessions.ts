// React bindings for the persistence layer (REQ-052/053/055/057).
//
// `useSessionSync` exposes the sync engine snapshot to the autosave UI
// (Save & exit button, sync badge, conflict prompt). `useSessions` is the
// container for <SessionList>: server list + local unsynced entries + guest
// draft, with resume/delete/retry operations. All network traffic goes
// through src/api (same-origin, CSRF); nothing here handles tokens, and no
// token ever reaches web-storage through these paths.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { deleteSession as apiDeleteSession, getSession, listSessions } from '../api/sessions';
import type { ServerSessionSummary } from '../api/sessions';
import { messageForCode } from '../api/errors';
import { clearGuestDraft, loadGuestDraft } from './guestDraft';
import { deserializeSession } from '../state/serializer';
import type { SessionSync, SyncOutcome, SyncSnapshot, ConflictResolution } from './sessionSync';
import type { UnsyncedEntry } from './offlineCache';
import type { SessionState } from '../types';

/** Engine snapshot as React state (React 18 `useSyncExternalStore`). */
export function useSessionSync(sync: SessionSync): {
  snapshot: SyncSnapshot;
  flushNow: (session: SessionState) => Promise<SyncOutcome>;
  resolveConflict: (choice: 'overwrite' | 'server') => Promise<ConflictResolution>;
  retryUnsynced: () => Promise<void>;
} {
  const subscribe = useCallback((onChange: () => void) => sync.subscribe(onChange), [sync]);
  const getSnapshot = useCallback(() => sync.getSnapshot(), [sync]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    snapshot,
    flushNow: sync.flushNow,
    resolveConflict: sync.resolveConflict,
    retryUnsynced: sync.retryUnsynced,
  };
}

export type SessionItemKind = 'server' | 'unsynced' | 'draft';
export type SessionItemSyncLabel = 'synced' | 'unsynced' | 'failed' | 'local';

/** The pseudo-id used by the list for the single local guest draft. */
export const GUEST_DRAFT_ITEM_ID = 'guest-draft';

export interface SessionItem {
  kind: SessionItemKind;
  sessionId: string;
  size: number;
  difficulty?: 'easy' | 'hard';
  variant?: 'classic' | 'anti_knight';
  elapsedMs: number;
  updatedAt: string;
  isComplete: boolean;
  syncLabel: SessionItemSyncLabel;
}

export type ResumeResult =
  | { ok: true; session: SessionState; version: number | null }
  | { ok: false; code: string };

function errorCodeOf(err: unknown): string {
  if (err instanceof Error && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return 'INTERNAL_ERROR';
}

function summarise(entry: UnsyncedEntry): SessionItem {
  return {
    kind: 'unsynced',
    sessionId: entry.sessionId,
    size: entry.record.size,
    difficulty: entry.record.difficulty,
    variant: entry.record.variant,
    elapsedMs: entry.record.elapsedMs,
    updatedAt: entry.record.updatedAt || entry.queuedAt,
    isComplete: entry.completion !== null,
    syncLabel: entry.syncStatus,
  };
}

export function buildSessionItems(
  serverItems: ServerSessionSummary[],
  unsynced: UnsyncedEntry[],
  draft: SessionState | null
): SessionItem[] {
  const items: SessionItem[] = [];
  const seen = new Set<string>();

  for (const entry of unsynced) {
    items.push(summarise(entry));
    seen.add(entry.sessionId);
  }
  for (const summary of serverItems) {
    if (seen.has(summary.sessionId)) continue; // newest local copy wins
    items.push({
      kind: 'server',
      sessionId: summary.sessionId,
      size: summary.size,
      difficulty: summary.difficulty,
      elapsedMs: summary.elapsedMs,
      updatedAt: summary.updatedAt,
      isComplete: summary.isComplete,
      syncLabel: 'synced',
    });
    seen.add(summary.sessionId);
  }
  if (draft !== null && !seen.has(GUEST_DRAFT_ITEM_ID)) {
    items.push({
      kind: 'draft',
      sessionId: GUEST_DRAFT_ITEM_ID,
      size: draft.size,
      difficulty: draft.difficulty,
      variant: draft.variant,
      elapsedMs: draft.elapsedMs,
      updatedAt: draft.updatedAt,
      isComplete: draft.isComplete,
      syncLabel: 'local',
    });
  }
  return items;
}

export interface UseSessionsOptions {
  sync: SessionSync;
  isSignedIn: () => boolean;
  /** Notified after any list mutation (delete/retry) so callers can refresh. */
  onChanged?: () => void;
}

export interface UseSessionsResult {
  items: SessionItem[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  resume: (item: SessionItem) => Promise<ResumeResult>;
  remove: (item: SessionItem) => Promise<{ ok: boolean; code?: string }>;
  retrySync: () => Promise<void>;
}

/** Container state for <SessionList> (REQ-053). */
export function useSessions(options: UseSessionsOptions): UseSessionsResult {
  const { sync } = options;
  const [serverItems, setServerItems] = useState<ServerSessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, bump] = useState(0);
  const mountedRef = useRef(true);
  const onChangedRef = useRef(options.onChanged);
  onChangedRef.current = options.onChanged;
  // Identity-stable reads: callers commonly pass inline closures; depending on
  // their identity would re-trigger reload() on every render (fetch loop).
  const isSignedInRef = useRef(options.isSignedIn);
  isSignedInRef.current = options.isSignedIn;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    if (!isSignedInRef.current()) {
      setServerItems([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const page = await listSessions({ status: 'active' });
      if (!mountedRef.current) return;
      setServerItems(page.items);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(messageForCode(errorCodeOf(err)));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    return sync.subscribe(() => bump((n) => n + 1));
  }, [reload, sync]);

  const resume = useCallback(async (item: SessionItem): Promise<ResumeResult> => {
    if (item.kind === 'draft') {
      const loaded = loadGuestDraft();
      if (loaded.status === 'draft') {
        return { ok: true, session: loaded.session, version: null };
      }
      return { ok: false, code: loaded.status === 'invalid' ? loaded.error.code : 'NOT_FOUND' };
    }
    if (item.kind === 'unsynced') {
      // Parked entry that never synced successfully: `getSession` would 404,
      // so prefer the local record (REQ-055 offline resume).
      const entry = sync.unsyncedEntries().find((e) => e.sessionId === item.sessionId);
      if (entry !== undefined) {
        const parsed = deserializeSession(entry.record);
        if (parsed.ok) {
          return { ok: true, session: parsed.session, version: entry.baseVersion };
        }
      }
    }
    try {
      const loaded = await getSession(item.sessionId);
      return { ok: true, session: loaded.session, version: loaded.version };
    } catch (err) {
      return { ok: false, code: errorCodeOf(err) };
    }
  }, [sync]);

  const remove = useCallback(
    async (item: SessionItem): Promise<{ ok: boolean; code?: string }> => {
      if (item.kind === 'draft') {
        // Explicit, already-confirmed user action: drop the local draft.
        clearGuestDraft();
        onChangedRef.current?.();
        bump((n) => n + 1);
        return { ok: true };
      }
      const local = sync.unsyncedEntries().find((entry) => entry.sessionId === item.sessionId);
      try {
        if (isSignedInRef.current()) {
          await apiDeleteSession(item.sessionId);
        }
        if (local !== undefined) sync.abandonUnsynced(item.sessionId);
        onChangedRef.current?.();
        return { ok: true };
      } catch (err) {
        if (errorCodeOf(err) === 'NOT_FOUND' && local !== undefined) {
          // Never synced to the server: deleting locally is sufficient.
          sync.abandonUnsynced(item.sessionId);
          onChangedRef.current?.();
          return { ok: true };
        }
        return { ok: false, code: errorCodeOf(err) };
      }
    },
    [sync]
  );

  const retrySync = useCallback(async () => {
    await sync.retryUnsynced();
    await reload();
  }, [sync, reload]);

  const draftResult = loadGuestDraft();
  const items = buildSessionItems(
    serverItems,
    sync.unsyncedEntries(),
    draftResult.status === 'draft' ? draftResult.session : null
  );

  return { items, loading, error, reload, resume, remove, retrySync };
}
