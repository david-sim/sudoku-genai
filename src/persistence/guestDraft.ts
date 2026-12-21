// Guest draft persistence (REQ-050/052/057/089; REQ-044/046 boundaries).
//
// The guest draft is the crash-recovery snapshot for signed-out play:
// - written through src/state/serializer.ts (allowlist validation, move
//   truncation at RETAINED_MOVES_LIMIT, 65,536 B cap) so a corrupt or hostile
//   value can never be stored *or* loaded unvalidated;
// - kept on sign-out (it is guest data, not a protected cache);
// - never contains tokens or account data.

import type { SessionState, GuestDraftV2, SessionValidationError } from '../types';
import {
  deserializeGuestDraft,
  serializeGuestDraft,
} from '../state/serializer';
import { GUEST_DRAFT_KEY, readJson, remove, resolveStorage, writeJson } from './storage';
import type { StorageLike } from './storage';

export interface GuestDraftStore {
  storage?: StorageLike;
  /** Stamp updatedAt deterministically in tests. */
  now?: () => Date;
}

export type GuestDraftSaveResult =
  | { ok: true; persisted: boolean }
  | { ok: false; persisted: false; error: unknown };

/**
 * Validate + persist the guest's current session as the local draft.
 * A storage failure (quota/disabled) is returned, never thrown: gameplay and
 * autosave continue; the caller surfaces "not saved locally" (REQ-089).
 * Invalid session states throw the typed SessionValidationError (fail-closed).
 */
export function saveGuestDraft(state: SessionState, store: GuestDraftStore = {}): GuestDraftSaveResult {
  const storage = resolveStorage(store.storage);
  const touched: SessionState =
    state.updatedAt.length > 0
      ? state
      : { ...state, updatedAt: (store.now ?? (() => new Date()))().toISOString() };

  // serializeGuestDraft enforces the schema, bounds and payload cap and
  // throws SessionValidationError on any violation.
  const record: GuestDraftV2 = serializeGuestDraft(touched);
  const persisted = writeJson(storage, GUEST_DRAFT_KEY, record);
  return { ok: true, persisted };
}

export type GuestDraftLoadResult =
  | { status: 'empty' }
  | { status: 'invalid'; error: SessionValidationError }
  | { status: 'draft'; session: SessionState };

/**
 * Load and validate the stored draft. Absent entries report `empty`;
 * schema-invalid entries report a typed `invalid` result and are removed
 * (fail-closed, no corruption can reach the game; the caller can surface the
 * rejection reason, REQ-059).
 */
export function loadGuestDraft(store: GuestDraftStore = {}): GuestDraftLoadResult {
  const storage = resolveStorage(store.storage);
  const raw = readJson(storage, GUEST_DRAFT_KEY);
  if (raw === null) return { status: 'empty' };

  const result = deserializeGuestDraft(raw);
  if (!result.ok) {
    // Stored value violates the schema (foreign writer / tampering / future
    // unknown fields): drop it so it can never be half-resumed.
    remove(storage, GUEST_DRAFT_KEY);
    return { status: 'invalid', error: result.error };
  }
  return { status: 'draft', session: result.session };
}

/** True when a local draft exists (used to warn before discarding progress). */
export function hasGuestDraft(store: GuestDraftStore = {}): boolean {
  const storage = resolveStorage(store.storage);
  return readJson(storage, GUEST_DRAFT_KEY) !== null;
}

export function clearGuestDraft(store: GuestDraftStore = {}): void {
  const storage = resolveStorage(store.storage);
  remove(storage, GUEST_DRAFT_KEY);
}
