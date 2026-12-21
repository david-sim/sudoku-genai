// T-011 follow-up: App ↔ persistence integration.
//
// Mounts the REAL App (fake worker, mocked fetch — no live calls) and proves
// the wiring hooks:
//  1. Guest (signed-out) play is fully functional and produces ZERO
//     `/api/v1/*` traffic; "Save & exit" persists the guest draft locally.
//  2. Signed-in play autosaves with a debounced PUT (Idempotency-Key +
//     X-CSRF-Token) after the first committed move — not before it settles.
//  3. The saved-games list renders server items once signed in.
//  4. A 409 VERSION_CONFLICT surfaces the conflict choices in-game, and
//     "Keep this device's version" re-tries last-write-wins (no raw server
//     message reaches the DOM).
//  5. A pre-populated guest draft is offered on the setup screen and Resume
//     restores the exact grid with no network.
//  6. "← Back" flushes progress but keeps the draft (crash recovery).
//
// Real timers + the App's `autosaveDebounceMs` test seam keep the debounce
// observable without fake-timer/userEvent deadlock. The 8s default and the
// engine semantics themselves are covered by sessionSync.test.ts. The
// baseline game flow (generation, timer, undo, variants) stays covered by
// AppGameFlow.test.tsx, which remains green with the wiring on.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../../App'
import type { Cell, GridSize, SessionState } from '../../types'
import { applyMove, createSessionState } from '../../state/session'
import { serializeGuestDraft, serializeSession } from '../../state/serializer'
import { GUEST_DRAFT_KEY } from '../../persistence/storage'
import { clearCsrfToken } from '../../api/csrf'
import { clearProtectedCaches } from '../../api/client'
import type { WorkerLike } from '../../hooks/puzzleGenerationController'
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
  TEST_UPDATED_AT,
  puzzleCells,
} from '../helpers/stateFixtures'

// --- fake worker (same protocol as AppGameFlow) ----------------------------

class FakeWorker implements WorkerLike {
  posted: unknown[] = []
  terminated = false
  private listeners = new Set<(event: MessageEvent<unknown>) => void>()

  postMessage(message: unknown): void {
    this.posted.push(message)
  }

  terminate(): void {
    this.terminated = true
  }

  addEventListener(_type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    this.listeners.delete(listener)
  }

  emit(message: unknown): void {
    const event = { data: message } as MessageEvent<unknown>
    for (const listener of Array.from(this.listeners)) listener(event)
  }
}

interface Harness {
  workers: FakeWorker[]
  workerFactory: () => WorkerLike
  createRequestId: () => string
}

function createHarness(): Harness {
  const workers: FakeWorker[] = []
  let id = 0
  return {
    workers,
    workerFactory: () => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
    createRequestId: () => {
      id += 1
      return `t-${id}`
    },
  }
}

// Classic-valid synthetic puzzle: row 0 fixed with 1..size.
function syntheticPuzzle(size: GridSize): Cell[][] {
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => ({
      value: row === 0 ? col + 1 : 0,
      isFixed: row === 0,
      row,
      col,
    }))
  )
}

function resultMessage(requestId: string, size: GridSize): Record<string, unknown> {
  return {
    type: 'result',
    requestId,
    puzzle: syntheticPuzzle(size),
    size,
    variant: 'classic',
    variantVersion: 1,
  }
}

// --- fetch routing ----------------------------------------------------------

const LIST_SESSION_ID = '3f2a9c1e-7b64-4d2f-9a10-5e8c2b6d1f4a'
const SESSION_RE = /^\/api\/v1\/sessions\/[0-9a-f-]+$/

interface ServerConfig {
  signedIn: boolean
  /** First PUT answers 409 VERSION_CONFLICT (currentVersion 7). */
  conflictFirstPut: boolean
}

function serverCopyState(): SessionState {
  return applyMove(
    createSessionState({
      sessionId: LIST_SESSION_ID,
      size: 4,
      variant: 'classic',
      variantVersion: 1,
      initialGrid: puzzleCells(4, [[0, 0, 1]]),
      elapsedMs: 4321,
      timerStatus: 'paused',
      createdAt: TEST_CREATED_AT,
      updatedAt: '2026-02-02T00:00:00.000Z',
      now: FIXED_NOW,
    }),
    0,
    1,
    2
  ).state
}

