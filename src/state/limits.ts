// Bounds for saved sessions, guest drafts and move history (T-013).
//
// Spec references:
// - 65,536-byte payload cap per session record (section 16.10.8).
// - 5,000 move entries maximum per session payload (section 16.10.8).
//
// A compact move tuple serializes to at most 13 bytes for a 12x12 grid
// ("[11,11,12,12]" plus a separating comma = 14 bytes per move). 5,000 moves
// alone would therefore exceed the 64 KB cap, so the serializer retains the
// most recent RETAINED_MOVES_LIMIT moves and records the loss explicitly via
// `movesTruncated` / `droppedMoveCount`. The measured worst-case 12x12
// payload at this bound is asserted in src/__tests__/sessionSerializer.test.ts.
export const MAX_SESSION_PAYLOAD_BYTES = 65536;

// Hard spec bound; a record with more entries is rejected as
// INVALID_MOVE_HISTORY before any per-move work is done.
export const MAX_SESSION_MOVES = 5000;

// Retention policy: keep the most recent 4,000 moves. With the worst-case
// 14-byte encoding this leaves several kilobytes of headroom for the puzzle,
// current grid and metadata inside the 64 KB cap.
export const RETAINED_MOVES_LIMIT = 4000;

// Current schema version written by the serializer (v1 is read-only).
export const CURRENT_SESSION_SCHEMA_VERSION = 2 as const;

// Optional free-form client version string limit (defensive length cap).
export const MAX_CLIENT_VERSION_LENGTH = 64;
