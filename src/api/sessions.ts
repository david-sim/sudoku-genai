// BFF session-data endpoints (docs/ARCHITECTURE.md §4.3, §4.4, §4.6;
// REQ-050/051/053/055/056/057/088/089).
//
// Reads (`GET`) and `DELETE` go through the shared `apiRequest` client
// (T-009: same-origin, credentials, error envelope, 401 listener). The
// idempotent writes (`PUT /sessions/{id}` and `POST .../complete`) additionally
// require an `Idempotency-Key` header (the BFF rejects a missing key with 400
// VALIDATION_FAILED, see api/app/routes_data.py + idempotency.py). Because
// `apiRequest` does not accept custom headers, `mutateWithIdempotency` below
// performs the request directly while reusing the same primitives as the
// client: the memory-only CSRF store, the `/api/auth/session` bootstrap, the
// `same-origin` credential policy, the §4.1 error envelope parsing and the
// allowlisted `ApiError` codes. Server-provided error text is never surfaced.
//
// Hard rules honoured here:
// - Only relative `/api/v1/...` paths (no cross-origin, no cookie leak).
// - Session ids are validated as canonical UUIDv4 before any network call.
// - The serialized record is projected onto the server's strict allowlist
//   (`extra="forbid"` on the BFF side): createdAt/updatedAt/version/
//   clientVersion/truncation markers are NEVER sent.
// - Active saves can never claim completion (§4.4): a completed record must
//   go through `completeSession`.
// - The 65,536 B payload cap is pre-checked client-side (mirrors the BFF's
//   own guard) so oversized saves fail visibly without wasted traffic.

import { apiRequest } from './client';
import { getCsrfToken } from './csrf';
import { fetchSession } from './auth';
import {
  ApiError,
  KNOWN_ERROR_CODES,
  NETWORK_ERROR,
  REAUTH_REQUIRED,
} from './errors';
import { deserializeSession } from '../state/serializer';
import { measurePayloadBytes } from '../state/serializer';
import { MAX_SESSION_PAYLOAD_BYTES } from '../state/limits';
import {
  isCanonicalUuidV4,
  isIsoTimestamp,
  isNonNegativeInteger,
  isPlainInteger,
  isRecord,
} from '../state/validation';
import type {
  Difficulty,
  GridSize,
  SavedSessionV2,
  SessionState,
  Variant,
} from '../types';

// ---------------------------------------------------------------------------
// Wire types (camelCase, matching api/app/routes_data.py responses)
// ---------------------------------------------------------------------------

export type SessionStatusFilter = 'active' | 'completed';

export interface ServerSessionSummary {
  sessionId: string;
  size: GridSize;
  difficulty?: Difficulty;
  status: SessionStatusFilter;
  elapsedMs: number;
  updatedAt: string;
  isComplete: boolean;
}

export interface SessionListPage {
  items: ServerSessionSummary[];
  nextCursor: string | null;
}

/** Projected, allowlisted session body accepted by the BFF (`SessionPayload`
 * with extra=forbid). */
export interface ServerSessionPayload {
  sessionId: string;
  schemaVersion: number;
  size: number;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
  puzzle: number[][];
  grid: number[][];
  elapsedMs: number;
  timerStatus: string;
  moves: number[][];
  mistakes: number;
  hintsUsed: number;
}

export interface PutSessionResult {
  sessionId: string;
  version: number | null;
  updatedAt: string | null;
}

export interface CompletionResult {
  gameId: string;
  completedAt: string;
}

export interface VersionConflictInfo {
  /** Server's current version, when the envelope carried it (§4.1). */
  serverVersion: number | null;
  serverUpdatedAt: string | null;
}

/** 409 VERSION_CONFLICT with the server's current metadata attached so the UI
 * can offer a deterministic last-write-wins or use-server choice. */
export class SessionConflictError extends ApiError {
  readonly conflict: VersionConflictInfo;

  constructor(conflict: VersionConflictInfo, requestId: string | null = null) {
    super(409, 'VERSION_CONFLICT', { requestId });
    this.name = 'SessionConflictError';
    this.conflict = conflict;
  }
}

export interface MutateOptions {
  body?: unknown;
  idempotencyKey: string;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ALLOWED_SIZES: ReadonlySet<number> = new Set([4, 6, 9, 12]);

/** Correlation ids are UUID-ish; anything longer/weird is dropped so raw
 * server payloads can never be echoed onward (mirrors src/api/client.ts). */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_TIMESTAMP = /^[A-Za-z0-9:.+\-Z]{1,64}$/;

function fallbackCodeForStatus(status: number): string {
  if (status === 401) return 'AUTH_REQUIRED';
  if (status === 403) return 'CSRF_FAILED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'VERSION_CONFLICT';
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 422) return 'VALIDATION_FAILED';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'DEPENDENCY_UNAVAILABLE';
  return 'INTERNAL_ERROR';
}

