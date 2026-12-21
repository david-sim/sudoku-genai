// BFF auth + account endpoints (docs/ARCHITECTURE.md §4.2/§4.3, §5).
//
// The session is an HttpOnly `__Host-session` cookie owned by the browser;
// this module never sees it. The only client-held secret is the CSRF token,
// which lives in `src/api/csrf.ts` (memory only) and is refetched on every
// bootstrap because the BFF rotates it (never reused across sessions).
// There is deliberately no Supabase SDK, anon key or access/refresh token
// anywhere in this layer (REQ-083, S1).

import { apiRequest, registerCsrfBootstrap } from './client';
import { ApiError } from './errors';
import { setCsrfToken } from './csrf';
import type { SessionBootstrap, SessionUser } from './types';

/** Relative same-origin entry point that starts Google sign-in (§5.2).
 * No tokens or user data may ever be appended to this URL. */
export const SIGN_IN_PATH = '/api/auth/start';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Defensive parse of the bootstrap payload; malformed bodies become a
 * protocol-level INTERNAL_ERROR instead of poisoning UI state. */
export function parseSessionPayload(data: unknown): SessionBootstrap | null {
  if (!isRecord(data) || typeof data.authenticated !== 'boolean') return null;

  const userRecord = isRecord(data.user) ? data.user : null;
  const user: SessionUser | null =
    userRecord === null
      ? null
      : {
          sub: optionalString(userRecord.sub),
          email: optionalString(userRecord.email),
          name: optionalString(userRecord.name),
          createdAt: optionalString(userRecord.createdAt),
        };

  const csrfToken = optionalString(data.csrfToken);
  if (data.authenticated && (csrfToken === undefined || csrfToken.length === 0)) {
    // Authenticated bootstrap without a CSRF token violates the contract —
    // treat it as unusable rather than half-bootstrapping.
    return null;
  }

  return { authenticated: data.authenticated, user, csrfToken: csrfToken ?? null };
}

/**
 * `GET /api/auth/session` — SPA bootstrap (§4.2). Always replaces the
 * in-memory CSRF token with the freshly issued one (signed-out ⇒ cleared),
 * so a token from a previous session can never be reused.
 */
export async function fetchSession(): Promise<SessionBootstrap> {
  const data = await apiRequest<unknown>('/api/auth/session');
  const parsed = parseSessionPayload(data);
  if (parsed === null) {
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
  setCsrfToken(parsed.authenticated ? parsed.csrfToken : null);
  return parsed;
}

let csrfBootstrapRegistered = false;

/** Ensure mutations can refetch a lost CSRF token via the session endpoint.
 * Idempotent; called by the auth hook and directly by consumers/tests. */
export function ensureCsrfBootstrap(): void {
  if (csrfBootstrapRegistered) return;
  csrfBootstrapRegistered = true;
  registerCsrfBootstrap(async () => {
    await fetchSession();
  });
}

/** `POST /api/auth/signout` — 204, idempotent (REQ-040). Origin+CSRF are
 * enforced by the BFF; the guest draft is untouched (REQ-044/046). */
export async function signOut(): Promise<void> {
  await apiRequest('/api/auth/signout', { method: 'POST' });
}

/** `GET /api/v1/me` — account summary for the account area (REQ-043). */
export async function getMe(): Promise<SessionUser> {
  const data = await apiRequest<unknown>('/api/v1/me');
  if (isRecord(data) && isRecord(data.user)) {
    return {
      sub: optionalString(data.user.sub),
      email: optionalString(data.user.email),
      name: optionalString(data.user.name),
      createdAt: optionalString(data.user.createdAt),
    };
  }
  throw new ApiError(500, 'INTERNAL_ERROR');
}

/** `DELETE /api/v1/me` — hard account deletion (REQ-081, §3.4). Idempotent;
 * success is 202/204 with immediate server-side revocation. UI must obtain
 * explicit confirmation before calling this. */
export async function deleteAccount(): Promise<void> {
  await apiRequest('/api/v1/me', { method: 'DELETE' });
}

/**
 * Sign in = full-page redirect to the BFF OAuth start (§5.2). The BFF then
 * 302s to Supabase/Google and finally 303s back to `/` with a clean URL —
 * no codes, tokens or PII ever appear in the URL.
 */
export function startSignIn(
  navigate: (url: string) => void = (url) => window.location.assign(url)
): void {
  ensureCsrfBootstrap();
  navigate(SIGN_IN_PATH);
}
