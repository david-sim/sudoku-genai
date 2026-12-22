// Guest-draft migration offer UI (REQ-046; cap copy REQ-053; variant display
// REQ-091(7)). Presented after the auth state resolves as signed-in when a
// local guest draft exists.
//
// - `GuestDraftMigrationView` is presentational: fixed copy only (server
//   messages never reach the DOM), role="dialog" with labelled heading,
//   aria-busy while importing, an aria-live status/alert line, focus moved to
//   the actionable control (or result heading) on every phase change and
//   returned to the previously focused element on close, and Escape dismisses.
// - `GuestDraftMigrationGate` owns the lifecycle: it detects the signed-in
//   transition through the T-011 authBridge (in-memory CSRF presence — no
//   second bootstrap, zero network while signed out), inspects the local
//   draft, drives `src/persistence/guestDraftMigration.ts`, and notifies the
//   App after a successful import so the saved-games list can refresh.
//
// Guarantees (REQ-046): accept imports via PUT with a NEW UUID; a same-puzzle
// 409 offers "copy vs keep the account version"; the 20-active cap is
// surfaced; cancel/dismiss/conflicts/failures all PRESERVE the guest draft.
// Nothing here touches tokens or the Supabase SDK.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { messageForCode } from '../api/errors';
import { isSignedInNow, useAuthPresence } from '../persistence/authBridge';
import {
  createGuestDraftMigration,
  MAX_ACTIVE_SESSIONS,
} from '../persistence/guestDraftMigration';
import type {
  MigrationDraftSummary,
  MigrationOutcome,
} from '../persistence/guestDraftMigration';
import type { StorageLike } from '../persistence/storage';
import './GuestDraftMigration.css';

export type MigrationPhase =
  | 'hidden'
  | 'offer'
  | 'importing'
  | 'imported'
  | 'conflict'
  | 'limit'
  | 'failed'
  | 'server-kept';

const SIZE_LABELS: Record<number, string> = { 4: '4×4', 6: '6×6', 9: '9×9', 12: '12×12' };