let idempotencyCounter = 0;

/** Generate a request-unique idempotency key (≤200 chars, no surrounding
 * whitespace, per the BFF's validate_key bounds). Injectable randomness is
 * unnecessary: repeats must carry the SAME key — callers generate one key
 * per logical attempt and keep it until the attempt resolves. */
export function newIdempotencyKey(): string {
  idempotencyCounter += 1;
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `sk-${random}-${idempotencyCounter.toString(36)}`;
}

/** Idempotency keys are echoed nowhere; bound them defensively. */
function assertIdempotencyKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0 || key.length > 200 || key !== key.trim()) {
    throw new ApiError(0, 'VALIDATION_FAILED');
  }
}

function assertSessionId(sessionId: string): void {
  if (!isCanonicalUuidV4(sessionId)) {
    throw new ApiError(0, 'VALIDATION_FAILED');
  }
}

/**
 * Same-origin mutation with `X-CSRF-Token` (auto-bootstrapped like the T-009
 * client) plus `Idempotency-Key`. Throws ApiError for every non-2xx response
 * and transport failure; a 409 VERSION_CONFLICT becomes a
 * SessionConflictError carrying the server's current version when present.
 */
async function mutateWithIdempotency<T>(
  path: string,
  method: 'PUT' | 'POST',
  options: MutateOptions
): Promise<T> {
  if (typeof path !== 'string' || !path.startsWith('/api/') || path.startsWith('//')) {
    // Path guard: credentials must never leave this origin (REQ-083).
    throw new ApiError(0, 'INTERNAL_ERROR');
  }
  assertIdempotencyKey(options.idempotencyKey);

  if (getCsrfToken() === null) {
    // Mirror client.ts: attempt a session bootstrap to (re)obtain the
    // in-memory token; without a session, fail locally before sending.
    try {
      await fetchSession();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(0, NETWORK_ERROR, { offline: true });
    }
  }
  const token = getCsrfToken();
  if (token === null) {
    throw new ApiError(401, REAUTH_REQUIRED);
  }

  let response: Response;
  try {
    response = await globalThis.fetch(path, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
        'Idempotency-Key': options.idempotencyKey,
      },
      credentials: 'same-origin',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } catch {
    throw new ApiError(0, NETWORK_ERROR, { offline: true });
  }

  let data: unknown = null;
  if (response.status !== 204) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (response.status >= 200 && response.status < 300) {
    return data as T;
  }

  const errorObject = isRecord(data) && isRecord(data.error) ? data.error : null;
  const rawCode =
    errorObject !== null && typeof errorObject.code === 'string'
      ? errorObject.code
      : '';
  const code =
    rawCode && KNOWN_ERROR_CODES.has(rawCode) ? rawCode : fallbackCodeForStatus(response.status);
  const rawRequestId =
    errorObject !== null && typeof errorObject.requestId === 'string'
      ? errorObject.requestId
      : '';
  const requestId = SAFE_REQUEST_ID.test(rawRequestId) ? rawRequestId : null;

  if (response.status === 409 && code === 'VERSION_CONFLICT') {
    const rawVersion = errorObject !== null ? errorObject.currentVersion : undefined;
    const rawUpdatedAt = errorObject !== null ? errorObject.updatedAt : undefined;
    throw new SessionConflictError(
      {
        serverVersion: isPlainInteger(rawVersion) && rawVersion >= 0 ? rawVersion : null,
        serverUpdatedAt:
          typeof rawUpdatedAt === 'string' && SAFE_TIMESTAMP.test(rawUpdatedAt)
            ? rawUpdatedAt
            : null,
      },
      requestId
    );
  }

  if (response.status === 401 && code === REAUTH_REQUIRED) {
    // The shared client listener set is private; the persistence engine
    // observes this via the thrown REAUTH_REQUIRED ApiError instead.
    throw new ApiError(401, REAUTH_REQUIRED, { requestId });
  }

  throw new ApiError(response.status, code, { requestId });
}

// ---------------------------------------------------------------------------
// Record projection (client schema -> BFF allowlist)
// ---------------------------------------------------------------------------

