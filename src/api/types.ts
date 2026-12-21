// BFF API contract types (docs/ARCHITECTURE.md §4). The frontend only ever
// talks to same-origin `/api/*` endpoints; identity data is the minimal
// Google-backed profile from REQ-080 (sub, email, optional name — no avatar).

/** Verified identity surfaced by the BFF; every field is optional so the UI
 * degrades gracefully when the vendor omits it. */
export interface SessionUser {
  sub?: string;
  email?: string;
  name?: string;
  createdAt?: string;
}

/** Parsed body of `GET /api/auth/session` (§4.2). `csrfToken` is present only
 * for authenticated sessions and is kept in memory only (never persisted). */
export interface SessionBootstrap {
  authenticated: boolean;
  user: SessionUser | null;
  csrfToken: string | null;
}

/** Error envelope every non-2xx JSON response carries (§4.1). */
export interface ApiErrorEnvelope {
  code: string;
  requestId: string | null;
}
