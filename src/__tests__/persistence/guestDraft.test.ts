import { beforeEach, describe, expect, it } from 'vitest';

import {
  GUEST_DRAFT_KEY,
  createMemoryStorage,
} from '../../persistence/storage';
import {
  clearGuestDraft,
  hasGuestDraft,
  loadGuestDraft,
  saveGuestDraft,
} from '../../persistence/guestDraft';
import { clearProtectedCaches } from '../../api/client';
import { applyMove, createSessionState } from '../../state/session';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  TEST_UPDATED_AT,
  puzzleCells,
} from '../helpers/stateFixtures';

function makeSession() {
  const base = createSessionState({
    sessionId: TEST_SESSION_ID,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    initialGrid: puzzleCells(4, [[0, 0, 1]]),
    elapsedMs: 7777,
    timerStatus: 'running',
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: FIXED_NOW,
  });
  return applyMove(base, 0, 1, 2).state;
}

describe('guest local draft store (REQ-050/052/088/089)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearProtectedCaches();
  });

  it('round-trips a signed-out game through web storage', () => {
    const session = makeSession();
    const result = saveGuestDraft(session);
    expect(result).toEqual({ ok: true, persisted: true });

    const loaded = loadGuestDraft();
    expect(loaded.status).toBe('draft');
    if (loaded.status !== 'draft') return;
    expect(loaded.session.puzzle).toEqual(session.puzzle);
    expect(loaded.session.grid).toEqual(session.grid);
    expect(loaded.session.size).toBe(4);
    expect(loaded.session.variant).toBe('classic');
    expect(loaded.session.variantVersion).toBe(1);
    expect(loaded.session.elapsedMs).toBe(7777);
    expect(loaded.session.timerStatus).toBe('running');
  });

  it('stores under one dedicated namespaced key with no credentials', () => {
    saveGuestDraft(makeSession());
    const raw = window.localStorage.getItem(GUEST_DRAFT_KEY);
    expect(raw).toContain('"schemaVersion":2');
    expect(raw).not.toMatch(/token|authorization|cookie/i);
    expect(hasGuestDraft()).toBe(true);
  });

  it('accepts an injected storage backend and stamps updatedAt when missing', () => {
    const storage = createMemoryStorage();
    const session = { ...makeSession(), updatedAt: '' };
    const result = saveGuestDraft(session, {
      storage,
      now: () => new Date('2026-12-22T10:00:00.000Z'),
    });
    expect(result.persisted).toBe(true);
    const loaded = loadGuestDraft({ storage });
    expect(loaded.status).toBe('draft');
    if (loaded.status !== 'draft') return;
    expect(loaded.session.updatedAt).toBe('2026-12-22T10:00:00.000Z');
  });

  it('reports a failed write without throwing (quota / disabled storage)', () => {
    const hostile = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
      removeItem: () => undefined,
    };
    const result = saveGuestDraft(makeSession(), { storage: hostile });
    expect(result).toEqual({ ok: true, persisted: false });
  });

  it('rejects a corrupt SessionState via the serializer (fail-closed)', () => {
    const broken = { nothing: 'valid' } as never;
    expect(() => saveGuestDraft(broken, { storage: createMemoryStorage() })).toThrow();
    expect(hasGuestDraft()).toBe(false);
  });

  it('reports a stored unknown schema version as invalid and removes it', () => {
    saveGuestDraft(makeSession());
    const raw = window.localStorage.getItem(GUEST_DRAFT_KEY) ?? '{}';
    window.localStorage.setItem(
      GUEST_DRAFT_KEY,
      JSON.stringify({ ...JSON.parse(raw), schemaVersion: 3 })
    );

    const loaded = loadGuestDraft();
    expect(loaded.status).toBe('invalid');
    if (loaded.status === 'invalid') {
      expect(loaded.error.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
    }
    // Removed so it can never be half-resumed; next load reports empty.
    expect(window.localStorage.getItem(GUEST_DRAFT_KEY)).toBeNull();
    expect(loadGuestDraft().status).toBe('empty');
  });

  it('survives malformed JSON as an empty result (no crash)', () => {
    window.localStorage.setItem(GUEST_DRAFT_KEY, '{definitely not json');
    expect(loadGuestDraft().status).toBe('empty');
  });

  it('clears the draft explicitly (save & exit)', () => {
    saveGuestDraft(makeSession());
    clearGuestDraft();
    expect(loadGuestDraft().status).toBe('empty');
    expect(hasGuestDraft()).toBe(false);
  });

  it('sign-out protected-cache clearing must not wipe the guest draft', () => {
    saveGuestDraft(makeSession());
    clearProtectedCaches();
    expect(loadGuestDraft().status).toBe('draft');
  });
});
