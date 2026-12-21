// Local web-storage primitives for the persistence layer (REQ-050/052/057/089).
//
// Two kinds of data live in localStorage — and ONLY these two:
//  1. the guest draft (survives sign-out, REQ-044/046), and
//  2. the bounded unsynced cache of account session records (cleared on
//     sign-out via registerProtectedCacheCleaner, REQ-083).
//
// HARD RULES (mirroring the T-009 auth layer):
// - Tokens, CSRF values and cookies are NEVER written here. The CSRF token
//   lives only in src/api/csrf.ts memory; nothing in this module reads it.
// - Every value written is a session record already validated by
//   src/state/serializer.ts (allowlist + 64 KB cap), so corrupt or hostile
//   payloads cannot enter the cache through this API.
// - Reads are fail-closed: invalid JSON or shape-invalid entries become null
//   and are removed; the game never crashes on storage errors.

/** Guest draft (schema v2), pre-account local progress (REQ-052). */
export const GUEST_DRAFT_KEY = 'sudoku.guest.draft.v2';

/** Bounded offline cache of unsynced account-session records (REQ-057). */
export const UNSYNCED_CACHE_KEY = 'sudoku.sessions.unsynced.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Deterministic in-memory fallback for non-browser environments; keeps the
 * persistence engine testable without stubbing globals. */
export function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/** Resolve the storage backend: explicit override first, then
 * `window.localStorage`, then an in-memory store. Throws never. */
export function resolveStorage(override?: StorageLike): StorageLike {
  if (override !== undefined) return override;
  try {
    if (typeof localStorage !== 'undefined' && localStorage !== null) {
      return localStorage;
    }
  } catch {
    // Access can throw (private mode); fall through to memory.
  }
  return createMemoryStorage();
}

/** Read and JSON-parse an entry; invalid JSON is removed and reported as
 * null (fail-closed, never throws). */
export function readJson(storage: StorageLike, key: string): unknown {
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null || raw.length === 0) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore: the value is unreadable anyway.
    }
    return null;
  }
}

/** Serialize and write an entry. Returns false when the write failed
 * (quota exceeded / disabled storage) instead of throwing. */
export function writeJson(storage: StorageLike, key: string, value: unknown): boolean {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return false;
  }
  try {
    storage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

export function remove(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Best effort.
  }
}
