// <ProgressView> component + App wiring tests (T-015; REQ-054/086/090/091).
//
// All network traffic is mocked through the shared fetch harness — no live
// calls. Covers: response mapping (metrics + per-variant Classic/Anti-Knight
// breakdown, hints=0), raw pass-through of the server-owned UTC-day streak,
// loading/empty/error/offline/401 accessible states, refresh on
// `refreshToken` (completion) only, sign-out data clearing, and the guest
// zero-progress-network contract at both the component and App level.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { ProgressView } from '../../components/ProgressView'
import App from '../../App'
import { clearCsrfToken, setCsrfToken } from '../../api/csrf'
import { clearProtectedCaches } from '../../api/client'
import type { Cell, GridSize } from '../../types'
import type { WorkerLike } from '../../hooks/puzzleGenerationController'
import {
  TEST_CSRF,
  authedSession,
  createFetchHarness,
  errorEnvelope,
  signedOutSession,
  stubFetch,
} from '../api/fetchMock'
import type { FetchHarness, MockReply, RecordedCall } from '../api/fetchMock'

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

const FULL_PROGRESS = {
  gamesStarted: 12,
  gamesCompleted: 9,
  completionPercent: 75,
  bestBySizeDifficulty: { '9-hard': 120000, '9-easy': 61500, '4': 45000 },
  averageBySizeDifficulty: {
    '9-easy': 240000,
    '9-hard': 180000,
    '4': 52000,
    '13-easy': 'not-a-number',
  },
  byVariant: {
    classic: {
      gamesStarted: 10,
      gamesCompleted: 7,
      bestBySizeDifficulty: { '9-easy': 61500 },
      averageBySizeDifficulty: { '9-easy': 90000 },
    },
    anti_knight: {
      gamesStarted: 2,
      gamesCompleted: 2,
      bestBySizeDifficulty: { '9-hard': 120000 },
      averageBySizeDifficulty: { '9-hard': 150000 },
    },
    mystery: { gamesCompleted: 99 },
  },
  currentStreak: 3,
  mistakes: 14,
  hintsUsed: 0,
  updatedAt: '2026-03-04T00:00:00Z',
  // Unknown fields must never be echoed.
  email: 'leak@example.com',
}

const EMPTY_PROGRESS = {
  gamesStarted: 0,
  gamesCompleted: 0,
  completionPercent: 0,
  bestBySizeDifficulty: {},
  averageBySizeDifficulty: {},
  byVariant: {},
  currentStreak: 0,
  mistakes: 0,
  hintsUsed: 0,
  updatedAt: null,
}

function ok(body: Record<string, unknown>): MockReply {
  return { status: 200, body }
}

/** Successive replies for `GET /api/v1/progress`; the last one repeats. */
function queueReplies(replies: MockReply[]): () => MockReply {
  let index = 0
  return () => {
    const reply = replies[Math.min(index, replies.length - 1)]
    index += 1
    return reply
  }
}

interface ServerOptions {
  signedIn: boolean
  progress?: () => MockReply
}

function installServer(options: ServerOptions): FetchHarness {
  const progressRoute = options.progress ?? (() => ok(FULL_PROGRESS))
  const harness = createFetchHarness((call: RecordedCall) => {
    if (call.url === '/api/auth/session') {
      return {
        status: 200,
        body: options.signedIn ? authedSession() : signedOutSession(),
      }
    }
    if (call.method === 'GET' && call.url === '/api/v1/progress') {
      return progressRoute()
    }
    if (call.method === 'GET' && call.url.startsWith('/api/v1/sessions?')) {
      return { status: 200, body: { items: [], nextCursor: null } }
    }
    if (call.method === 'PUT') {
      return {
        status: 200,
        body: {
          sessionId: 'pv-session',
          version: 1,
          updatedAt: '2026-03-04T00:01:00Z',
        },
      }
    }
    if (call.method === 'POST' && call.url.endsWith('/complete')) {
      return {
        status: 200,
        body: { gameId: 'pv-game', completedAt: '2026-03-04T00:02:00Z' },
      }
    }
    if (call.method === 'DELETE') {
      return { status: 204, body: undefined }
    }
    return { status: 500, body: errorEnvelope('INTERNAL_ERROR') }
  })
  stubFetch(harness.fetchMock)
  return harness
}

