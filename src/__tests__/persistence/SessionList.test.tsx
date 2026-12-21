// Component tests for <SessionList> (REQ-053/055/057/089; WCAG 2.1 AA):
// sync labels, empty/loading/error states, keyboard-operable two-step delete
// with aria-live announcements, and the useSessions container against the
// mocked BFF. No live network; no tokens in storage.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SessionList } from '../../components/SessionList';
import type { SessionItem } from '../../persistence/useSessions';
import { GUEST_DRAFT_ITEM_ID, buildSessionItems, useSessions } from '../../persistence/useSessions';
import { saveGuestDraft } from '../../persistence/guestDraft';
import { createSessionSync } from '../../persistence/sessionSync';
import type { SessionSync } from '../../persistence/sessionSync';
import { UNSYNCED_CACHE_KEY, createMemoryStorage } from '../../persistence/storage';
import { clearCsrfToken, setCsrfToken } from '../../api/csrf';
import { applyMove, createSessionState } from '../../state/session';
import {
  TEST_CSRF,
  authedSession,
  createFetchHarness,
  errorEnvelope,
  stubFetch,
} from '../api/fetchMock';
import type { MockReply, RecordedCall } from '../api/fetchMock';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  TEST_UPDATED_AT,
  puzzleCells,
} from '../helpers/stateFixtures';

function item(overrides: Partial<SessionItem> = {}): SessionItem {
  return {
    kind: 'server',
    sessionId: TEST_SESSION_ID,
    size: 9,
    difficulty: 'hard',
    variant: 'classic',
    elapsedMs: 92_000,
    updatedAt: TEST_UPDATED_AT,
    isComplete: false,
    syncLabel: 'synced',
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCsrfToken();
  window.localStorage.clear();
});

