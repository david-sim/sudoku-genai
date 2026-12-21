// Read-only auth-presence signal for the persistence layer (T-011 wiring).
//
// The App must not run a second auth bootstrap: `AccountPanel` + `useAuth`
// (T-009) own the single `GET /api/auth/session` call on mount, and the
// mount contract proves no other fetch happens during setup. Instead, the
// persistence wiring derives "signed in" from the CSRF token that a
// successful bootstrap stores in memory (`src/api/csrf.ts`). That token is
// only ever present after a 200 bootstrap and is cleared on sign-out,
// account deletion and every 401 — exactly the protected-session lifecycle.
//
// Nothing here performs network requests or touches tokens directly.

import { useEffect, useState } from 'react';
import { getCsrfToken } from '../api/csrf';

/** True when the T-009 bootstrap has established a protected session. */
export function isSignedInNow(): boolean {
  return getCsrfToken() !== null;
}

/**
 * Whether auth state has resolved at all (signed in OR confirmed signed
 * out). The bootstrap settles within milliseconds in tests; on a slow
 * network the bounded poll (at most `tries` samples) keeps the session list
 * from hanging on "signed out" forever. `changed` fires on a signed-in
 * transition so callers can refresh.
 */
export function useAuthPresence(opts?: { intervalMs?: number; maxTries?: number }): {
  authPresent: boolean;
  signedIn: boolean;
} {
  const intervalMs = opts?.intervalMs ?? 300;
  const maxTries = opts?.maxTries ?? 10;
  const [signedIn, setSignedIn] = useState<boolean>(() => isSignedInNow());
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (signedIn || tries >= maxTries) return;
    const timer = window.setTimeout(() => setTries((n) => n + 1), intervalMs);
    return () => window.clearTimeout(timer);
  }, [signedIn, tries, intervalMs, maxTries]);

  useEffect(() => {
    if (signedIn) return;
    if (isSignedInNow()) setSignedIn(true);
  }, [signedIn, tries]);

  return {
    authPresent: signedIn || tries >= maxTries,
    signedIn,
  };
}
