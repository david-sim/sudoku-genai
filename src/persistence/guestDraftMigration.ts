// Guest-draft → account-session migration engine (REQ-046; caps REQ-053;
// variant fields REQ-091(7)).
//
// Pure logic (no React). The UI wrapper is `src/components/GuestDraftMigration.tsx`.
// Contract (docs/ARCHITECTURE.md §4.3/§4.4/§4.6, docs/REQUIREMENTS.md REQ-046):
//
// - `inspect()` reads the LOCAL guest draft only (src/persistence/guestDraft.ts
//   → serializer-validated) and reports what an import would contain. No
//   network: while signed out the whole module performs zero fetches.
// - `importDraft()` PUTs `/api/v1/sessions/{new-uuid}` with `expectedVersion: 0`
//   (create semantics) under a stable `Idempotency-Key` (REQ-056): the draft
//   NEVER overwrites a server record because a fresh client-generated UUIDv4
//   is minted for the import (REQ-046/050). The guest draft is cleared only
//   after the create is confirmed by the BFF — cancel, dismiss, conflicts and
//   every failure path leave it intact (no silent loss, no silent deletion).
// - A 409 `VERSION_CONFLICT` on the create means the same puzzle already
//   exists for the account: the caller must offer an explicit choice —
//   `resolveConflict('copy')` starts a NEW attempt (fresh UUID + fresh key, so
//   a second copy is created, never an overwrite) or
//   `resolveConflict('server')` abandons the import and keeps the draft.
// - A 409 `SESSION_LIMIT_REACHED` surfaces the 20-active cap (REQ-053) so the
//   UI can tell the user; the draft is kept, nothing is retried silently.
// - Transient failures (offline / 429 / 5xx / 401) keep the SAME attempt
//   (same UUID + same Idempotency-Key + same body) so a "Try again" replays
//   safely instead of creating duplicates (§4.6).
// - Variant fields (classic / anti_knight, variantVersion 1, Anti-Knight only
//   on 9×9/12×12) are re-validated before any network call in addition to the
//   serializer enforcement, and the serialized record carries them verbatim
//   into the PUT (REQ-091(7)).
//
// Token policy: the request goes through the T-009/T-011 primitives
// (`src/api/sessions.ts` → memory-only CSRF + bootstrap). Nothing here reads,
// writes or logs any token, and nothing writes to web storage except the
// guest-draft key owned by src/persistence/guestDraft.ts.

import type { Difficulty, GridSize, SavedSessionV2, SessionState, Variant } from '../types';
import { serializeSession } from '../state/serializer';
import { isCanonicalUuidV4 } from '../state/validation';
import { isApiError } from '../api/errors';
import {
  newIdempotencyKey,
  putSession,
  SessionConflictError,
} from '../api/sessions';
import { clearGuestDraft, loadGuestDraft } from './guestDraft';
import type { GuestDraftStore } from './guestDraft';
import { newClientSessionId } from './sessionSync';
import type { StorageLike } from './storage';

/** REQ-053: at most 20 active sessions per owner; used for the offer copy. */
export const MAX_ACTIVE_SESSIONS = 20;

/** What an import would bring over (rendered by the offer, REQ-046:
 * "the offer states what imports"). */
export interface MigrationDraftSummary {
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
  elapsedMs: number;
  updatedAt: string;
  isComplete: boolean;
  moveCount: number;
}

export type MigrationOutcome =
  /** Confirmed create on the server; the guest draft was cleared. */
  | { status: 'imported'; sessionId: string; version: number | null; updatedAt: string | null }
  /** 409 VERSION_CONFLICT: same-puzzle record exists — user must choose. */
  | { status: 'conflict'; serverVersion: number | null; serverUpdatedAt: string | null }
  /** 409 SESSION_LIMIT_REACHED: the 20-active cap blocks the import (REQ-053). */
  | { status: 'limit' }
  /** The user chose to keep the account's copy: draft preserved, no import. */
  | { status: 'server-kept' }
  /** No (valid) guest draft exists any more — nothing to offer or import. */
  | { status: 'empty' }
  /** Any other failure (REAUTH_REQUIRED / NETWORK_ERROR / RATE_LIMITED / …). */
  | { status: 'failed'; code: string };

export interface GuestDraftMigrationOptions {
  /** Sign-in guard: false must make every network path unreachable (guests
   * never trigger migration traffic, REQ-046 boundary). */
  isSignedIn: () => boolean;
  storage?: StorageLike;
  now?: () => Date;
  /** Client-generated canonical UUIDv4 for the imported session (REQ-046:
   * import always creates a NEW session, never reuses the draft identity). */
  createSessionId?: () => string;
}

export interface GuestDraftMigration {
  /** Validate + describe the local draft (no network, no mutation beyond the
   * existing fail-closed removal of schema-invalid drafts). */
  inspect(): MigrationDraftSummary | null;
  /** Import via PUT (new UUID, expectedVersion 0). Concurrent calls share the
   * in-flight attempt; retries after transient failures replay it. */
  importDraft(): Promise<MigrationOutcome>;
  /** Explicit 409 choice: mint a new copy, or keep the account's version. */
  resolveConflict(choice: 'copy' | 'server'): Promise<MigrationOutcome>;
  /** Abandon the current attempt. The guest draft is NEVER touched here. */
  cancel(): void;
}

interface MigrationAttempt {
  sessionId: string;
  idempotencyKey: string;
  record: SavedSessionV2;
}

