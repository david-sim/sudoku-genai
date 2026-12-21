// Shared runtime validation helpers for session records and drafts (T-013).

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Canonical UUID v4, as required for client-generated session IDs
// (spec section 16.4.3).
export function isCanonicalUuidV4(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4_PATTERN.test(value);
}

// Accepts ISO-8601-style timestamps (with a timezone designator). Length is
// bounded defensively; the value must be parseable.
export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 10 || value.length > 64) return false;
  return Number.isFinite(Date.parse(value));
}

export function isPlainInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

export function isNonNegativeInteger(value: unknown): value is number {
  return isPlainInteger(value) && value >= 0;
}
