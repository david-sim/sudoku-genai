// "Save & exit" control + sync status badge (REQ-052/055/057/088/089).
//
// Presentational: the caller wires `onSaveExit` to
// `useSessionSync(sync).flushNow` (immediate flush of the latest committed
// move, including a pending completion submit). The status line renders ONLY
// fixed copy mapped from the sync state / error code — server messages never
// reach the DOM (REQ-080/083), and a finished game is never described as
// lost: conflicts offer an explicit choice instead.

import { messageForCode } from '../api/errors';
import type { SyncSnapshot } from '../persistence/sessionSync';
import './SaveExitButton.css';

export interface SaveExitButtonProps {
  snapshot: SyncSnapshot;
  onSaveExit: () => void | Promise<void>;
  onResolveConflict?: (choice: 'overwrite' | 'server') => void | Promise<void>;
  disabled?: boolean;
}

const STATUS_TEXT: Record<SyncSnapshot['state'], string> = {
  idle: 'Progress autosaves while you play.',
  local: 'Saved on this device.',
  pending: 'Saving shortly…',
  saving: 'Saving…',
  synced: 'Saved to your account.',
  unsynced: 'Kept on this device — it will sync when you are back online.',
  failed: 'Saving failed. Your progress is kept on this device.',
  conflict: 'This game changed on another device. Choose which copy to keep — nothing is discarded.',
  reauth: 'Sign in again to sync. Your game is kept on this device — nothing was lost.',
  rejected: 'The server could not confirm this finish. The game stays saved and will be retried.',
};

export function SaveExitButton({
  snapshot,
  onSaveExit,
  onResolveConflict,
  disabled = false,
}: SaveExitButtonProps): JSX.Element {
  const saving = snapshot.state === 'saving';
  const busy = saving || disabled;
  const statusId = 'save-exit-status';

  return (
    <div className="save-exit" aria-busy={saving}>
      <button
        type="button"
        className="save-exit-button"
        disabled={busy}
        onClick={() => void onSaveExit()}
      >
        Save &amp; exit
      </button>

      <p id={statusId} className={`save-exit-status save-exit-status-${snapshot.state}`} role="status">
        {snapshot.state === 'failed' && snapshot.lastError
          ? `${STATUS_TEXT.failed} ${messageForCode(snapshot.lastError)}`
          : STATUS_TEXT[snapshot.state]}
        {snapshot.state === 'unsynced' && snapshot.pendingUnsynced > 0
          ? ` (${snapshot.pendingUnsynced} waiting)`
          : ''}
      </p>

      {snapshot.state === 'conflict' && onResolveConflict ? (
        <div className="save-exit-conflict" role="group" aria-labelledby={statusId}>
          <button
            type="button"
            className="save-exit-conflict-primary"
            onClick={() => void onResolveConflict('overwrite')}
          >
            Keep this device&apos;s version
          </button>
          <button
            type="button"
            className="save-exit-conflict-secondary"
            onClick={() => void onResolveConflict('server')}
          >
            Use the saved version
          </button>
        </div>
      ) : null}
    </div>
  );
}