function progressCalls(harness: FetchHarness): RecordedCall[] {
  return harness.calls.filter((call) => call.url === '/api/v1/progress')
}

/** `<dt>label</dt><dd>value</dd>` pair lookup inside the metrics list. */
function metricValue(label: string): string {
  const dt = screen.getByText(label)
  const dd = dt.parentElement?.querySelector('dd')
  return dd?.textContent ?? ''
}

function signInNow(): void {
  setCsrfToken(TEST_CSRF)
}

// ---------------------------------------------------------------------------
// lifecycle
// ---------------------------------------------------------------------------

beforeEach(() => {
  window.localStorage.clear()
  clearCsrfToken()
  clearProtectedCaches()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearCsrfToken()
  clearProtectedCaches()
})

// ---------------------------------------------------------------------------
// component behaviour
// ---------------------------------------------------------------------------

describe('ProgressView (signed-in only)', () => {
  it('renders nothing and fetches zero times while signed out', async () => {
    const harness = installServer({ signedIn: false })
    const { container, rerender } = render(<ProgressView refreshToken={0} />)
    expect(container).toBeEmptyDOMElement()

    rerender(<ProgressView refreshToken={2} />)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(container).toBeEmptyDOMElement()
    expect(harness.calls).toHaveLength(0)
  })

  it('loads once the bootstrap flips to signed-in', async () => {
    const harness = installServer({ signedIn: false })
    render(<ProgressView />)
    expect(harness.calls).toHaveLength(0)

    // The authBridge poll (≈300 ms) notices the in-memory CSRF token set by
    // the single T-009 bootstrap; the view then fetches exactly once.
    signInNow()
    await waitFor(() => expect(progressCalls(harness)).toHaveLength(1), {
      timeout: 3000,
    })
    expect(await screen.findByText('12')).toBeTruthy()
  })

  it('shows an accessible loading state, then maps every approved metric', async () => {
    signInNow()
    const harness = installServer({ signedIn: true })
    const { container } = render(<ProgressView />)

    // Loading: announced via a live status region while the request is in
    // flight (the mocked fetch resolves asynchronously).
    expect(screen.getByRole('region', { name: 'Your progress' })).toBeTruthy()
    expect(screen.getByRole('status')).toHaveTextContent('Loading your progress')

    await screen.findByText('Games started')

    // --- aggregate metrics (REQ-054) --------------------------------------
    expect(metricValue('Games started')).toBe('12')
    expect(metricValue('Games completed')).toBe('9')
    expect(metricValue('Completion')).toBe('75%')
    expect(metricValue('Current streak')).toBe('3 days')
    expect(metricValue('Mistakes')).toBe('14')
    expect(metricValue('Hints used')).toBe('0') // hints feature unapproved

    // --- combined best/average time table ---------------------------------
    const overall = screen.getByRole('table', {
      name: 'Best and average times across all variants',
    })
    expect(within(overall).getAllByText('9×9')).toHaveLength(2)
    expect(within(overall).getByText('4×4')).toBeTruthy()
    expect(within(overall).getByText('2:00')).toBeTruthy() // 9-hard best
    expect(within(overall).getByText('3:00')).toBeTruthy() // 9-hard average
    expect(within(overall).getByText('1:01')).toBeTruthy() // 9-easy best
    expect(within(overall).getByText('4:00')).toBeTruthy() // 9-easy average
    expect(within(overall).getByText('0:45')).toBeTruthy() // 4 best
    expect(within(overall).getByText('0:52')).toBeTruthy() // 4 average
    // Spoken alternative for the abbreviated digits (no ambiguity).
    expect(within(overall).getByText('2 minutes')).toBeTruthy()
    // Disallowed grid size from a malformed key is skipped, never invented.
    expect(within(overall).queryByText('13×13')).toBeNull()

    // --- per-variant breakdown (REQ-054/091) -------------------------------
    const classic = screen.getByRole('table', {
      name: 'Classic: best and average times',
    })
    expect(within(classic).getByText('1:01')).toBeTruthy()
    expect(within(classic).getByText('1:30')).toBeTruthy()
    const antiKnight = screen.getByRole('table', {
      name: 'Anti-Knight: best and average times',
    })
    expect(within(antiKnight).getByText('2:00')).toBeTruthy()
    expect(within(antiKnight).getByText('2:30')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 4, name: 'Classic' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 4, name: 'Anti-Knight' })).toBeTruthy()
    expect(screen.getByText('10 games started')).toBeTruthy()
    expect(screen.getByText('7 games completed')).toBeTruthy()
    expect(screen.getByText('2 games started')).toBeTruthy()
    expect(screen.getByText('2 games completed')).toBeTruthy()

    // --- timestamps + no PII echo ------------------------------------------
    const time = container.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe('2026-03-04T00:00:00Z')
    expect(screen.getByText(/Last updated/)).toBeTruthy()
    expect(container.textContent).not.toMatch(/leak@example\.com|mystery|99/)

    // Exactly one progress read; no second auth bootstrap.
    expect(progressCalls(harness)).toHaveLength(1)
    expect(
      harness.calls.filter((call) => call.url === '/api/auth/session')
    ).toHaveLength(0)
  })

  it('reads the current backend variant shape (completed alias) and unknown keys are ignored', async () => {
    signInNow()
    installServer({
      signedIn: true,
      progress: () =>
        ok({
          ...EMPTY_PROGRESS,
          gamesStarted: 5,
          gamesCompleted: 9,
          byVariant: { classic: { completed: 7 }, anti_knight: { completed: 2 } },
        }),
    })
    render(<ProgressView />)
    await screen.findByText('Games completed')
    expect(screen.getByText('7 games completed')).toBeTruthy()
    expect(screen.getByText('2 games completed')).toBeTruthy()
    expect(metricValue('Games started')).toBe('5')
    // No fabricated per-variant "started" lines when the field is absent.
    const variantItems = screen.getAllByRole('listitem')
    expect(variantItems.every((item) => !/started/i.test(item.textContent ?? '')))
      .toBe(true)
  })

  it('renders the streak exactly as the server returns it (UTC-day boundary owned by the API)', async () => {
    signInNow()
    let streak = 1
    installServer({
      signedIn: true,
      progress: () => ok({ ...FULL_PROGRESS, currentStreak: streak }),
    })
    const { rerender } = render(<ProgressView refreshToken={0} />)
    await screen.findByText('Games started')
    expect(metricValue('Current streak')).toBe('1 day')

    // After the latest UTC-day completion ages out, the server returns 0;
    // the view must show that value verbatim (no client-side math).
    streak = 0
    rerender(<ProgressView refreshToken={1} />)
    await waitFor(() => expect(metricValue('Current streak')).toBe('0 days'))
  })

  it('shows an empty state (no fabricated tables) when the account has no games', async () => {
    signInNow()
    installServer({ signedIn: true, progress: () => ok(EMPTY_PROGRESS) })
    render(<ProgressView />)
    expect(await screen.findByText(/No games recorded yet/)).toBeTruthy()
    expect(screen.queryByText('Games started')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows a retryable error with fixed copy on 500 (raw server text never leaks)', async () => {
    signInNow()
    let first = true
    const harness = installServer({
      signedIn: true,
      progress: () => {
        if (first) {
          first = false
          return { status: 500, body: errorEnvelope('INTERNAL_ERROR') }
        }
        return ok(FULL_PROGRESS)
      },
    })
    render(<ProgressView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Something went wrong. Please try again.')
    expect(alert.textContent).not.toMatch(/raw server detail|user@|secret/)

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Games started')
    expect(progressCalls(harness)).toHaveLength(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the offline state when the transport fails', async () => {
    signInNow()
    installServer({ signedIn: true, progress: () => ({ networkError: true }) })
    render(<ProgressView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      'Network unavailable. Check your connection and try again.'
    )
    expect(alert).toHaveTextContent('Try again')
  })

  it('shows the re-auth state on 401 without losing the local game copy', async () => {
    signInNow()
    installServer({
      signedIn: true,
      progress: () => ({ status: 401, body: errorEnvelope('REAUTH_REQUIRED') }),
    })
    render(<ProgressView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Your session has expired. Please sign in again.')
    expect(alert).toHaveTextContent(/kept on this device/)
    expect(alert.textContent).not.toMatch(/raw server detail|user@|secret/)
  })

  it('refetches exactly once per refreshToken change', async () => {
    signInNow()
    const harness = installServer({ signedIn: true })
    const { rerender } = render(<ProgressView refreshToken={0} />)
    await screen.findByText('Games started')
    expect(progressCalls(harness)).toHaveLength(1)

    rerender(<ProgressView refreshToken={1} />)
    await waitFor(() => expect(progressCalls(harness)).toHaveLength(2))

    // Same value → no duplicate fetch; plain re-renders never refetch.
    rerender(<ProgressView refreshToken={1} />)
    rerender(<ProgressView refreshToken={1} />)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(progressCalls(harness)).toHaveLength(2)
  })

  it('drops the rendered account data when protected caches are cleared (sign-out)', async () => {
    signInNow()
    const harness = installServer({ signedIn: true })
    const { container, rerender } = render(<ProgressView refreshToken={0} />)
    await screen.findByText('Games started')
    expect(container.textContent).toContain('Your progress')

    act(() => {
      clearProtectedCaches()
    })
    await waitFor(() => expect(container).toBeEmptyDOMElement())

    // Signed out again: refresh events must not re-fetch or re-render.
    rerender(<ProgressView refreshToken={1} />)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(container).toBeEmptyDOMElement()
    expect(progressCalls(harness)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// App wiring
// ---------------------------------------------------------------------------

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
  addEventListener(_type: 'message', listener: (e: MessageEvent<unknown>) => void): void {
    this.listeners.add(listener)
  }
  removeEventListener(_type: 'message', listener: (e: MessageEvent<unknown>) => void): void {
    this.listeners.delete(listener)
  }
  emit(message: unknown): void {
    const event = { data: message } as MessageEvent<unknown>
    for (const listener of Array.from(this.listeners)) listener(event)
  }
}

function createAppHarness(): {
  workers: FakeWorker[]
  workerFactory: () => WorkerLike
  createRequestId: () => string
} {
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
      return `pv-${id}`
    },
  }
}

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

// One classic-valid 4×4 solution for the synthetic puzzle (row 0 is fixed):
//   1 2 3 4 | 3 4 1 2 | 2 1 4 3 | 4 3 2 1
const SOLUTION_CELLS: Array<[number, number, number]> = [
  [1, 0, 3], [1, 1, 4], [1, 2, 1], [1, 3, 2],
  [2, 0, 2], [2, 1, 1], [2, 2, 4], [2, 3, 3],
  [3, 0, 4], [3, 1, 3], [3, 2, 2], [3, 3, 1],
]

function enterCell(row: number, col: number, value: number): void {
  fireEvent.click(
    screen.getByRole('gridcell', {
      name: `Row ${row + 1}, column ${col + 1}, editable, empty`,
    })
  )
  fireEvent.click(screen.getByRole('button', { name: String(value) }))
}

function enterSolution(count: number): void {
  for (const [row, col, value] of SOLUTION_CELLS.slice(0, count)) {
    enterCell(row, col, value)
  }
}

async function startFourByFour(
  user: ReturnType<typeof userEvent.setup>,
  appHarness: ReturnType<typeof createAppHarness>
): Promise<void> {
  await user.click(screen.getByRole('button', { name: '4×4' }))
  await user.click(screen.getByRole('button', { name: 'Start Game' }))
  act(() => {
    appHarness.workers[0].emit(resultMessage('pv-1', 4))
  })
  await waitFor(() => expect(screen.getAllByRole('gridcell')).toHaveLength(16))
}

describe('ProgressView in App', () => {
  it('guest play is unaffected: zero /api/v1/progress traffic (even after completing)', async () => {
    const harness = installServer({ signedIn: false })
    const appHarness = createAppHarness()
    render(
      <App
        workerFactory={appHarness.workerFactory}
        createRequestId={appHarness.createRequestId}
      />
    )
    await screen.findByRole('button', { name: 'Sign in with Google' })
    expect(screen.queryByRole('region', { name: 'Your progress' })).toBeNull()

    const user = userEvent.setup()
    await startFourByFour(user, appHarness)
    enterSolution(SOLUTION_CELLS.length)

    // The game completes for the guest, but no protected API is touched.
    expect(
      screen.getByRole('gridcell', { name: 'Row 4, column 4, editable, value 1' })
    ).toBeTruthy()
    expect(progressCalls(harness)).toHaveLength(0)
    expect(
      harness.calls.filter((call) => call.url.startsWith('/api/v1/'))
    ).toHaveLength(0)
  })

  it('signed-in: one bootstrap, one initial read; refresh only on completion — not on setup↔game, moves or timer ticks', async () => {
    const harness = installServer({
      signedIn: true,
      progress: queueReplies([ok(FULL_PROGRESS), ok({ ...FULL_PROGRESS, gamesStarted: 13 })]),
    })
    const appHarness = createAppHarness()
    render(
      <App
        workerFactory={appHarness.workerFactory}
        createRequestId={appHarness.createRequestId}
      />
    )

    await screen.findByText('Games started')
    expect(metricValue('Games started')).toBe('12')
    expect(progressCalls(harness)).toHaveLength(1)
    // The view rides the existing bootstrap — no duplicate /api/auth/session.
    expect(
      harness.calls.filter((call) => call.url === '/api/auth/session')
    ).toHaveLength(1)

    const user = userEvent.setup()
    await startFourByFour(user, appHarness)
    // Persistent instance: navigating into the game never refetches.
    expect(progressCalls(harness)).toHaveLength(1)

    enterSolution(SOLUTION_CELLS.length - 1) // 11 of 12 cells: incomplete
    // At least one full-second timer tick while the game state updates.
    await new Promise((resolve) => setTimeout(resolve, 1150))
    expect(progressCalls(harness)).toHaveLength(1)

    enterCell(3, 3, 1) // the completing move → exactly one refresh
    await waitFor(() => expect(progressCalls(harness)).toHaveLength(2), {
      timeout: 3000,
    })
    // Refreshed numbers come straight from the (new) API response.
    await waitFor(() => expect(metricValue('Games started')).toBe('13'))
  })

  it('in-game 401 shows the re-auth prompt while the grid and moves stay intact', async () => {
    const harness = installServer({
      signedIn: true,
      progress: () => ({ status: 401, body: errorEnvelope('REAUTH_REQUIRED') }),
    })
    const appHarness = createAppHarness()
    render(
      <App
        workerFactory={appHarness.workerFactory}
        createRequestId={appHarness.createRequestId}
      />
    )

    const prompt = await screen.findByText(
      'Your session has expired. Please sign in again.'
    )
    expect(prompt).toBeTruthy()

    const user = userEvent.setup()
    await startFourByFour(user, appHarness)
    enterCell(1, 0, 3)

    // The game survives: 16 cells, the entered value, and the prompt (the
    // progress section persists across the branch switch).
    expect(screen.getAllByRole('gridcell')).toHaveLength(16)
    expect(
      screen.getByRole('gridcell', { name: 'Row 2, column 1, editable, value 3' })
    ).toBeTruthy()
    expect(screen.getByText('Your session has expired. Please sign in again.')).toBeTruthy()
    const progressRegion = screen.getByRole('region', { name: 'Your progress' })
    expect(within(progressRegion).getByText(/kept on this device/)).toBeTruthy()
    // Raw envelope text never reaches the DOM.
    expect(document.body.textContent).not.toMatch(/raw server detail user@|secret/)
    expect(progressCalls(harness).length).toBeGreaterThanOrEqual(1)
  })
})
