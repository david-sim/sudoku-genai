// Account area (REQ-043): identity display, sign-in/sign-out entry points
// and an accessible delete-account confirmation wired to DELETE /api/v1/me.
//
// Accessibility: labelled section, role=status/alert live announcements,
// modal dialog with aria-modal + aria-labelledby/aria-describedby, focus
// moved into the dialog on open and restored to the trigger on close, Escape
// closes it, all controls are real buttons with visible focus styling.
//
// Security/privacy: shows only the minimal Google identity (email + optional
// name, REQ-080); no avatar; nothing is logged; no token or PII is ever
// placed in URLs or storage.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useAuth } from '../auth/useAuth';
import './AccountPanel.css';

export interface AccountPanelProps {
  /** Navigation seam for the sign-in redirect (injectable for tests). */
  navigate?: (url: string) => void;
}

export function AccountPanel({ navigate }: AccountPanelProps = {}) {
  const auth = useAuth({ navigate });
  const titleId = useId();
  const dialogTitleId = useId();
  const dialogDescriptionId = useId();

  const [deleteOpen, setDeleteOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (deleteOpen) {
      // Move focus into the dialog so keyboard/SR users land on it.
      dialogRef.current?.focus();
    }
  }, [deleteOpen]);

  const closeDeleteDialog = useCallback(() => {
    setDeleteOpen(false);
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (target !== null && target.isConnected) {
      target.focus();
    }
  }, []);

  const openDeleteDialog = useCallback(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    auth.clearNotice();
    setDeleteOpen(true);
  }, [auth]);

  const confirmDelete = useCallback(async () => {
    const outcome = await auth.deleteAccount();
    if (outcome !== 'failed') {
      closeDeleteDialog();
    }
  }, [auth, closeDeleteDialog]);

  const handleDialogKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape' && !auth.busy) {
        event.stopPropagation();
        closeDeleteDialog();
      }
    },
    [auth.busy, closeDeleteDialog]
  );

  const email = auth.user?.email ?? null;
  const name = auth.user?.name ?? null;
  const isWorking = auth.phase === 'loading';

  return (
    <section
      className="account-panel"
      aria-labelledby={titleId}
      aria-busy={isWorking || auth.busy}
    >
      <h2 id={titleId} className="account-panel-title">
        Account
      </h2>

      {isWorking && (
        <p className="account-loading" role="status">
          Checking your account…
        </p>
      )}

      {(auth.phase === 'offline' || auth.phase === 'error') && (
        <div className="account-alert" role="alert">
          <p>
            {auth.phase === 'offline'
              ? "Can't reach the account service right now. You can keep playing as a guest — nothing was lost."
              : 'The account service returned an error. You can keep playing as a guest.'}
          </p>
          <button
            type="button"
            className="account-secondary-button"
            onClick={() => void auth.retryBootstrap()}
          >
            Try again
          </button>
        </div>
      )}

      {auth.phase === 'signedOut' && (
        <div className="account-guest">
          <p>You're playing as a guest. Sign in with Google to save and sync your games.</p>
          <button
            type="button"
            className="account-primary-button"
            onClick={auth.signIn}
          >
            Sign in with Google
          </button>
        </div>
      )}

      {auth.phase === 'signedIn' && (
        <div className="account-signed-in">
          {auth.reauthRequired && (
            <div className="account-alert" role="alert">
              <p>
                Your account session expired. Your current game is untouched — sign in
                again to restore cloud features.
              </p>
              <button
                type="button"
                className="account-primary-button"
                onClick={auth.signIn}
              >
                Sign in again
              </button>
            </div>
          )}

          <dl className="account-identity">
            {name !== null && (
              <>
                <dt>Name</dt>
                <dd>{name}</dd>
              </>
            )}
            {email !== null ? (
              <>
                <dt>Email</dt>
                <dd>{email}</dd>
              </>
            ) : (
              <>
                <dt>Account</dt>
                <dd>Google account</dd>
              </>
            )}
          </dl>

          <div className="account-actions">
            <button
              type="button"
              className="account-secondary-button"
              onClick={() => void auth.signOut()}
              disabled={auth.busy}
            >
              Sign out
            </button>
            <button
              type="button"
              className="account-danger-button"
              onClick={openDeleteDialog}
              disabled={auth.busy}
            >
              Delete account…
            </button>
          </div>
        </div>
      )}

      {auth.notice !== null && !deleteOpen && (
        <div
          className={
            auth.notice.tone === 'error'
              ? 'account-alert account-notice'
              : 'account-notice'
          }
          role={auth.notice.tone === 'error' ? 'alert' : 'status'}
        >
          {auth.notice.text}
        </div>
      )}

      {deleteOpen && (
        <div
          className="account-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !auth.busy) {
              closeDeleteDialog();
            }
          }}
        >
          <div
            ref={dialogRef}
            className="account-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogTitleId}
            aria-describedby={dialogDescriptionId}
            tabIndex={-1}
            onKeyDown={handleDialogKeyDown}
          >
            <h3 id={dialogTitleId}>Delete your account?</h3>
            <p id={dialogDescriptionId}>
              This permanently deletes your Google account
              {email !== null ? ` (${email})` : ''} and everything saved to it —
              games, progress and records. This cannot be undone. Your current
              guest game on this device is not affected.
            </p>

            {auth.notice !== null && auth.notice.tone === 'error' && (
              <div className="account-alert" role="alert">
                {auth.notice.text}
              </div>
            )}

            {auth.busy && (
              <p className="account-loading" role="status">
                Deleting your account…
              </p>
            )}

            <div className="account-dialog-actions">
              <button
                type="button"
                className="account-secondary-button"
                onClick={closeDeleteDialog}
                disabled={auth.busy}
              >
                Cancel
              </button>
              <button
                type="button"
                className="account-danger-button"
                onClick={() => void confirmDelete()}
                disabled={auth.busy}
              >
                Delete my account
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
