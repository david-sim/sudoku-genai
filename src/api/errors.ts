// Error codes and user-facing copy for the BFF error envelope
// (docs/ARCHITECTURE.md §4.1). The client NEVER renders server-provided
// error messages: copy is fixed per code so no PII or vendor detail can
// leak into the DOM or console (REQ-080/REQ-083).

export const AUTH_REQUIRED = 'AUTH_REQUIRED';
export const REAUTH_REQUIRED = 'REAUTH_REQUIRED';
export const CSRF_FAILED = 'CSRF_FAILED';
export const NETWORK_ERROR = 'NETWORK_ERROR';

/** Allowlist of envelope codes (§4.1 table) plus the client-local network
 * code. Anything else is normalised to INTERNAL_ERROR. */
export const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set([
  AUTH_REQUIRED,
  REAUTH_REQUIRED,
  CSRF_FAILED,
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'VERSION_CONFLICT',
  'SESSION_LIMIT_REACHED',
  'IDEMPOTENCY_CONFLICT',
  'ACCOUNT_DELETING',
  'RATE_LIMITED',
  'DEPENDENCY_UNAVAILABLE',
  'INTERNAL_ERROR',
  NETWORK_ERROR,
]);

const GENERIC_MESSAGE = 'Something went wrong. Please try again.';

const COPY_BY_CODE: Readonly<Record<string, string>> = {
  [AUTH_REQUIRED]: 'Please sign in to continue.',
  [REAUTH_REQUIRED]: 'Your session has expired. Please sign in again.',
  [CSRF_FAILED]: 'Your session may have expired. Please sign in again.',
  FORBIDDEN: 'You do not have access to this resource.',
  NOT_FOUND: 'The requested item was not found.',
  VALIDATION_FAILED: 'The request was rejected. Please check your input.',
  PAYLOAD_TOO_LARGE: 'This game is too large to save.',
  UNSUPPORTED_MEDIA_TYPE: 'Unsupported request format.',
  VERSION_CONFLICT: 'This game changed elsewhere. Reload to get the latest.',
  SESSION_LIMIT_REACHED: 'Too many active sessions. Sign out somewhere and retry.',
  IDEMPOTENCY_CONFLICT: 'That save could not be completed. Please retry.',
  ACCOUNT_DELETING: 'This account is already being deleted.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  DEPENDENCY_UNAVAILABLE: 'The service is temporarily unavailable. Try again soon.',
  INTERNAL_ERROR: GENERIC_MESSAGE,
  [NETWORK_ERROR]: 'Network unavailable. Check your connection and try again.',
};

/** Fixed, PII-free copy for a (normalised) error code. */
export function messageForCode(code: string): string {
  return COPY_BY_CODE[code] ?? GENERIC_MESSAGE;
}

export class ApiError extends Error {
  /** HTTP status; 0 for network/protocol failures (never a fabricated vendor status). */
  readonly status: number;
  /** Normalised envelope code (always inside KNOWN_ERROR_CODES). */
  readonly code: string;
  /** Correlation id from the envelope/X-Request-ID, only when well-formed. */
  readonly requestId: string | null;
  /** True when the request never reached the BFF (offline/DNS/abort). */
  readonly offline: boolean;

  constructor(
    status: number,
    code: string,
    options: { requestId?: string | null; offline?: boolean } = {}
  ) {
    const normalised = KNOWN_ERROR_CODES.has(code) ? code : 'INTERNAL_ERROR';
    super(messageForCode(normalised));
    this.name = 'ApiError';
    this.status = status;
    this.code = normalised;
    this.requestId = options.requestId ?? null;
    this.offline = options.offline ?? false;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}