function formatElapsedMs(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatUpdated(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 'unknown time';
  return new Date(time).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function describeDraft(summary: MigrationDraftSummary): string {
  const parts = [SIZE_LABELS[summary.size] ?? `${summary.size}×${summary.size}`];
  if (summary.difficulty) parts.push(summary.difficulty === 'easy' ? 'Easy' : 'Hard');
  parts.push(summary.variant === 'anti_knight' ? 'Anti-Knight' : 'Classic');
  return parts.join(' · ');
}

// --- presentational view -----------------------------------------------------

export interface GuestDraftMigrationViewProps {
  summary: MigrationDraftSummary;
  phase: Exclude<MigrationPhase, 'hidden'>;
  /** ApiError code for the fixed failure copy (never a raw server message). */
  errorCode: string | null;
  onAccept: () => void;
  onDismiss: () => void;
  onConflictCopy: () => void;
  onConflictServer: () => void;
  /** Polite announcement for the current phase (stable live region element). */
  liveText: string;
}

export function GuestDraftMigrationView({
  summary,
  phase,
  errorCode,
  liveText,
  onAccept,
  onDismiss,
  onConflictCopy,
  onConflictServer,
}: GuestDraftMigrationViewProps): JSX.Element {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const actionRef = useRef<HTMLButtonElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const seenRef = useRef(false);

  // Focus management: remember where focus was before the offer appeared,
  // move focus to the actionable control (or the result heading) whenever the
  // phase changes, and restore it when the dialog closes.
  useEffect(() => {
    if (!seenRef.current) {
      seenRef.current = true;
      const active = document.activeElement;
      restoreRef.current = active instanceof HTMLElement ? active : null;
    }
  }, []);

  useEffect(() => {
    if (phase === 'importing') return;
    if (phase === 'imported' || phase === 'server-kept') {
      headingRef.current?.focus();
    } else {
      actionRef.current?.focus();
    }
  }, [phase]);

  useEffect(
    () => () => {
      const target = restoreRef.current;
      if (target !== null && target.isConnected) {
        try {
          target.focus();
        } catch {
          // The element may have detached between phases; nothing to restore.
        }
      }
    },
    []
  );

  const handleKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.key === 'Escape' && phase !== 'importing') {
      event.stopPropagation();
      onDismiss();
    }
  };

  const importing = phase === 'importing';
  const description = `${describeDraft(summary)} · Time ${formatElapsedMs(summary.elapsedMs)} · Updated ${formatUpdated(summary.updatedAt)} · ${summary.moveCount} move${summary.moveCount === 1 ? '' : 's'}`;

  return (
    <section
      className="guest-migration"
      role="dialog"
      aria-labelledby="guest-migration-heading"
      aria-describedby="guest-migration-detail"
      aria-busy={importing}
      onKeyDown={handleKeyDown}
    >
      {/* Stable polite live region INSIDE the dialog (mounted only while the
          offer is visible): phase results are announced via text changes on
          this same element. */}
      <p className="guest-migration-live" role="status" aria-live="polite">
        {liveText}
      </p>
      <h2
        id="guest-migration-heading"
        className="guest-migration-heading"
        ref={headingRef}
        tabIndex={-1}
      >
        {phase === 'imported'
          ? 'Imported to your account'
          : phase === 'server-kept'
            ? 'Kept the version in your account'
            : phase === 'conflict'
              ? 'This game is already saved in your account'
              : phase === 'limit'
                ? 'Too many active saved games'
                : 'Import your guest game?'}
      </h2>

      <p className="guest-migration-summary">{description}</p>

      {phase === 'offer' ? (
        <>
          <p id="guest-migration-detail" className="guest-migration-detail">
            You played this game on this device before signing in. Importing saves
            it to your account as a NEW session — nothing in your account is
            overwritten or deleted, and the game stays on this device until the
            import succeeds.
          </p>
          <div className="guest-migration-actions" role="group" aria-label="Migration options">
            <button
              type="button"
              className="guest-migration-primary"
              ref={actionRef}
              onClick={onAccept}
            >
              Import to my account
            </button>
            <button type="button" className="guest-migration-secondary" onClick={onDismiss}>
              Not now
            </button>
          </div>
        </>
      ) : null}

      {importing ? (
        <p id="guest-migration-detail" className="guest-migration-detail" role="status">
          Importing your game… Your guest game stays on this device until this
          finishes.
        </p>
      ) : null}

      {phase === 'imported' ? (
        <>
          <p id="guest-migration-detail" className="guest-migration-detail" role="status">
            Saved to your account as a new game. It now appears under “Saved
            games”; your copy on this device has been replaced by the account
            version.
          </p>
          <div className="guest-migration-actions" role="group" aria-label="Migration finished">
            <button
              type="button"
              className="guest-migration-primary"
              ref={actionRef}
              onClick={onDismiss}
            >
              Done
            </button>
          </div>
        </>
      ) : null}

      {phase === 'conflict' ? (
        <>
          <p id="guest-migration-detail" className="guest-migration-detail">
            The same puzzle is already saved in your account. Choose which copy
            to keep — nothing is overwritten or deleted, and your guest game
            stays on this device either way.
          </p>
          <div className="guest-migration-actions" role="group" aria-label="Conflict choices">
            <button
              type="button"
              className="guest-migration-primary"
              ref={actionRef}
              onClick={onConflictCopy}
            >
              Save a second copy
            </button>
            <button type="button" className="guest-migration-secondary" onClick={onConflictServer}>
              Keep the account version
            </button>
            <button type="button" className="guest-migration-secondary" onClick={onDismiss}>
              Decide later
            </button>
          </div>
        </>
      ) : null}

      {phase === 'limit' ? (
        <>
          <p id="guest-migration-detail" className="guest-migration-alert" role="alert">
            Your account already has {MAX_ACTIVE_SESSIONS} active saved games, so
            this one cannot be imported yet. Complete or delete a saved game,
            then try again — your guest game is still saved on this device.
          </p>
          <div className="guest-migration-actions" role="group" aria-label="Migration retry">
            <button
              type="button"
              className="guest-migration-primary"
              ref={actionRef}
              onClick={onAccept}
            >
              Try again
            </button>
            <button type="button" className="guest-migration-secondary" onClick={onDismiss}>
              Not now
            </button>
          </div>
        </>
      ) : null}

      {phase === 'failed' ? (
        <>
          <p id="guest-migration-detail" className="guest-migration-alert" role="alert">
            {`${errorCode !== null ? messageForCode(errorCode) : 'The import could not be completed.'} Your guest game is still saved on this device — nothing was lost.`}
          </p>
          <div className="guest-migration-actions" role="group" aria-label="Migration retry">
            <button
              type="button"
              className="guest-migration-primary"
              ref={actionRef}
              onClick={onAccept}
            >
              Try again
            </button>
            <button type="button" className="guest-migration-secondary" onClick={onDismiss}>
              Not now
            </button>
          </div>
        </>
      ) : null}

      {phase === 'server-kept' ? (
        <>
          <p id="guest-migration-detail" className="guest-migration-detail" role="status">
            Kept the version already saved in your account. Your guest game
            remains on this device untouched.
          </p>
          <div className="guest-migration-actions" role="group" aria-label="Migration finished">
            <button
              type="button"
              className="guest-migration-primary"
              ref={actionRef}
              onClick={onDismiss}
            >
              Done
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

// --- lifecycle gate ----------------------------------------------------------

const LIVE_TEXT: Record<MigrationPhase, string> = {
  hidden: '',
  offer: 'You have a guest game on this device that can be imported to your account.',
  importing: 'Importing your guest game.',
  imported: 'Guest game imported to your account as a new saved game.',
  conflict: 'The same game is already saved in your account. Choose which copy to keep.',
  limit: 'Import paused: your account has reached the active saved-game limit.',
  failed: 'The import did not complete. Your guest game is still saved on this device.',
  'server-kept': 'Kept the account version. Your guest game is still saved on this device.',
};

export interface GuestDraftMigrationGateProps {
  /** Called once after a successful import so callers can refresh the list. */
  onImported?: (sessionId: string) => void;
  /** Test seams (defaults: real UUIDv4 + localStorage). */
  createSessionId?: () => string;
  storage?: StorageLike;
  /** Auth-presence poll interval forwarded to the T-011 authBridge hook. */
  pollIntervalMs?: number;
}

export function GuestDraftMigrationGate({
  onImported,
  createSessionId,
  storage,
  pollIntervalMs,
}: GuestDraftMigrationGateProps): JSX.Element | null {
  const { signedIn } = useAuthPresence(
    pollIntervalMs !== undefined ? { intervalMs: pollIntervalMs } : undefined
  );
  const migration = useMemo(
    () =>
      createGuestDraftMigration({
        isSignedIn: isSignedInNow,
        ...(storage !== undefined ? { storage } : {}),
        ...(createSessionId !== undefined ? { createSessionId } : {}),
      }),
    [storage, createSessionId]
  );

  const [summary, setSummary] = useState<MigrationDraftSummary | null>(null);
  const [phase, setPhase] = useState<MigrationPhase>('hidden');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // True once the user imported, kept the server copy, or dismissed: the
  // offer is not nagged again within this app lifecycle (a future sign-in
  // re-offers because the draft is still there).
  const settledRef = useRef(false);
  const checkedRef = useRef(false);
  const onImportedRef = useRef(onImported);
  onImportedRef.current = onImported;

  useEffect(() => {
    if (!signedIn || settledRef.current || checkedRef.current) return;
    checkedRef.current = true;
    const found = migration.inspect();
    if (found !== null) {
      setSummary(found);
      setPhase('offer');
    }
  }, [signedIn, migration]);

  const apply = useCallback((outcome: MigrationOutcome): void => {
    switch (outcome.status) {
      case 'imported':
        settledRef.current = true;
        setErrorCode(null);
        setPhase('imported');
        onImportedRef.current?.(outcome.sessionId);
        return;
      case 'conflict':
        setErrorCode(null);
        setPhase('conflict');
        return;
      case 'limit':
        setErrorCode(null);
        setPhase('limit');
        return;
      case 'server-kept':
        settledRef.current = true;
        setPhase('server-kept');
        return;
      case 'empty':
        settledRef.current = true;
        setSummary(null);
        setPhase('hidden');
        return;
      case 'failed':
        setErrorCode(outcome.code);
        setPhase('failed');
        return;
    }
  }, []);

  const run = useCallback(
    (task: () => Promise<MigrationOutcome>): void => {
      setPhase('importing');
      task()
        .then(apply)
        .catch(() => {
          setErrorCode('INTERNAL_ERROR');
          setPhase('failed');
        });
    },
    [apply]
  );

  const handleAccept = useCallback(
    () => run(() => migration.importDraft()),
    [run, migration]
  );
  const handleConflictCopy = useCallback(
    () => run(() => migration.resolveConflict('copy')),
    [run, migration]
  );
  const handleConflictServer = useCallback(() => {
    // Abandons the attempt inside the engine (no network); the guest draft
    // is preserved by design.
    void migration
      .resolveConflict('server')
      .then(apply)
      .catch(() => {
        setErrorCode('INTERNAL_ERROR');
        setPhase('failed');
      });
  }, [apply, migration]);
  const handleDismiss = useCallback(() => {
    migration.cancel();
    settledRef.current = true;
    setSummary(null);
    setPhase('hidden');
  }, [migration]);

  const liveText =
    phase === 'failed' && errorCode !== null
      ? `${LIVE_TEXT.failed} ${messageForCode(errorCode)}`
      : LIVE_TEXT[phase];

  if (summary === null || phase === 'hidden') {
    // Nothing while signed out / without a draft / after settle: no dialog,
    // no extra live regions on the page (the baseline screens stay query-stable).
    return null;
  }

  return (
    <GuestDraftMigrationView
      summary={summary}
      phase={phase}
      errorCode={errorCode}
      liveText={liveText}
      onAccept={handleAccept}
      onDismiss={handleDismiss}
      onConflictCopy={handleConflictCopy}
      onConflictServer={handleConflictServer}
    />
  );
}
