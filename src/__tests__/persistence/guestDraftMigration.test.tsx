// T-013 — guest-draft migration on sign-in (REQ-046; cap REQ-053; variant
// fields REQ-091(7)). All fetch traffic is mocked (no live calls).
//
// Engine coverage:
//   - guests never hit the network (isSignedIn guard);
//   - accept imports via PUT with a NEW UUIDv4 (create semantics,
//     expectedVersion 0, Idempotency-Key + CSRF);
//   - 409 VERSION_CONFLICT → copy-vs-server choice (copy = fresh UUID + fresh
//     key; server = draft preserved);
//   - 409 SESSION_LIMIT_REACHED surfaced (no silent drop/retry);
//   - transient failures keep the SAME attempt (replay-safe), success clears
//     the draft, every non-success path preserves it;
//   - variant/variantVersion validated before any call and preserved on the
//     wire; invalid or missing drafts are never offered.
// UI coverage: offer after sign-in, focus + Escape, live region, cancel
// preserves the draft, no raw server message in the DOM, no token writes.
// App coverage: real App mount → offer → accept → PUT + list refresh, with
// still exactly ONE /api/auth/session bootstrap.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../../App'
import {
  GuestDraftMigrationGate,
} from '../../components/GuestDraftMigration'
import {
  createGuestDraftMigration,
} from '../../persistence/guestDraftMigration'
import { saveGuestDraft } from '../../persistence/guestDraft'
import { GUEST_DRAFT_KEY, createMemoryStorage } from '../../persistence/storage'
import type { StorageLike } from '../../persistence/storage'
import { serializeGuestDraft } from '../../state/serializer'
import { applyMove, createSessionState } from '../../state/session'
import type { SessionState } from '../../types'
import { clearCsrfToken, setCsrfToken } from '../../api/csrf'
import { clearProtectedCaches } from '../../api/client'
import {
  TEST_CSRF,
  authedSession,
  createFetchHarness,
  errorEnvelope,
  signedOutSession,
  stubFetch,
} from '../api/fetchMock'
import type { FetchHarness, RecordedCall } from '../api/fetchMock'
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  puzzleCells,
} from '../helpers/stateFixtures'

// --- fixtures -----------------------------------------------------------------

const IMPORT_ID_1 = '11111111-1111-4111-8111-111111111111'
const IMPORT_ID_2 = '22222222-2222-4222-8222-222222222222'

function antiKnightDraft(size: 9 | 12 = 9): SessionState {
  const base = createSessionState({
    sessionId: TEST_SESSION_ID,
    size,
    difficulty: 'hard',
    variant: 'anti_knight',
    variantVersion: 1,
    initialGrid: puzzleCells(size, [
      [0, 0, 1],
      [0, 1, 2],
      [0, 2, 3],
    ]),
    elapsedMs: 65_000,
    timerStatus: 'paused',
    createdAt: TEST_CREATED_AT,
    updatedAt: '2026-01-01T00:05:00.000Z',
    now: FIXED_NOW,
  })
  return applyMove(base, 1, 0, 5).state
}

function classicDraft(): SessionState {
  return createSessionState({
    sessionId: TEST_SESSION_ID,
    size: 4,
    variant: 'classic',
    variantVersion: 1,
    initialGrid: puzzleCells(4, [
      [0, 0, 1],
      [0, 1, 2],
      [0, 2, 3],
      [0, 3, 4],
    ]),
    elapsedMs: 12_000,
    timerStatus: 'paused',
    createdAt: TEST_CREATED_AT,
    updatedAt: '2026-01-01T00:05:00.000Z',
    now: FIXED_NOW,
  })
}

function seedLocalStorageDraft(state: SessionState): void {
  window.localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify(serializeGuestDraft(state)))
}

function storedDraft(): string | null {
  return window.localStorage.getItem(GUEST_DRAFT_KEY)
}

// --- server routing -------------------------------------------------------------

interface ServerConfig {
  /** PUT replies in order; entries default to a successful create. */
  putReplies?: Array<'ok' | 'version-conflict' | 'limit' | 'network' | 'rate-limited'>
  signedInBootstrap?: boolean
}