/**
 * §4.4 variant rules re-checked client-side before any request (defense in
 * depth; `serializeSession` enforces the same matrix). Returns an allowlisted
 * code, never a raw message.
 */
export function validateVariantFields(
  session: Pick<SessionState, 'size' | 'variant' | 'variantVersion'>
): 'UNSUPPORTED_VARIANT' | null {
  const { size, variant, variantVersion } = session;
  if (variant !== 'classic' && variant !== 'anti_knight') return 'UNSUPPORTED_VARIANT';
  if (variantVersion !== 1) return 'UNSUPPORTED_VARIANT';
  if (variant === 'anti_knight' && size !== 9 && size !== 12) return 'UNSUPPORTED_VARIANT';
  return null;
}

function summarise(session: SessionState): MigrationDraftSummary {
  return {
    size: session.size,
    ...(session.difficulty !== undefined ? { difficulty: session.difficulty } : {}),
    variant: session.variant,
    variantVersion: session.variantVersion,
    elapsedMs: session.elapsedMs,
    updatedAt: session.updatedAt,
    isComplete: session.isComplete,
    moveCount: session.moves.length,
  };
}

/** Map thrown errors onto the fixed outcome taxonomy. Raw server text is
 * already stripped by the API layer; only allowlisted codes pass through. */
function outcomeFromError(error: unknown): MigrationOutcome {
  if (error instanceof SessionConflictError) {
    return {
      status: 'conflict',
      serverVersion: error.conflict.serverVersion,
      serverUpdatedAt: error.conflict.serverUpdatedAt,
    };
  }
  if (isApiError(error)) {
    if (error.code === 'SESSION_LIMIT_REACHED') return { status: 'limit' };
    return { status: 'failed', code: error.code };
  }
  if (error instanceof Error && error.name === 'SessionValidationError') {
    const code = (error as { code?: unknown }).code;
    return {
      status: 'failed',
      code: typeof code === 'string' && code.length > 0 && code.length <= 64 ? code : 'INVALID_SESSION',
    };
  }
  return { status: 'failed', code: 'INTERNAL_ERROR' };
}

export function createGuestDraftMigration(
  options: GuestDraftMigrationOptions
): GuestDraftMigration {
  const store: GuestDraftStore = {
    ...(options.storage !== undefined ? { storage: options.storage } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  };
  const createSessionId = options.createSessionId ?? newClientSessionId;

  let attempt: MigrationAttempt | null = null;
  let inFlight: Promise<MigrationOutcome> | null = null;

  function loadDraft(): SessionState | null {
    const loaded = loadGuestDraft(store);
    if (loaded.status !== 'draft') return null;
    if (validateVariantFields(loaded.session) !== null) return null;
    return loaded.session;
  }

  async function doImport(): Promise<MigrationOutcome> {
    if (!options.isSignedIn()) {
      // Guest path: fail locally, zero network, draft untouched.
      return { status: 'failed', code: 'REAUTH_REQUIRED' };
    }

    let current = attempt;
    if (current === null) {
      const session = loadDraft();
      if (session === null) return { status: 'empty' };

      const sessionId = createSessionId();
      if (!isCanonicalUuidV4(sessionId)) {
        return { status: 'failed', code: 'INTERNAL_ERROR' };
      }
      let record: SavedSessionV2;
      try {
        // serializeSession enforces schema, bounds, variant fields and the
        // 65,536 B cap; throws SessionValidationError (fail-closed).
        record = serializeSession({ ...session, sessionId });
      } catch (error) {
        return outcomeFromError(error);
      }
      current = { sessionId, idempotencyKey: newIdempotencyKey(), record };
      attempt = current;
    }

    try {
      const result = await putSession(current.sessionId, current.record, {
        expectedVersion: 0,
        idempotencyKey: current.idempotencyKey,
      });
      // Confirmed on the server: ONLY now is the local draft superseded by
      // the account session (explicit user accept, REQ-046).
      clearGuestDraft(store);
      attempt = null;
      return {
        status: 'imported',
        sessionId: current.sessionId,
        version: result.version,
        updatedAt: result.updatedAt,
      };
    } catch (error) {
      const outcome = outcomeFromError(error);
      if (outcome.status === 'conflict' || outcome.status === 'limit') {
        // The BFF may have recorded this failed request under the key: a
        // later retry must be a NEW attempt (fresh UUID + fresh key) so it
        // cannot be a replay of the rejection.
        attempt = null;
      }
      // Transient/401/validation failures KEEP the attempt: the identical
      // body + identical key replays safely (REQ-056).
      return outcome;
    }
  }

  function importDraft(): Promise<MigrationOutcome> {
    if (inFlight !== null) return inFlight;
    const promise = doImport().finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    inFlight = promise;
    return promise;
  }

  return {
    inspect() {
      const session = loadDraft();
      return session === null ? null : summarise(session);
    },

    importDraft,

    resolveConflict(choice) {
      if (choice === 'server') {
        // Explicit user choice: abandon the import, preserve the draft.
        attempt = null;
        return Promise.resolve({ status: 'server-kept' });
      }
      // "Copy": discard the rejected attempt and create a genuinely new
      // session (new UUID, new Idempotency-Key) next to the account's one.
      attempt = null;
      return importDraft();
    },

    cancel() {
      attempt = null;
      // Deliberately no clearGuestDraft(): dismissal preserves guest data.
    },
  };
}
