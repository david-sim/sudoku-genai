// In-memory CSRF token store (REQ-083, S1 design).
//
// HARD CONSTRAINT: the CSRF token lives only in this module variable. It is
// never written to localStorage, sessionStorage, cookies, URLs or logs. On
// sign-out, account deletion or a new session bootstrap the token is replaced
// wholesale — the BFF rotates it on every authenticated bootstrap, so the
// frontend must refetch it and must never cache one across sessions.

let csrfToken: string | null = null;

/** Replace the in-memory token. Empty/non-string input always clears it. */
export function setCsrfToken(token: string | null | undefined): void {
  csrfToken = typeof token === 'string' && token.length > 0 ? token : null;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

export function clearCsrfToken(): void {
  csrfToken = null;
}