function installServer(cfg: ServerConfig = {}): FetchHarness {
  const replies = cfg.putReplies ?? []
  let putCount = 0
  const harness = createFetchHarness((call: RecordedCall) => {
    const { url, method } = call
    if (url === '/api/auth/session') {
      return {
        status: 200,
        body: cfg.signedInBootstrap === false ? signedOutSession() : authedSession(),
      }
    }
    if (method === 'GET' && url.startsWith('/api/v1/sessions?')) {
      return { status: 200, body: { items: [], nextCursor: null } }
    }
    if (method === 'PUT' && /^\/api\/v1\/sessions\/[0-9a-f-]+$/.test(url)) {
      const kind = replies[putCount] ?? 'ok'
      putCount += 1
      if (kind === 'network') {
        return { networkError: true }
      }
      if (kind === 'version-conflict') {
        return {
          status: 409,
          body: {
            error: {
              code: 'VERSION_CONFLICT',
              message: 'raw conflict detail user@example.com',
              requestId: 'req-conflict',
              currentVersion: 7,
            },
          },
        }
      }
      if (kind === 'limit') {
        return { status: 409, body: errorEnvelope('SESSION_LIMIT_REACHED') }
      }
      if (kind === 'rate-limited') {
        return { status: 429, body: errorEnvelope('RATE_LIMITED') }
      }
      return {
        status: 201,
        body: {
          sessionId: url.split('/').pop(),
          version: 1,
          updatedAt: '2026-02-02T00:05:00.000Z',
        },
      }
    }
    return { status: 500, body: errorEnvelope('INTERNAL_ERROR') }
  })
  stubFetch(harness.fetchMock)
  return harness
}

function putCalls(calls: RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => call.method === 'PUT')
}

function v1Calls(calls: RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => call.url.startsWith('/api/v1/'))
}

function sessionOf(call: RecordedCall): Record<string, unknown> {
  return (call.body as { session: Record<string, unknown> }).session
}

function engineFor(options: {
  storage: StorageLike
  ids?: string[]
  signedIn?: boolean
}) {
  const ids = [...(options.ids ?? [IMPORT_ID_1, IMPORT_ID_2])]
  return createGuestDraftMigration({
    isSignedIn: () => options.signedIn ?? true,
    storage: options.storage,
    createSessionId: () => (ids.length > 0 ? (ids.shift() as string) : IMPORT_ID_2),
  })
}

// --- lifecycle -------------------------------------------------------------------

beforeEach(() => {
  window.localStorage.clear()
  clearProtectedCaches()
  clearCsrfToken()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearCsrfToken()
})

// --- engine ---------------------------------------------------------------------