function installServer(cfg: ServerConfig): FetchHarness {
  let conflictArmed = cfg.conflictFirstPut
  let putVersion = 7
  const harness = createFetchHarness((call: RecordedCall) => {
    const { url, method } = call
    if (url === '/api/auth/session') {
      return { status: 200, body: cfg.signedIn ? authedSession() : signedOutSession() }
    }
    if (method === 'GET' && url.startsWith('/api/v1/sessions?')) {
      return {
        status: 200,
        body: {
          items: cfg.signedIn
            ? [
                {
                  sessionId: LIST_SESSION_ID,
                  size: 9,
                  difficulty: 'easy',
                  status: 'active',
                  elapsedMs: 65000,
                  updatedAt: '2026-02-01T00:00:00.000Z',
                  isComplete: false,
                },
              ]
            : [],
          nextCursor: null,
        },
      }
    }
    if (method === 'GET' && SESSION_RE.test(url)) {
      return {
        status: 200,
        body: {
          session: serializeSession(serverCopyState()),
          version: 7,
          updatedAt: '2026-02-02T00:00:00.000Z',
          schemaVersion: 2,
        },
      }
    }
    if (method === 'PUT' && SESSION_RE.test(url)) {
      if (conflictArmed) {
        conflictArmed = false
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
      putVersion += 1
      return {
        status: 200,
        body: {
          sessionId: url.split('/').pop(),
          version: putVersion,
          updatedAt: '2026-02-02T00:05:00.000Z',
        },
      }
    }
    if (method === 'POST' && url.endsWith('/complete')) {
      return { status: 200, body: { gameId: 'game-1', completedAt: '2026-02-02T00:06:00.000Z' } }
    }
    if (method === 'DELETE') return { status: 204, body: undefined }
    return { status: 500, body: errorEnvelope('INTERNAL_ERROR') }
  })
  stubFetch(harness.fetchMock)
  return harness
}

function v1Calls(calls: RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => call.url.startsWith('/api/v1/'))
}

function putCalls(calls: RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => call.method === 'PUT')
}

// --- user helpers -----------------------------------------------------------

function renderApp(workerHarness: Harness, autosaveDebounceMs?: number) {
  return render(
    <App
      workerFactory={workerHarness.workerFactory}
      createRequestId={workerHarness.createRequestId}
      {...(autosaveDebounceMs !== undefined ? { autosaveDebounceMs } : {})}
    />
  )
}

async function startFourByFour(user: ReturnType<typeof userEvent.setup>, harness: Harness) {
  await user.click(screen.getByRole('button', { name: '4×4' }))
  await user.click(screen.getByRole('button', { name: 'Start Game' }))
  act(() => {
    harness.workers[0].emit(resultMessage('t-1', 4))
  })
}

function enterCell(row: number, col: number, value: number): void {
  fireEvent.click(
    screen.getByRole('gridcell', {
      name: `Row ${row + 1}, column ${col + 1}, editable, empty`,
    })
  )
  fireEvent.click(screen.getByRole('button', { name: String(value) }))
}

// --- lifecycle --------------------------------------------------------------

let harness: FetchHarness

