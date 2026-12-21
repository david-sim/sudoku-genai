// Saved-sessions list (REQ-053/055/057/089). Presentational component fed by
// `useSessions` (src/persistence/useSessions.ts). Shows size/difficulty/
// variant, elapsed, last-updated and an explicit SYNC LABEL for every entry:
//
//   Synced · Unsynced (kept on this device) · Saved on this device (guest)
//
// Delete always requires one confirmation step (inline, keyboard-operable,
// focus managed; no window.confirm) and completion is reported through an
// aria-live region so nothing is removed silently.

import { useEffect, useRef, useState } from 'react';
import type { SessionItem } from '../persistence/useSessions';
import './SessionList.css';

export interface SessionListProps {
  items: SessionItem[];
  loading?: boolean;
  error?: string | null;
  onResume: (item: SessionItem) => void;
  onDelete: (item: SessionItem) => Promise<{ ok: boolean; code?: string }> | void;
  onRetrySync?: () => void;
  onReload?: () => void;
  /** Label override for the heading (defaults: "Saved games"). */
  heading?: string;
}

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

function describeItem(item: SessionItem): string {
  const parts = [SIZE_LABELS[item.size] ?? `${item.size}×${item.size}`];
  if (item.difficulty) parts.push(item.difficulty === 'easy' ? 'Easy' : 'Hard');
  if (item.variant === 'anti_knight') parts.push('Anti-Knight');
  return parts.join(' · ');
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

function SyncBadge({ item }: { item: SessionItem }): JSX.Element {
  if (item.kind === 'draft') {
    return <span className="session-badge session-badge-local">Saved on this device</span>;
  }
  if (item.syncLabel === 'synced') {
    return <span className="session-badge session-badge-synced">Synced</span>;
  }
  if (item.syncLabel === 'failed') {
    return (
      <span className="session-badge session-badge-failed">
        Sync failed — kept on this device
      </span>
    );
  }
  return (
    <span className="session-badge session-badge-unsynced">
      Unsynced — kept on this device
    </span>
  );
}

export function SessionList({
  items,
  loading = false,
  error = null,
  onResume,
  onDelete,
  onRetrySync,
  onReload,
  heading = 'Saved games',
}: SessionListProps): JSX.Element {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const hadSelectionRef = useRef(false);

  // Move focus into the confirmation when it opens; return it on close.
  useEffect(() => {
    if (confirmingId !== null && !hadSelectionRef.current) {
      hadSelectionRef.current = true;
      confirmRef.current?.focus();
    } else if (confirmingId === null) {
      hadSelectionRef.current = false;
    }
  }, [confirmingId]);

  const hasUnsynced = items.some((item) => item.syncLabel === 'unsynced' || item.syncLabel === 'failed');

  const handleConfirmDelete = async (item: SessionItem): Promise<void> => {
    setBusyId(item.sessionId);
    try {
      const result = await onDelete(item);
      if (result && typeof result.ok === 'boolean') {
        setNotice(
          result.ok
            ? 'The saved game was deleted.'
            : `The saved game could not be deleted. ${result.code === 'REAUTH_REQUIRED' ? 'Sign in again to manage saved games.' : 'Please try again.'}`
        );
      } else {
        setNotice('The saved game was deleted.');
      }
    } finally {
      setBusyId(null);
      setConfirmingId(null);
    }
  };

  return (
    <section className="session-list" aria-labelledby="session-list-heading">
      <div className="session-list-header">
        <h2 id="session-list-heading" className="session-list-title">
          {heading}
        </h2>
        {hasUnsynced && onRetrySync ? (
          <button type="button" className="session-retry-button" onClick={onRetrySync}>
            Sync now
          </button>
        ) : null}
      </div>

      {loading ? (
        <p className="session-loading" role="status">
          Loading your saved games…
        </p>
      ) : null}

      {error ? (
        <p className="session-error" role="alert">
          {error}
          {onReload ? (
            <button type="button" className="session-secondary-button" onClick={onReload}>
              Try again
            </button>
          ) : null}
        </p>
      ) : null}

      {notice !== null ? (
        <p className="session-notice" role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}

      {!loading && items.length === 0 ? (
        <p className="session-empty">
          No saved games yet. Start a game and it will be saved here automatically.
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="session-items">
          {items.map((item) => {
            const description = describeItem(item);
            const confirming = confirmingId === item.sessionId;
            return (
              <li key={`${item.kind}:${item.sessionId}`} className="session-item">
                <div className="session-item-main">
                  <span className="session-item-title">{description}</span>
                  <span className="session-item-meta">
                    Time {formatElapsedMs(item.elapsedMs)} · Updated{' '}
                    {formatUpdated(item.updatedAt)}
                    {item.isComplete ? ' · Finished' : ''}
                  </span>
                  <SyncBadge item={item} />
                </div>
                <div className="session-item-actions">
                  {confirming ? (
                    <div
                      className="session-confirm"
                      role="group"
                      aria-label={`Confirm deleting ${description}`}
                      tabIndex={-1}
                      ref={confirmRef}
                    >
                      <span className="session-confirm-text">Delete this saved game?</span>
                      <button
                        type="button"
                        className="session-danger-button"
                        disabled={busyId === item.sessionId}
                        onClick={() => void handleConfirmDelete(item)}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className="session-secondary-button"
                        onClick={() => setConfirmingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="session-resume-button"
                        onClick={() => onResume(item)}
                      >
                        Resume<span className="session-visually-hidden"> {description}</span>
                      </button>
                      <button
                        type="button"
                        className="session-delete-button"
                        onClick={() => setConfirmingId(item.sessionId)}
                      >
                        Delete<span className="session-visually-hidden"> {description}</span>
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