describe('guestDraftMigration engine (REQ-046/053/091)', () => {
  it('signed-out users never trigger migration network; the draft is kept', async () => {
    const harness = installServer()
    const storage = createMemoryStorage()
    saveGuestDraft(antiKnightDraft(), { storage })
    const migration = engineFor({ storage, signedIn: false })

    expect(migration.inspect()).not.toBeNull()
    const outcome = await migration.importDraft()
    expect(outcome).toEqual({ status: 'failed', code: 'REAUTH_REQUIRED' })
    expect(harness.calls).toHaveLength(0)
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull()
  })

  it('inspect reports what would be imported and hides absent drafts', () => {
    const harness = installServer()
    const storage = createMemoryStorage()
    const migration = engineFor({ storage })
    expect(migration.inspect()).toBeNull()

    saveGuestDraft(antiKnightDraft(), { storage })
    expect(migration.inspect()).toMatchObject({
      size: 9,
      difficulty: 'hard',
      variant: 'anti_knight',
      variantVersion: 1,
      elapsedMs: 65_000,
      isComplete: false,
      moveCount: 1,
    })
    // inspect() is a local read: zero fetches.
    expect(harness.calls).toHaveLength(0)
  })

  it('accept imports via PUT with a NEW UUIDv4 (create), preserving variant fields', async () => {
    const harness = installServer()
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    saveGuestDraft(antiKnightDraft(), { storage })
    const migration = engineFor({ storage, ids: [IMPORT_ID_1] })

    const outcome = await migration.importDraft()
    expect(outcome.status).toBe('imported')

    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(1)
    const put = puts[0]
    expect(put.url).toBe(`/api/v1/sessions/${IMPORT_ID_1}`)
    expect(put.headers['Idempotency-Key']).toMatch(/^sk-/)
    expect(put.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(put.credentials).toBe('same-origin')
    expect((put.body as { expectedVersion: number }).expectedVersion).toBe(0)
    const session = sessionOf(put)
    // New session identity, never the draft's old id; variant fields verbatim.
    expect(session.sessionId).toBe(IMPORT_ID_1)
    expect(session.variant).toBe('anti_knight')
    expect(session.variantVersion).toBe(1)
    expect(session.size).toBe(9)
    expect(session.difficulty).toBe('hard')
    expect(session.elapsedMs).toBe(65_000)
    expect('isComplete' in session).toBe(false)
    // The guest draft is only replaced once the create is confirmed.
    expect(storage.getItem(GUEST_DRAFT_KEY)).toBeNull()
    // No deletion/overwrite traffic of existing server records.
    expect(harness.calls.some((call) => call.method === 'DELETE')).toBe(false)
  })

  it('409 conflict: copy choice re-creates with a fresh UUID + fresh key; draft cleared after success', async () => {
    const harness = installServer({ putReplies: ['version-conflict', 'ok'] })
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    saveGuestDraft(antiKnightDraft(), { storage })
    const migration = engineFor({ storage, ids: [IMPORT_ID_1, IMPORT_ID_2] })

    const first = await migration.importDraft()
    expect(first.status).toBe('conflict')
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull()

    const second = await migration.resolveConflict('copy')
    expect(second.status).toBe('imported')
    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(2)
    expect(puts[1].url).toBe(`/api/v1/sessions/${IMPORT_ID_2}`)
    expect(sessionOf(puts[1]).sessionId).toBe(IMPORT_ID_2)
    // A new attempt must NOT replay the rejected key/body.
    expect(puts[1].headers['Idempotency-Key']).not.toBe(puts[0].headers['Idempotency-Key'])
    expect(storage.getItem(GUEST_DRAFT_KEY)).toBeNull()
  })

  it('409 conflict: server choice keeps the draft and performs no further PUT', async () => {
    const harness = installServer({ putReplies: ['version-conflict'] })
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    saveGuestDraft(antiKnightDraft(), { storage })
    const migration = engineFor({ storage })

    expect((await migration.importDraft()).status).toBe('conflict')
    const outcome = await migration.resolveConflict('server')
    expect(outcome).toEqual({ status: 'server-kept' })
    expect(putCalls(harness.calls)).toHaveLength(1)
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull()
  })

  it('409 SESSION_LIMIT_REACHED surfaces the 20-active cap without silent retry', async () => {
    const harness = installServer({ putReplies: ['limit'] })
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    saveGuestDraft(classicDraft(), { storage })
    const migration = engineFor({ storage })

    const outcome = await migration.importDraft()
    expect(outcome).toEqual({ status: 'limit' })
    expect(putCalls(harness.calls)).toHaveLength(1)
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull()
  })

  it('transient failure keeps the same attempt: retry replays the same UUID + Idempotency-Key', async () => {
    const harness = installServer({ putReplies: ['network', 'ok'] })
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    saveGuestDraft(classicDraft(), { storage })
    const migration = engineFor({ storage, ids: [IMPORT_ID_1] })

    const failed = await migration.importDraft()
    expect(failed).toEqual({ status: 'failed', code: 'NETWORK_ERROR' })
    expect(storage.getItem(GUEST_DRAFT_KEY)).not.toBeNull()

    const ok = await migration.importDraft()
    expect(ok.status).toBe('imported')
    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(2)
    expect(puts[1].url).toBe(puts[0].url)
    expect(puts[1].headers['Idempotency-Key']).toBe(puts[0].headers['Idempotency-Key'])
    expect(storage.getItem(GUEST_DRAFT_KEY)).toBeNull()
  })

  it('draft vanishing mid-flow reports empty without any PUT', async () => {
    const harness = installServer()
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    saveGuestDraft(classicDraft(), { storage })
    const migration = engineFor({ storage })

    storage.removeItem(GUEST_DRAFT_KEY)
    const outcome = await migration.importDraft()
    expect(outcome).toEqual({ status: 'empty' })
    expect(putCalls(harness.calls)).toHaveLength(0)
  })

  it('a draft violating variant rules is fail-closed: never offered, never sent', () => {
    const harness = installServer()
    setCsrfToken(TEST_CSRF)
    const storage = createMemoryStorage()
    // Anti-Knight on 4×4 is not allowed (§4.4): the serializer rejects the
    // stored value, so inspect() must find nothing to offer.
    const corrupted = {
      ...(JSON.parse(JSON.stringify(serializeGuestDraft(classicDraft()))) as Record<string, unknown>),
      variant: 'anti_knight',
      variantVersion: 1,
    }
    storage.setItem(GUEST_DRAFT_KEY, JSON.stringify(corrupted))

    const migration = engineFor({ storage })
    expect(migration.inspect()).toBeNull()
    expect(harness.calls).toHaveLength(0)
  })
})

// --- gate / UI -------------------------------------------------------------------

describe('GuestDraftMigrationGate (offer, focus, choices)', () => {
  it('signed-out with a draft: no offer and zero /api/v1 traffic', async () => {
    const harness = installServer({ signedInBootstrap: false })
    seedLocalStorageDraft(antiKnightDraft())

    render(<GuestDraftMigrationGate />)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(v1Calls(harness.calls)).toHaveLength(0)
    expect(storedDraft()).not.toBeNull()
  })

  it('sign-in transition with a draft offers migration with full summary + focus', async () => {
    const harness = installServer()
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)

    render(<GuestDraftMigrationGate />)
    const dialog = await screen.findByRole('dialog', { name: 'Import your guest game?' })
    expect(within(dialog).getByText(/9×9 · Hard · Anti-Knight/)).toBeTruthy()
    expect(within(dialog).getByText(/Time 01:05/)).toBeTruthy()
    expect(within(dialog).getByText(/1 move/)).toBeTruthy()
    // Acceptance criterion: the offer states what imports and how it is stored.
    expect(within(dialog).getByText(/NEW session/)).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe('Import to my account')
    )

    // No migration network before the user accepts.
    expect(putCalls(harness.calls)).toHaveLength(0)
  })

  it('cancel keeps the draft, closes the offer and performs no PUT', async () => {
    const harness = installServer()
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)

    const user = userEvent.setup()
    render(<GuestDraftMigrationGate />)
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Not now' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(storedDraft()).not.toBeNull()
    expect(v1Calls(harness.calls)).toHaveLength(0)
  })

  it('Escape dismisses the offer and preserves the guest draft', async () => {
    installServer()
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)

    const user = userEvent.setup()
    render(<GuestDraftMigrationGate />)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(storedDraft()).not.toBeNull()
  })

  it('accept imports via PUT and reports success; no raw server text; no tokens stored', async () => {
    const harness = installServer()
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)
    const importedIds: string[] = []

    const user = userEvent.setup()
    render(
      <GuestDraftMigrationGate
        createSessionId={() => IMPORT_ID_1}
        onImported={(id) => importedIds.push(id)}
      />
    )
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))

    expect(await screen.findByText('Imported to your account')).toBeTruthy()
    expect(importedIds).toEqual([IMPORT_ID_1])
    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(1)
    expect(puts[0].url).toBe(`/api/v1/sessions/${IMPORT_ID_1}`)
    expect(sessionOf(puts[0]).variant).toBe('anti_knight')
    expect(storedDraft()).toBeNull()
    expect(document.body.textContent).not.toMatch(/user@example.com|raw server detail|raw conflict/)

    // No token/secret ever reaches web storage.
    for (const key of Object.keys(window.localStorage)) {
      expect(window.localStorage.getItem(key) ?? '').not.toContain(TEST_CSRF)
    }

    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('conflict offers copy-vs-server through the UI (copy path re-creates)', async () => {
    const harness = installServer({ putReplies: ['version-conflict', 'ok'] })
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)
    let idTick = 0

    const user = userEvent.setup()
    render(
      <GuestDraftMigrationGate
        createSessionId={() => (idTick++ === 0 ? IMPORT_ID_1 : IMPORT_ID_2)}
      />
    )
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))

    expect(
      await screen.findByText('This game is already saved in your account')
    ).toBeTruthy()
    expect(storedDraft()).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'Save a second copy' }))
    expect(await screen.findByText('Imported to your account')).toBeTruthy()
    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(2)
    expect(puts[1].url).toBe(`/api/v1/sessions/${IMPORT_ID_2}`)
    expect(puts[1].headers['Idempotency-Key']).not.toBe(puts[0].headers['Idempotency-Key'])
    expect(storedDraft()).toBeNull()
  })

  it('conflict: “Keep the account version” preserves the draft without more PUTs', async () => {
    const harness = installServer({ putReplies: ['version-conflict'] })
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)

    const user = userEvent.setup()
    render(<GuestDraftMigrationGate createSessionId={() => IMPORT_ID_1} />)
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))
    await screen.findByText('This game is already saved in your account')

    await user.click(screen.getByRole('button', { name: 'Keep the account version' }))
    expect(await screen.findByText('Kept the version in your account')).toBeTruthy()
    expect(putCalls(harness.calls)).toHaveLength(1)
    expect(storedDraft()).not.toBeNull()
  })

  it('20-active cap is surfaced with the draft preserved', async () => {
    installServer({ putReplies: ['limit'] })
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)

    const user = userEvent.setup()
    render(<GuestDraftMigrationGate createSessionId={() => IMPORT_ID_1} />)
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/20 active saved games/)
    expect(storedDraft()).not.toBeNull()
  })

  it('rate-limited import offers a replay-safe retry under the same attempt', async () => {
    const harness = installServer({ putReplies: ['rate-limited', 'ok'] })
    seedLocalStorageDraft(classicDraft())
    setCsrfToken(TEST_CSRF)

    const user = userEvent.setup()
    render(<GuestDraftMigrationGate createSessionId={() => IMPORT_ID_1} />)
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))

    // The polite live region mirrors the announcement, so query the alert
    // role specifically instead of raw text (single-match guarantee).
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/Too many requests/)
    expect(storedDraft()).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Imported to your account')).toBeTruthy()
    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(2)
    expect(puts[1].url).toBe(puts[0].url)
    expect(puts[1].headers['Idempotency-Key']).toBe(puts[0].headers['Idempotency-Key'])
    expect(storedDraft()).toBeNull()
  })

  it('deleting the draft elsewhere closes the offer on accept without a PUT', async () => {
    const harness = installServer()
    seedLocalStorageDraft(antiKnightDraft())
    setCsrfToken(TEST_CSRF)

    const user = userEvent.setup()
    render(<GuestDraftMigrationGate />)
    await screen.findByRole('dialog')
    window.localStorage.removeItem(GUEST_DRAFT_KEY)
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(putCalls(harness.calls)).toHaveLength(0)
  })
})