/**
 * Project a locally-validated SavedSessionV2 onto the strict server body.
 * `isComplete` is NEVER transmitted (active rows must not claim completion,
 * §4.4): finishing a game happens only through `completeSession`, where the
 * BFF re-verifies the STORED grid server-side (REQ-056/091(5)). A record
 * whose grid happens to be finished can therefore still be saved via PUT
 * before its completion is submitted.
 * Throws PAYLOAD_TOO_LARGE (before any network use) when the projected
 * payload exceeds the 65,536 B cap.
 */
export function toSessionPayload(record: SavedSessionV2): ServerSessionPayload {
  const payload: ServerSessionPayload = {
    sessionId: record.sessionId,
    schemaVersion: record.schemaVersion,
    size: record.size,
    variant: record.variant,
    variantVersion: record.variantVersion,
    puzzle: record.puzzle.map((row) => [...row]),
    grid: record.grid.map((row) => [...row]),
    elapsedMs: record.elapsedMs,
    timerStatus: record.timerStatus,
    moves: record.moves.map((move) => [...move]),
    mistakes: record.mistakes ?? 0,
    hintsUsed: record.hintsUsed ?? 0,
  };
  if (record.difficulty !== undefined) {
    payload.difficulty = record.difficulty;
  }

  if (measurePayloadBytes(payload) > MAX_SESSION_PAYLOAD_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE');
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/** `GET /api/v1/sessions?status=&limit=&cursor=` — owner-scoped summaries. */
export async function listSessions(
  params: { status?: SessionStatusFilter; limit?: number; cursor?: string } = {}
): Promise<SessionListPage> {
  const status: SessionStatusFilter = params.status === 'completed' ? 'completed' : 'active';
  const limit =
    typeof params.limit === 'number' && Number.isInteger(params.limit)
      ? Math.min(120, Math.max(1, params.limit))
      : 50;
  let path = `/api/v1/sessions?status=${encodeURIComponent(status)}&limit=${limit}`;
  if (typeof params.cursor === 'string' && params.cursor.length > 0) {
    path += `&cursor=${encodeURIComponent(params.cursor)}`;
  }

  const data = await apiRequest<unknown>(path);
  if (!isRecord(data) || !Array.isArray(data.items)) {
    throw new ApiError(500, 'INTERNAL_ERROR');
  }

  const items: ServerSessionSummary[] = [];
  for (const raw of data.items) {
    if (!isRecord(raw)) continue;
    if (!isCanonicalUuidV4(raw.sessionId)) continue;
    if (!isPlainInteger(raw.size) || !ALLOWED_SIZES.has(raw.size)) continue;
    if (raw.status !== 'active' && raw.status !== 'completed') continue;
    if (!isNonNegativeInteger(raw.elapsedMs)) continue;
    if (!isIsoTimestamp(raw.updatedAt)) continue;
    const difficulty =
      raw.difficulty === 'easy' || raw.difficulty === 'hard' ? raw.difficulty : undefined;
    items.push({
      sessionId: raw.sessionId,
      size: raw.size as GridSize,
      ...(difficulty !== undefined ? { difficulty } : {}),
      status: raw.status,
      elapsedMs: raw.elapsedMs,
      updatedAt: raw.updatedAt,
      isComplete: typeof raw.isComplete === 'boolean' ? raw.isComplete : false,
    });
  }

  const rawCursor = data.nextCursor;
  return {
    items,
    nextCursor:
      typeof rawCursor === 'string' && rawCursor.length > 0 && rawCursor.length <= 256
        ? rawCursor
        : null,
  };
}

export interface LoadedSession {
  session: SessionState;
  /** Server version for optimistic-concurrency `expectedVersion`. */
  version: number | null;
  updatedAt: string;
}

/**
 * `GET /api/v1/sessions/{id}` — full active session, validated through the
 * local serializer (schema v1 records are migrated in memory; malformed or
 * unsupported records throw SessionValidationError and are never resumed).
 */
export async function getSession(sessionId: string): Promise<LoadedSession> {
  assertSessionId(sessionId);
  const data = await apiRequest<unknown>(`/api/v1/sessions/${encodeURIComponent(sessionId)}`);
  if (!isRecord(data) || !isRecord(data.session)) {
    throw new ApiError(500, 'INTERNAL_ERROR');
  }

  const rawVersion = data.version;
  const version = isPlainInteger(rawVersion) && rawVersion >= 0 ? rawVersion : null;
  const rawUpdatedAt = data.updatedAt;
  const updatedAt =
    typeof rawUpdatedAt === 'string' && isIsoTimestamp(rawUpdatedAt) ? rawUpdatedAt : '';
  const rawSchema = isPlainInteger(data.schemaVersion) ? data.schemaVersion : (data.session as Record<string, unknown>).schemaVersion;

  // Rebuild a SavedSessionV2-shaped record for the serializer. The BFF list
  // detail response has no createdAt for active rows; updatedAt is reused so
  // resume round-trips deterministically (createdAt is display-only locally).
  const record: unknown = {
    ...(data.session as Record<string, unknown>),
    schemaVersion: rawSchema,
    isComplete: false,
    createdAt: updatedAt || '2020-01-01T00:00:00Z',
    updatedAt: updatedAt || '2020-01-01T00:00:00Z',
    ...(version !== null ? { version } : {}),
  };

  const result = deserializeSession(record);
  if (!result.ok) {
    throw result.error;
  }
  return { session: result.session, version, updatedAt };
}

export interface PutSessionOptions {
  expectedVersion: number;
  idempotencyKey: string;
  signal?: AbortSignal;
}

/**
 * `PUT /api/v1/sessions/{id}` — versioned create/update. `expectedVersion: 0`
 * creates; server assigns the new version. 409 surfaces as
 * SessionConflictError with the server's current version.
 */
export async function putSession(
  sessionId: string,
  record: SavedSessionV2,
  options: PutSessionOptions
): Promise<PutSessionResult> {
  assertSessionId(sessionId);
  if (!isNonNegativeInteger(options.expectedVersion)) {
    throw new ApiError(0, 'VALIDATION_FAILED');
  }
  const payload = toSessionPayload(record);

  const data = await mutateWithIdempotency<unknown>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    'PUT',
    {
      idempotencyKey: options.idempotencyKey,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      body: { session: payload, expectedVersion: options.expectedVersion },
    }
  );

  if (!isRecord(data) || data.sessionId !== sessionId) {
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
  const rawVersion = data.version;
  const rawUpdatedAt = data.updatedAt;
  return {
    sessionId,
    version: isPlainInteger(rawVersion) && rawVersion >= 0 ? rawVersion : null,
    updatedAt:
      typeof rawUpdatedAt === 'string' && isIsoTimestamp(rawUpdatedAt) ? rawUpdatedAt : null,
  };
}

export interface CompleteSessionOptions {
  expectedVersion: number;
  idempotencyKey: string;
  elapsedMs?: number;
  mistakes?: number;
  hintsUsed?: number;
  signal?: AbortSignal;
}

/**
 * `POST /api/v1/sessions/{id}/complete` — the server re-verifies the STORED
 * grid against the variant rules (REQ-056/091(5)); the client only relays the
 * claim. Idempotent per Idempotency-Key; a duplicate completion returns the
 * previously recorded result (BFF replay) or 409 IDEMPOTENCY_CONFLICT on a
 * key/body mismatch.
 */
export async function completeSession(
  sessionId: string,
  options: CompleteSessionOptions
): Promise<CompletionResult> {
  assertSessionId(sessionId);
  if (!isNonNegativeInteger(options.expectedVersion)) {
    throw new ApiError(0, 'VALIDATION_FAILED');
  }
  const body: Record<string, unknown> = { expectedVersion: options.expectedVersion };
  if (options.elapsedMs !== undefined) {
    if (!isNonNegativeInteger(options.elapsedMs)) throw new ApiError(0, 'VALIDATION_FAILED');
    body.elapsedMs = options.elapsedMs;
  }
  if (options.mistakes !== undefined) {
    if (!isNonNegativeInteger(options.mistakes)) throw new ApiError(0, 'VALIDATION_FAILED');
    body.mistakes = options.mistakes;
  }
  if (options.hintsUsed !== undefined) {
    if (!isNonNegativeInteger(options.hintsUsed)) throw new ApiError(0, 'VALIDATION_FAILED');
    body.hintsUsed = options.hintsUsed;
  }

  const data = await mutateWithIdempotency<unknown>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/complete`,
    'POST',
    {
      idempotencyKey: options.idempotencyKey,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      body,
    }
  );

  if (
    !isRecord(data) ||
    typeof data.gameId !== 'string' ||
    data.gameId.length === 0 ||
    data.gameId.length > 200
  ) {
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
  const completedAt =
    typeof data.completedAt === 'string' && isIsoTimestamp(data.completedAt)
      ? data.completedAt
      : '';
  return { gameId: data.gameId, completedAt };
}

/** `DELETE /api/v1/sessions/{id}` — 204; 404 (missing or not owned) surfaces
 * as an ApiError. The caller confirms before invoking (REQ-053). */
export async function deleteSession(sessionId: string): Promise<void> {
  assertSessionId(sessionId);
  await apiRequest(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}