beforeEach(() => {
  window.localStorage.clear()
  clearCsrfToken()
  clearProtectedCaches()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App persistence wiring (T-011 follow-up)', () => {
  it('guest play works with zero /api/v1 traffic; Save & exit stores the draft locally', async () => {
    harness = installServer({ signedIn: false, conflictFirstPut: false })
    const workerHarness = createHarness()
    renderApp(workerHarness)
    const user = userEvent.setup()

    await startFourByFour(user, workerHarness)
    expect(screen.getAllByRole('gridcell')).toHaveLength(16)
    // Sync badge wired: the guest session is tracked as device-local.
    expect(screen.getByText('Saved on this device.')).toBeTruthy()

    enterCell(1, 0, 2)
    expect(screen.getByRole('gridcell', { name: 'Row 2, column 1, editable, value 2' }))
      .toBeTruthy()
    expect(v1Calls(harness.calls)).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Save & exit' }))

    expect(screen.getByRole('button', { name: 'Start Game' })).toBeTruthy()
    const draft = window.localStorage.getItem(GUEST_DRAFT_KEY)
    expect(draft).not.toBeNull()
    expect(draft).toContain('schemaVersion')
    // Still zero protected traffic for the whole guest journey.
    expect(v1Calls(harness.calls)).toHaveLength(0)
  })

  it('signed-in autosave PUTs after the debounce with Idempotency-Key + CSRF', async () => {
    harness = installServer({ signedIn: true, conflictFirstPut: false })
    const workerHarness = createHarness()
    renderApp(workerHarness, 250)
    const user = userEvent.setup()

    await startFourByFour(user, workerHarness)
    enterCell(1, 0, 2)

    // Nothing hits the network the instant the move commits.
    expect(putCalls(harness.calls)).toHaveLength(0)

    await waitFor(() => expect(putCalls(harness.calls)).toHaveLength(1), { timeout: 3000 })
    const put = putCalls(harness.calls)[0]
    expect(put.url).toMatch(SESSION_RE)
    expect(put.headers['Idempotency-Key']).toBeTruthy()
    expect(put.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect((put.body as { expectedVersion: number }).expectedVersion).toBe(0)
    expect(await screen.findByText('Saved to your account.')).toBeTruthy()
  })

  it('signed-in setup screen lists server sessions once auth resolved', async () => {
    harness = installServer({ signedIn: true, conflictFirstPut: false })
    const workerHarness = createHarness()
    renderApp(workerHarness)

    // The bounded auth-presence poll resolves shortly after the single
    // /api/auth/session bootstrap completes; the list then loads.
    expect(await screen.findByRole('heading', { name: 'Saved games' }, { timeout: 3000 }))
      .toBeTruthy()
    expect(screen.getAllByText('9×9 · Easy').length).toBeGreaterThan(0)
    const listCalls = harness.calls.filter(
      (call) => call.method === 'GET' && call.url.startsWith('/api/v1/sessions?')
    )
    expect(listCalls.length).toBeGreaterThanOrEqual(1)
    // Exactly one auth bootstrap for the whole app (T-009 contract intact).
    expect(
      harness.calls.filter((call) => call.url === '/api/auth/session').length
    ).toBe(1)
  })

  it('409 conflict offers deterministic resolution; overwrite re-tries against the server version', async () => {
    harness = installServer({ signedIn: true, conflictFirstPut: true })
    const workerHarness = createHarness()
    renderApp(workerHarness, 250)
    const user = userEvent.setup()

    await startFourByFour(user, workerHarness)
    enterCell(1, 0, 2)

    // Conflict UI reachable through the wired SaveExitButton; the raw server
    // message never reaches the DOM (REQ-080/083).
    expect(
      await screen.findByText(/This game changed on another device/, undefined, { timeout: 3000 })
    ).toBeTruthy()
    expect(screen.queryByText(/user@example.com|raw conflict detail/)).toBeNull()

    await user.click(screen.getByRole('button', { name: "Keep this device's version" }))

    await waitFor(() => expect(putCalls(harness.calls)).toHaveLength(2), { timeout: 3000 })
    const last = putCalls(harness.calls)[1]
    expect((last.body as { expectedVersion: number }).expectedVersion).toBe(7)
    expect(await screen.findByText('Saved to your account.')).toBeTruthy()
  })

  it('pre-populated guest draft is offered on setup and Resume restores it without network', async () => {
    harness = installServer({ signedIn: false, conflictFirstPut: false })
    const draftState = applyMove(
      createSessionState({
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
        updatedAt: TEST_UPDATED_AT,
        now: FIXED_NOW,
      }),
      1,
      0,
      3
    ).state
    window.localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify(serializeGuestDraft(draftState)))

    const workerHarness = createHarness()
    renderApp(workerHarness)
    const user = userEvent.setup()

    const resume = await screen.findByRole('button', { name: /^Resume/ })
    await user.click(resume)

    expect(screen.getAllByRole('gridcell')).toHaveLength(16)
    // The stored entry at row 2 / column 1 is restored verbatim (input value,
    // the gridcell renders through a read-only input).
    expect(
      screen.getByRole('gridcell', { name: 'Row 2, column 1, editable, value 3' })
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save & exit' })).toBeTruthy()
    expect(v1Calls(harness.calls)).toHaveLength(0)
  })

  it('back to setup flushes progress but keeps the draft for crash recovery', async () => {
    harness = installServer({ signedIn: false, conflictFirstPut: false })
    const workerHarness = createHarness()
    renderApp(workerHarness)
    const user = userEvent.setup()

    await startFourByFour(user, workerHarness)
    enterCell(1, 0, 2)
    await user.click(screen.getByRole('button', { name: '← Back' }))

    expect(screen.getByRole('button', { name: 'Start Game' })).toBeTruthy()
    expect(window.localStorage.getItem(GUEST_DRAFT_KEY)).toContain('schemaVersion')
    expect(v1Calls(harness.calls)).toHaveLength(0)
  })
})