// --- App integration -------------------------------------------------------------

describe('App wiring: post-sign-in guest-draft migration (REQ-046)', () => {
  it('real App shows the offer after the signed-in bootstrap and refreshes the list on import', async () => {
    const harness = installServer()
    seedLocalStorageDraft(antiKnightDraft())

    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: 'Import your guest game?' }, { timeout: 4000 })
    expect(within(dialog).getByText(/9×9 · Hard · Anti-Knight/)).toBeTruthy()
    expect(putCalls(harness.calls)).toHaveLength(0)

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Import to my account' }))

    expect(await screen.findByText('Imported to your account', undefined, { timeout: 4000 })).toBeTruthy()
    const puts = putCalls(harness.calls)
    expect(puts).toHaveLength(1)
    expect(puts[0].url).toMatch(/^\/api\/v1\/sessions\/[0-9a-f-]{36}$/)
    expect(sessionOf(puts[0]).variant).toBe('anti_knight')
    expect(sessionOf(puts[0]).variantVersion).toBe(1)
    expect(storedDraft()).toBeNull()

    // The saved-games list reloads once more after the import.
    await waitFor(
      () =>
        expect(
          harness.calls.filter(
            (call) => call.method === 'GET' && call.url.startsWith('/api/v1/sessions?')
          ).length
        ).toBeGreaterThanOrEqual(2),
      { timeout: 4000 }
    )

    // Still exactly ONE auth bootstrap for the whole app (T-009 contract).
    expect(
      harness.calls.filter((call) => call.url === '/api/auth/session').length
    ).toBe(1)
  })

  it('guest (signed-out) App journey adds zero migration traffic', async () => {
    const harness = installServer({ signedInBootstrap: false })
    seedLocalStorageDraft(antiKnightDraft())

    render(<App />)
    // The setup screen is fully usable; the offer never appears while signed out.
    expect(await screen.findByRole('button', { name: 'Start Game' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Import your guest game?' })).toBeNull()
    expect(storedDraft()).not.toBeNull()
    expect(v1Calls(harness.calls)).toHaveLength(0)
  })
})