describe('SessionList presentation', () => {
  it('labels every sync state explicitly', () => {
    render(
      <SessionList
        items={[
          item({ sessionId: 'a', syncLabel: 'synced' }),
          item({ sessionId: 'b', kind: 'unsynced', syncLabel: 'unsynced' }),
          item({ sessionId: 'c', kind: 'unsynced', syncLabel: 'failed' }),
          item({ sessionId: 'd', kind: 'draft', syncLabel: 'local' }),
        ]}
        onResume={() => undefined}
        onDelete={() => undefined}
      />
    );
    expect(screen.getAllByText('Synced')).toHaveLength(1);
    expect(screen.getByText('Unsynced — kept on this device')).toBeInTheDocument();
    expect(screen.getByText('Sync failed — kept on this device')).toBeInTheDocument();
    expect(screen.getByText('Saved on this device')).toBeInTheDocument();
    // Size/difficulty and time are rendered for each entry.
    expect(screen.getAllByText('9×9 · Hard').length).toBeGreaterThanOrEqual(4);
    const metas = screen.getAllByText((_content, element) =>
      element?.classList.contains('session-item-meta') === true &&
      element.textContent!.includes('Time 01:32')
    );
    expect(metas).toHaveLength(4);
  });

  it('shows loading, empty and error states', () => {
    const { rerender } = render(
      <SessionList items={[]} loading onResume={() => undefined} onDelete={() => undefined} />
    );
    expect(screen.getByText('Loading your saved games…')).toBeInTheDocument();

    rerender(<SessionList items={[]} onResume={() => undefined} onDelete={() => undefined} />);
    expect(screen.getByText(/No saved games yet/)).toBeInTheDocument();

    rerender(
      <SessionList
        items={[]}
        error="You are offline. Please try again."
        onReload={() => undefined}
        onResume={() => undefined}
        onDelete={() => undefined}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('You are offline');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('offers Sync now only when something is waiting', () => {
    const { rerender } = render(
      <SessionList
        items={[item()]}
        onRetrySync={() => undefined}
        onResume={() => undefined}
        onDelete={() => undefined}
      />
    );
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
    rerender(
      <SessionList
        items={[item({ kind: 'unsynced', syncLabel: 'unsynced' })]}
        onRetrySync={() => undefined}
        onResume={() => undefined}
        onDelete={() => undefined}
      />
    );
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
  });

  it('resumes the exact item that was clicked', async () => {
    const user = userEvent.setup();
    const onResume = vi.fn();
    const target = item({ sessionId: 'b', size: 4, difficulty: undefined, variant: 'anti_knight' });
    render(
      <SessionList
        items={[item(), target]}
        onResume={onResume}
        onDelete={() => undefined}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Resume 4×4 · Anti-Knight' }));
    expect(onResume).toHaveBeenCalledWith(target);
  });

  it('deletes only after an inline confirmation and announces the result', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn().mockResolvedValue({ ok: true });
    render(<SessionList items={[item()]} onResume={() => undefined} onDelete={onDelete} />);

    await user.click(screen.getByRole('button', { name: 'Delete 9×9 · Hard' }));
    const confirm = screen.getByRole('group', { name: 'Confirm deleting 9×9 · Hard' });
    expect(confirm).toHaveFocus();
    expect(onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('The saved game was deleted.')).toBeInTheDocument();
    expect(onDelete).toHaveBeenCalledWith(item());
  });

  it('cancels the confirmation without deleting', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(<SessionList items={[item()]} onResume={() => undefined} onDelete={onDelete} />);
    await user.click(screen.getByRole('button', { name: 'Delete 9×9 · Hard' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group')).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('surfaces a failed delete (reauth copy) without pretending success', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn().mockResolvedValue({ ok: false, code: 'REAUTH_REQUIRED' });
    render(<SessionList items={[item()]} onResume={() => undefined} onDelete={onDelete} />);
    await user.click(screen.getByRole('button', { name: 'Delete 9×9 · Hard' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(
      await screen.findByText(/Sign in again to manage saved games/)
    ).toBeInTheDocument();
  });
});

describe('buildSessionItems merge rules', () => {
  it('prefers the newest local copy over the server row and appends the draft', () => {
    const items = buildSessionItems(
      [
        {
          sessionId: TEST_SESSION_ID,
          size: 9,
          status: 'active',
          elapsedMs: 1000,
          updatedAt: TEST_UPDATED_AT,
          isComplete: false,
        },
        {
          sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          size: 6,
          status: 'active',
          elapsedMs: 2000,
          updatedAt: TEST_UPDATED_AT,
          isComplete: false,
        },
      ],
      [
        {
          sessionId: TEST_SESSION_ID,
          record: {
            schemaVersion: 2,
            sessionId: TEST_SESSION_ID,
            size: 9,
            variant: 'classic',
            variantVersion: 1,
            puzzle: [],
            grid: [],
            elapsedMs: 5000,
            timerStatus: 'paused',
            isComplete: false,
            moves: [],
            createdAt: TEST_CREATED_AT,
            updatedAt: TEST_UPDATED_AT,
          },
          baseVersion: 3,
          completion: null,
          idempotencyKey: 'k',
          completionIdempotencyKey: null,
          syncStatus: 'unsynced',
          attempts: 1,
          lastErrorCode: null,
          queuedAt: TEST_UPDATED_AT,
        },
      ],
      {
        sessionId: undefined,
        size: 4,
        variant: 'classic',
        variantVersion: 1,
        puzzle: [],
        grid: [],
        elapsedMs: 7000,
        timerStatus: 'running',
        isComplete: false,
        moves: [],
        movesTruncated: false,
        droppedMoveCount: 0,
        createdAt: TEST_CREATED_AT,
        updatedAt: TEST_UPDATED_AT,
      }
    );
    expect(items.map((entry) => entry.sessionId)).toEqual([
      TEST_SESSION_ID,
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      GUEST_DRAFT_ITEM_ID,
    ]);
    expect(items[0].syncLabel).toBe('unsynced'); // local copy wins, not 'synced'
    expect(items[0].elapsedMs).toBe(5000);
    expect(items[2].kind).toBe('draft');
  });
});

// ---------------------------------------------------------------------------
// Container hook against the mocked BFF + real sync engine
// ---------------------------------------------------------------------------

function stateFixture(): ReturnType<typeof createSessionState> {
  return applyMove(
    createSessionState({
      sessionId: TEST_SESSION_ID,
      size: 4,
      variant: 'classic',
      variantVersion: 1,
      initialGrid: puzzleCells(4, [[0, 0, 1]]),
      elapsedMs: 1000,
      timerStatus: 'paused',
      createdAt: TEST_CREATED_AT,
      updatedAt: TEST_UPDATED_AT,
      now: FIXED_NOW,
    }),
    0,
    1,
    2
  ).state;
}

let signedIn = true;
let engine: SessionSync | null = null;
let storage = createMemoryStorage();

function routes(extra: Record<string, () => MockReply> = {}) {
  return (call: RecordedCall): MockReply => {
    const key = `${call.method} ${call.url}`;
    if (extra[key]) return extra[key]();
    if (call.url === '/api/auth/session') {
      return { status: 200, body: authedSession() };
    }
    return { status: 404, body: errorEnvelope('NOT_FOUND') };
  };
}

function ListProbe({ onApi }: { onApi: (api: ReturnType<typeof useSessions>) => void }) {
  const sync = engine;
  if (sync === null) throw new Error('engine missing');
  const api = useSessions({ sync, isSignedIn: () => signedIn });
  onApi(api);
  return (
    <SessionList
      items={api.items}
      loading={api.loading}
      error={api.error}
      onResume={(entry) => void api.resume(entry)}
      onDelete={(entry) => api.remove(entry)}
      onRetrySync={() => void api.retrySync()}
      onReload={() => void api.reload()}
    />
  );
}

describe('useSessions container (REQ-053/055/057)', () => {
  beforeEach(() => {
    storage = createMemoryStorage();
    signedIn = true;
    setCsrfToken(TEST_CSRF);
  });

  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('guest view lists the local draft without any network call', async () => {
    signedIn = false;
    const harness = createFetchHarness(routes());
    stubFetch(harness.fetchMock);
    engine = createSessionSync({ isSignedIn: () => signedIn, storage });
    saveGuestDraft(stateFixture());

    let api: ReturnType<typeof useSessions> | null = null;
    render(<ListProbe onApi={(value) => { api = value; }} />);
    expect(api).not.toBeNull();
    expect(await screen.findByText('Saved on this device')).toBeInTheDocument();
    expect(harness.calls.filter((call) => call.url.startsWith('/api/v1/'))).toHaveLength(0);
  });

  it('signed-in view lists server sessions and unsynced cache entries', async () => {
    const harness = createFetchHarness(
      routes({
        'GET /api/v1/sessions?status=active&limit=50': () => ({
          status: 200,
          body: {
            items: [
              {
                sessionId: TEST_SESSION_ID,
                size: 9,
                difficulty: 'hard',
                status: 'active',
                elapsedMs: 4000,
                updatedAt: TEST_UPDATED_AT,
                isComplete: false,
              },
            ],
            nextCursor: null,
          },
        }),
      })
    );
    stubFetch(harness.fetchMock);
    engine = createSessionSync({ isSignedIn: () => signedIn, storage });
    // A parked offline entry (simulated via storage before engine reads).
    storage.setItem(
      UNSYNCED_CACHE_KEY,
      JSON.stringify([
        {
          sessionId: '22222222-2222-4222-8222-222222222222',
          record: {
            schemaVersion: 2,
            sessionId: '22222222-2222-4222-8222-222222222222',
            size: 6,
            variant: 'classic',
            variantVersion: 1,
            puzzle: [
              [1, 2, 3, 4, 5, 6],
              [4, 5, 6, 1, 2, 3],
              [2, 3, 4, 5, 6, 1],
              [5, 6, 1, 2, 3, 4],
              [3, 1, 5, 6, 4, 2],
              [6, 4, 2, 3, 1, 5],
            ],
            grid: [
              [1, 2, 3, 4, 5, 6],
              [4, 5, 6, 1, 2, 3],
              [2, 3, 4, 5, 6, 1],
              [5, 6, 1, 2, 3, 4],
              [3, 1, 5, 6, 4, 2],
              [6, 4, 2, 3, 1, 5],
            ],
            elapsedMs: 1500,
            timerStatus: 'paused',
            isComplete: false,
            moves: [],
            createdAt: TEST_CREATED_AT,
            updatedAt: TEST_UPDATED_AT,
          },
          baseVersion: 1,
          completion: null,
          idempotencyKey: 'retry-key-1',
          completionIdempotencyKey: null,
          syncStatus: 'unsynced',
          attempts: 1,
          lastErrorCode: 'NETWORK_ERROR',
          queuedAt: TEST_UPDATED_AT,
        },
      ])
    );

    render(<ListProbe onApi={() => undefined} />);
    expect(await screen.findByText('Synced')).toBeInTheDocument();
    expect(screen.getByText('Unsynced — kept on this device')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
  });

  it('delete removes the server row (204) and the announcement appears', async () => {
    const user = userEvent.setup();
    let deleted = false;
    const harness = createFetchHarness(
      routes({
        'GET /api/v1/sessions?status=active&limit=50': () => ({
          status: 200,
          body: {
            items: [
              {
                sessionId: TEST_SESSION_ID,
                size: 9,
                status: 'active',
                elapsedMs: 4000,
                updatedAt: TEST_UPDATED_AT,
                isComplete: false,
              },
            ],
            nextCursor: null,
          },
        }),
        [`DELETE /api/v1/sessions/${TEST_SESSION_ID}`]: () => {
          deleted = true;
          return { status: 204 };
        },
      })
    );
    stubFetch(harness.fetchMock);
    engine = createSessionSync({ isSignedIn: () => signedIn, storage });

    render(<ListProbe onApi={() => undefined} />);
    await screen.findByText('Synced');
    await user.click(screen.getByRole('button', { name: 'Delete 9×9' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('The saved game was deleted.')).toBeInTheDocument();
    expect(deleted).toBe(true);
  });

  it('Sync now flushes parked entries through the engine and refreshes the list', async () => {
    const user = userEvent.setup();
    const putSeen: RecordedCall[] = [];
    let offline = true;
    let listCalls = 0;
    const harness = createFetchHarness((call) => {
      if (call.method === 'PUT' && call.url === `/api/v1/sessions/${TEST_SESSION_ID}`) {
        if (offline) return { networkError: true };
        putSeen.push(call);
        return {
          status: 200,
          body: { sessionId: TEST_SESSION_ID, version: 2, updatedAt: '2026-01-01T00:10:00.000Z' },
        };
      }
      if (call.method === 'GET' && call.url.startsWith('/api/v1/sessions?')) {
        listCalls += 1;
        return { status: 200, body: { items: [], nextCursor: null } };
      }
      if (call.url === '/api/auth/session') return { status: 200, body: authedSession() };
      return { status: 404, body: errorEnvelope('NOT_FOUND') };
    });
    stubFetch(harness.fetchMock);
    engine = createSessionSync({ isSignedIn: () => signedIn, storage });

    // Park an entry via a failed (offline) save.
    engine.begin(stateFixture(), 1);
    await engine.flushNow(stateFixture());
    expect(engine.unsyncedEntries()).toHaveLength(1);
    const listBefore = listCalls;

    let api!: ReturnType<typeof useSessions>;
    render(
      <ListProbe
        onApi={(value) => {
          api = value;
        }}
      />
    );
    await screen.findByText('Unsynced — kept on this device');

    offline = false;
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    await vi.waitFor(() => expect(api.items.every((entry) => entry.syncLabel === 'synced')).toBe(true));
    expect(putSeen).toHaveLength(1);
    expect(listCalls).toBeGreaterThan(listBefore);
    expect(harness.calls.every((call) => !call.headers.Authorization)).toBe(true);
  });
});
