// Auth/session view-model hook (REQ-040–044, REQ-042 re-auth, REQ-089
// graceful degradation). Owns the client-side *view* of the BFF session:
//
// - On mount: `GET /api/auth/session` bootstrap (S1 — the cookie is
//   HttpOnly; this hook never handles tokens other than the memory-only
//   CSRF token kept inside src/api).
// - Sign-in: full-page redirect to `/api/auth/start` (no tokens in URLs).
// - Sign-out / account deletion: BFF call, then in-memory CSRF + protected
//   local caches are cleared. Guest draft/game state is never touched here
//   (REQ-044/046) — re-auth prompts and sign-outs must not discard an
//   in-progress game.
// - 401 REAUTH_REQUIRED on protected calls flips `reauthRequired` via the
//   client listener registry without tearing down identity or game state.
// - Offline/5xx bootstrap failures degrade to a retryable notice; guest play
//   continues (REQ-089).

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearProtectedCaches,
  registerUnauthenticatedListener,
} from '../api/client';
import {
  deleteAccount as apiDeleteAccount,
  ensureCsrfBootstrap,
  fetchSession,
  signOut as apiSignOut,
  startSignIn,
} from '../api/auth';
import { isApiError } from '../api/errors';
import type { SessionUser } from '../api/types';

export type AuthPhase = 'loading' | 'signedOut' | 'signedIn' | 'offline' | 'error';

export type DeleteAccountOutcome = 'deleted' | 'reauth' | 'failed';

export interface AuthNotice {
  tone: 'info' | 'error';
  text: string;
}

export interface UseAuthOptions {
  /** Navigation seam (defaults to window.location.assign). Injectable so
   * tests never touch real browser navigation. */
  navigate?: (url: string) => void;
  /** Kick off the bootstrap on mount. Default true. */
  autoBootstrap?: boolean;
}

export interface UseAuthResult {
  phase: AuthPhase;
  user: SessionUser | null;
  /** True once a protected call reported REAUTH_REQUIRED; the UI shows a
   * re-auth prompt while everything local stays intact. */
  reauthRequired: boolean;
  /** A sign-out/delete round-trip is in flight. */
  busy: boolean;
  notice: AuthNotice | null;
  clearNotice: () => void;
  /** Re-run the session bootstrap (used by offline/error retry). */
  retryBootstrap: () => Promise<void>;
  signIn: () => void;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<DeleteAccountOutcome>;
}

export function useAuth(options: UseAuthOptions = {}): UseAuthResult {
  const [phase, setPhase] = useState<AuthPhase>('loading');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [reauthRequired, setReauthRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<AuthNotice | null>(null);

  const mountedRef = useRef(true);
  const phaseRef = useRef<AuthPhase>(phase);
  const navigateRef = useRef(options.navigate);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    navigateRef.current = options.navigate;
  }, [options.navigate]);

  const bootstrap = useCallback(async () => {
    setPhase('loading');
    try {
      const session = await fetchSession();
      if (!mountedRef.current) return;
      setUser(session.authenticated ? session.user : null);
      setPhase(session.authenticated ? 'signedIn' : 'signedOut');
      setReauthRequired(false);
    } catch (error) {
      if (!mountedRef.current) return;
      if (isApiError(error) && error.offline) {
        // BFF unreachable: keep whatever we had; UI shows retryable notice.
        setPhase('offline');
        return;
      }
      if (isApiError(error) && error.status === 401) {
        // Signed-out bootstrap (AUTH_REQUIRED) — defensive: some deployments
        // answer 401 instead of 200 `{authenticated:false}`.
        clearProtectedCaches();
        setUser(null);
        setPhase('signedOut');
        setReauthRequired(false);
        return;
      }
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    ensureCsrfBootstrap();
    const detachUnauthenticated = registerUnauthenticatedListener((code) => {
      // REAUTH_REQUIRED means the session was revoked/expired mid-use:
      // prompt only. Never clear user identity or game state here — the
      // in-progress guest draft must survive (REQ-042).
      if (code === 'REAUTH_REQUIRED' && phaseRef.current === 'signedIn') {
        setReauthRequired(true);
      }
    });
    if (options.autoBootstrap !== false) {
      void bootstrap();
    }
    return () => {
      mountedRef.current = false;
      detachUnauthenticated();
    };
  }, [bootstrap, options.autoBootstrap]);

  const endLocalSession = useCallback(() => {
    // Clears the memory-only CSRF token plus registered protected caches.
    // Guest draft/game state lives outside this module and stays intact.
    clearProtectedCaches();
    setUser(null);
    setPhase('signedOut');
    setReauthRequired(false);
  }, []);

  const signIn = useCallback(() => {
    startSignIn(navigateRef.current);
  }, []);

  const signOut = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      await apiSignOut();
      if (!mountedRef.current) return;
      endLocalSession();
      setNotice({
        tone: 'info',
        text: 'You are signed out. Your current game and guest progress are untouched.',
      });
    } catch (error) {
      if (!mountedRef.current) return;
      if (isApiError(error) && error.status === 401) {
        // Session already gone server-side: sign-out is idempotent.
        endLocalSession();
        setNotice({ tone: 'info', text: 'Your session had already ended. You are signed out.' });
      } else if (isApiError(error) && error.offline) {
        setNotice({
          tone: 'error',
          text: "Couldn't reach the account service to sign out. Check your connection and try again.",
        });
      } else {
        setNotice({
          tone: 'error',
          text: "Couldn't sign out right now. Please try again.",
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [endLocalSession]);

  const deleteAccount = useCallback(async (): Promise<DeleteAccountOutcome> => {
    setBusy(true);
    setNotice(null);
    try {
      await apiDeleteAccount();
      if (!mountedRef.current) return 'deleted';
      endLocalSession();
      setNotice({
        tone: 'info',
        text: 'Your account and saved data are scheduled for deletion. You can keep playing as a guest.',
      });
      return 'deleted';
    } catch (error) {
      if (!mountedRef.current) return 'failed';
      if (isApiError(error) && error.status === 401) {
        // Revoked/expired session: we cannot claim deletion happened.
        endLocalSession();
        setNotice({
          tone: 'error',
          text: 'Your session expired before the deletion could be confirmed. Sign in again to retry.',
        });
        return 'reauth';
      }
      setNotice({
        tone: 'error',
        text: isApiError(error) && error.offline
          ? "Couldn't reach the account service. Your account was not deleted."
          : 'Your account could not be deleted. Please try again.',
      });
      return 'failed';
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [endLocalSession]);

  const clearNotice = useCallback(() => setNotice(null), []);

  return {
    phase,
    user,
    reauthRequired,
    busy,
    notice,
    clearNotice,
    retryBootstrap: bootstrap,
    signIn,
    signOut,
    deleteAccount,
  };
}
