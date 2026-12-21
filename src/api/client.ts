// Same-origin BFF fetch client (docs/ARCHITECTURE.md §4, §5.3; REQ-040–045,
// REQ-080/REQ-083).
//
// Guarantees enforced here:
// - Only relative `/api/...` paths are accepted (same-origin only; an
//   attacker-controlled or absolute cross-origin URL can never be fetched
//   with the session cookie).
// - Every request uses `credentials: 'same-origin'` so the HttpOnly
//   `__Host-session` cookie flows; the client itself never reads cookies or
//   tokens.
// - Mutations (POST/PUT/PATCH/DELETE) always send `X-CSRF-Token` from the
//   in-memory store and `Content-Type: application/json`. If no token is in
//   memory, the registered session bootstrap refetches `/api/auth/session`
//   (the BFF rotates the token per bootstrap); when that yields no session
//   the mutation is failed locally as REAUTH_REQUIRED without hitting the
//   network.
// - 401 `REAUTH_REQUIRED` responses notify registered listeners so the auth
//   view can prompt re-authentication WITHOUT discarding in-progress guest
//   data (REQ-042).
// - Nothing is ever logged: failures surface as ApiError with fixed copy.

import { clearCsrfToken, getCsrfToken } from './csrf';
import {
  ApiError,
  AUTH_REQUIRED,
  CSRF_FAILED,
  NETWORK_ERROR,
  REAUTH_REQUIRED,
} from './errors';
import type { ApiErrorEnvelope } from './types';

const MUTATION_METHODS: ReadonlySet<string> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

/** Correlation ids are UUID-ish; anything longer/weird is dropped so raw
 * server payloads can never be echoed onward. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface RequestOptions {
  method?: string;
  /** JSON-serialisable payload; sent only when provided. */
  body?: unknown;
  signal?: AbortSignal;
}

type UnauthenticatedListener = (code: string) => void;

const unauthenticatedListeners = new Set<UnauthenticatedListener>();
const protectedCacheCleaners = new Set<() => void>();
let csrfBootstrap: (() => Promise<void>) | null = null;

/** Register the session refresher used to (re)obtain the in-memory CSRF
 * token before mutations. Returns a detach function. */
export function registerCsrfBootstrap(refresh: () => Promise<void>): () => void {
  csrfBootstrap = refresh;
  return () => {
    if (csrfBootstrap === refresh) csrfBootstrap = null;
  };
}

/** Listen for 401 `REAUTH_REQUIRED` on any API call. Returns a detach fn. */
export function registerUnauthenticatedListener(
  listener: UnauthenticatedListener
): () => void {
  unauthenticatedListeners.add(listener);
  return () => {
    unauthenticatedListeners.delete(listener);
  };
}

/** Register a cleaner for protected local caches (saved-session data, sync
 * queues). Run on sign-out/account deletion. Guest draft data is
 * intentionally NOT managed here (REQ-044/046: guest play survives
 * sign-out). Returns a detach fn. */
export function registerProtectedCacheCleaner(cleaner: () => void): () => void {
  protectedCacheCleaners.add(cleaner);
  return () => {
    protectedCacheCleaners.delete(cleaner);
  };
}

/** Clear the in-memory CSRF token and every registered protected cache.
 * Idempotent; listener errors are isolated so one bad cleaner cannot block
 * the rest of the sign-out cleanup. */
export function clearProtectedCaches(): void {
  clearCsrfToken();
  for (const cleaner of Array.from(protectedCacheCleaners)) {
    try {
      cleaner();
    } catch {
      // Cleanup must never throw.
    }
  }
}

function notifyUnauthenticated(code: string): void {
  for (const listener of Array.from(unauthenticatedListeners)) {
    try {
      listener(code);
    } catch {
      // Listener isolation: never break the request path.
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Read a JSON body without ever throwing on empty/invalid payloads. */
async function readJson(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function fallbackCodeForStatus(status: number): string {
  if (status === 401) return AUTH_REQUIRED;
  if (status === 403) return CSRF_FAILED;
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'VERSION_CONFLICT';
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 422) return 'VALIDATION_FAILED';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'DEPENDENCY_UNAVAILABLE';
  return 'INTERNAL_ERROR';
}

/** Parse the §4.1 error envelope defensively. The server message is
 * discarded on purpose (no vendor text reaches UI/logs); unknown codes fall
 * back to a status-derived allowlisted code. */
async function readErrorEnvelope(response: Response): Promise<ApiErrorEnvelope> {
  const data = await readJson(response);
  const errorObject = isRecord(data) && isRecord(data.error) ? data.error : null;
  const rawCode =
    errorObject !== null && typeof errorObject.code === 'string'
      ? errorObject.code
      : '';
  const rawRequestId =
    errorObject !== null && typeof errorObject.requestId === 'string'
      ? errorObject.requestId
      : '';
  return {
    code: rawCode || fallbackCodeForStatus(response.status),
    requestId: SAFE_REQUEST_ID.test(rawRequestId) ? rawRequestId : null,
  };
}

/**
 * Perform a same-origin JSON request against the BFF.
 * Returns the parsed JSON body (or null for 204). Throws ApiError for
 * every non-2xx response and for network failures (`offline: true`).
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T | null> {
  if (typeof path !== 'string' || !path.startsWith('/api/') || path.startsWith('//')) {
    // Path guard: credentials must never leave this origin (REQ-083).
    throw new ApiError(0, 'INTERNAL_ERROR');
  }
  const method = (options.method ?? 'GET').toUpperCase();

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (MUTATION_METHODS.has(method)) {
    if (getCsrfToken() === null && csrfBootstrap !== null) {
      try {
        await csrfBootstrap();
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(0, NETWORK_ERROR, { offline: true });
      }
    }
    const token = getCsrfToken();
    if (token === null) {
      // Without a session there is nothing to mutate; fail before sending so
      // the Origin/CSRF check cannot even be attempted blindly.
      throw new ApiError(401, REAUTH_REQUIRED);
    }
    headers['X-CSRF-Token'] = token;
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await globalThis.fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } catch {
    throw new ApiError(0, NETWORK_ERROR, { offline: true });
  }

  if (response.status >= 200 && response.status < 300) {
    return (await readJson(response)) as T | null;
  }

  const envelope = await readErrorEnvelope(response);
  if (response.status === 401 && envelope.code === REAUTH_REQUIRED) {
    notifyUnauthenticated(envelope.code);
  }
  throw new ApiError(response.status, envelope.code, { requestId: envelope.requestId });
}
