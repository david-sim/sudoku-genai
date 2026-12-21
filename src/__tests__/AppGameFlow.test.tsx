import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { StrictMode } from 'react'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { isGridValid } from '../sudokuSolver'
import { Cell, GridSize } from '../types'
import { WorkerLike } from '../hooks/puzzleGenerationController'

// jsdom has no Web Worker: App accepts an injectable worker factory so the
// full worker-backed flow can be exercised with a deterministic fake.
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

  addEventListener(
    _type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void {
    this.listeners.add(listener)
  }

  removeEventListener(
    _type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void {
    this.listeners.delete(listener)
  }

  emit(message: unknown): void {
    const event = { data: message } as MessageEvent<unknown>
    for (const listener of Array.from(this.listeners)) {
      listener(event)
    }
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

// First row fixed with the values 1..size, every other cell editable and
// empty. Valid per the worker protocol's cell-matrix validator; rule
// validity is irrelevant until Check Solution runs.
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

function resultMessage(
  requestId: string,
  size: GridSize,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    type: 'result',
    requestId,
    puzzle: syntheticPuzzle(size),
    size,
    variant: 'classic',
    variantVersion: 1,
    ...overrides,
  }
}

function renderApp(harness: Harness) {
  return render(
    <App workerFactory={harness.workerFactory} createRequestId={harness.createRequestId} />
  )
}

async function startGame(
  user: ReturnType<typeof userEvent.setup>,
  sizeLabel: string,
  options: { antiKnight?: boolean } = {}
) {
  await user.click(screen.getByRole('button', { name: sizeLabel }))
  if (options.antiKnight) {
    await user.click(screen.getByRole('button', { name: 'Anti-Knight' }))
  }
  await user.click(screen.getByRole('button', { name: 'Start Game' }))
}

function fillCell(row: number, col: number, value: number) {
  clickCell(row, col)
  clickPad(value)
}

function clickCell(row: number, col: number) {
  const cell = screen.getByRole('gridcell', {
    name: `Row ${row + 1}, column ${col + 1}, editable, empty`,
  })
  fireEvent.click(cell)
}

function clickPad(value: number) {
  fireEvent.click(screen.getByRole('button', { name: String(value) }))
}

let alertSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  // T-011: the guest draft + unsynced cache live in localStorage; start each
  // game-flow test from a clean slate so no saved-game state leaks across.
  window.localStorage.clear()
  // Guarantee an alert spy exists regardless of the jsdom build; any call
  // from the UI fails the tests below (REQ-086: no window.alert).
  alertSpy = vi.fn()
  Object.defineProperty(window, 'alert', {
    value: alertSpy,
    writable: true,
    configurable: true,
  })
  // T-009: App now hosts AccountPanel, which bootstraps the BFF session on
  // load. Serve a deterministic signed-out bootstrap so the account area
  // renders its neutral guest view — no live-region (role=alert/status) or
  // network side effects that could collide with the generation assertions
  // below. This mocks only the auth endpoint; the game flow is untouched.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({ authenticated: false, user: null, csrfToken: null }),
    }))
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App worker-backed generation flow (T-026)', () => {
  it('starts a 12x12 classic game through the worker and renders 144 cells', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '12×12')

    // Generating feedback appears immediately and Start is locked.
    expect(screen.getByRole('status')).toHaveTextContent(/Generating your puzzle/)
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeDisabled()
    expect(harness.workers).toHaveLength(1)
    expect(harness.workers[0].posted[0]).toEqual({
      type: 'generate',
      requestId: 't-1',
      size: 12,
      difficulty: 'easy',
      variant: 'classic',
      variantVersion: 1,
    })

    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 12, { difficulty: 'easy' }))
    })

    expect(screen.getAllByRole('gridcell')).toHaveLength(144)
    expect(screen.getByText(/Grid: 12×12/)).toBeInTheDocument()
    expect(screen.getByText(/Difficulty: Easy/)).toBeInTheDocument()
    expect(screen.getByText(/Variant: Classic/)).toBeInTheDocument()
    // Grid instructions identify the variant (linked via aria-describedby).
    expect(screen.getByText(/Classic: fill every row, column and box/)).toBeInTheDocument()
    expect(
      screen.getByRole('grid')
    ).toHaveAttribute('aria-describedby', 'game-instructions')
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('starts a 9x9 Anti-Knight game with the variant in the request and UI', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '9×9', { antiKnight: true })

    expect(harness.workers[0].posted[0]).toEqual({
      type: 'generate',
      requestId: 't-1',
      size: 9,
      difficulty: 'easy',
      variant: 'anti_knight',
      variantVersion: 1,
    })

    act(() => {
      harness.workers[0].emit(
        resultMessage('t-1', 9, { variant: 'anti_knight', difficulty: 'easy' })
      )
    })

    expect(screen.getByText(/Variant: Anti-Knight/)).toBeInTheDocument()
    expect(
      screen.getByText(/Anti-Knight: no two cells a knight's move apart/)
    ).toBeInTheDocument()
    expect(screen.getAllByRole('gridcell')).toHaveLength(81)
  })

  it('shows a recoverable error and retries with a fresh worker', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '4×4')
    // 4x4 omits difficulty and always uses Classic (REQ-068 regression).
    expect(harness.workers[0].posted[0]).toEqual({
      type: 'generate',
      requestId: 't-1',
      size: 4,
      variant: 'classic',
      variantVersion: 1,
    })

    act(() => {
      harness.workers[0].emit({
        type: 'error',
        requestId: 't-1',
        code: 'GENERATION_FAILED',
        message: 'Puzzle generation failed. Please try again.',
      })
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Puzzle generation failed. Please try again.'
    )
    expect(harness.workers[0].terminated).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(harness.workers).toHaveLength(2)
    expect(screen.getByRole('status')).toHaveTextContent(/Generating your puzzle/)

    act(() => {
      harness.workers[1].emit(resultMessage('t-2', 4))
    })
    expect(screen.getAllByRole('gridcell')).toHaveLength(16)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cancels generation and keeps the setup screen usable', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '9×9')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(harness.workers[0].terminated).toBe(true)
    expect(screen.getByRole('status')).toHaveTextContent(/Generation cancelled/)
    expect(screen.getByRole('button', { name: 'Start Game' })).not.toBeDisabled()
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
  })

  it('starts and completes a game inside React.StrictMode (T-026 dev regression)', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    render(
      <StrictMode>
        <App
          workerFactory={harness.workerFactory}
          createRequestId={harness.createRequestId}
        />
      </StrictMode>
    )

    await startGame(user, '4×4')

    expect(screen.getByRole('status')).toHaveTextContent(/Generating your puzzle/)
    expect(harness.workers).toHaveLength(1)
    expect(harness.workers[0].posted[0]).toMatchObject({
      type: 'generate',
      requestId: 't-1',
      size: 4,
    })

    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 4))
    })
    expect(screen.getAllByRole('gridcell')).toHaveLength(16)
  })

  it('back-to-setup leaves no stale state and a restart works', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '4×4')
    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 4))
    })
    expect(screen.getByRole('grid')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '← Back' }))
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeInTheDocument()

    // A queued success for the old request must not resurrect the game.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()

    // The setup screen remounts with default selections; pick 4x4 again.
    await user.click(screen.getByRole('button', { name: '4×4' }))
    await user.click(screen.getByRole('button', { name: 'Start Game' }))
    expect(harness.workers).toHaveLength(2)
    act(() => {
      harness.workers[1].emit(resultMessage('t-2', 4))
    })
    expect(screen.getAllByRole('gridcell')).toHaveLength(16)
  })
})

describe('App check-solution, completion and controls (T-026)', () => {
  it('reports an Anti-Knight conflict inline without window.alert', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '9×9', { antiKnight: true })
    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 9, { variant: 'anti_knight' }))
    })

    // Enter 5 at row 2/column 3: classic-valid (no row/column/box
    // duplicate) but a knight conflict with the fixed 5 at row 1/column 5.
    const numbers = syntheticPuzzle(9).map((row) => row.map((cell) => cell.value))
    numbers[1][2] = 5
    expect(isGridValid(numbers, 9, { variant: 'classic' })).toBe(true)
    expect(isGridValid(numbers, 9, { variant: 'anti_knight' })).toBe(false)

    fillCell(1, 2, 5)
    await user.click(screen.getByRole('button', { name: 'Check Solution' }))

    expect(alertSpy).not.toHaveBeenCalled()
    // Classic-only validation would have produced the "Looking good" info
    // message; the variant-aware check must report the knight conflict.
    expect(screen.queryByText(/Looking good/)).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      /conflicts in your current entries[\s\S]*knight moves/
    )
  })

  it('accepts a completed 4x4 through inline status messages', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '4×4')
    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 4))
    })

    // The synthetic puzzle's first row is fixed; fill the rest with a valid
    // solution: 3 4 1 2 / 2 1 4 3 / 4 3 2 1.
    const solution: Array<[number, number, number]> = [
      [1, 0, 3], [1, 1, 4], [1, 2, 1], [1, 3, 2],
      [2, 0, 2], [2, 1, 1], [2, 2, 4], [2, 3, 3],
      [3, 0, 4], [3, 1, 3], [3, 2, 2], [3, 3, 1],
    ]
    for (const [row, col, value] of solution) {
      fillCell(row, col, value)
    }

    // Auto-detected completion appears in a role="status" live region.
    expect(screen.getByText(/Puzzle solved in/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Check Solution' }))
    expect(alertSpy).not.toHaveBeenCalled()
    expect(screen.getByText(/Your solution is correct/)).toBeInTheDocument()
  })

  it('shows the progress message for a valid incomplete classic grid', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '4×4')
    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 4))
    })

    fillCell(1, 0, 3)
    await user.click(screen.getByRole('button', { name: 'Check Solution' }))

    expect(alertSpy).not.toHaveBeenCalled()
    // T-011: the in-game sync badge also uses role="status", so query the
    // check-solution feedback by text (it is still a live region).
    expect(screen.getByText(/Looking good so far/)).toBeInTheDocument()
  })

  it('keeps reset, undo and disabled-undo behaviour working', async () => {
    const user = userEvent.setup()
    const harness = createHarness()
    renderApp(harness)

    await startGame(user, '4×4')
    act(() => {
      harness.workers[0].emit(resultMessage('t-1', 4))
    })

    const undoButton = screen.getByRole('button', { name: 'Undo' })
    expect(undoButton).toBeDisabled()

    fillCell(1, 0, 3)
    expect(
      screen.getByRole('gridcell', {
        name: 'Row 2, column 1, editable, value 3',
      })
    ).toBeInTheDocument()
    expect(undoButton).not.toBeDisabled()

    await user.click(undoButton)
    expect(
      screen.getByRole('gridcell', { name: 'Row 2, column 1, editable, empty' })
    ).toBeInTheDocument()
    expect(undoButton).toBeDisabled()

    fillCell(1, 1, 4)
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(
      screen.getByRole('gridcell', { name: 'Row 2, column 2, editable, empty' })
    ).toBeInTheDocument()
    expect(undoButton).toBeDisabled()
  })

  it('never leaves a window.alert call in the UI sources (REQ-086)', () => {
    // Raw source via Vite's glob import (the project has no @types/node, so
    // node:fs cannot be used from a type-checked test file).
    // @ts-expect-error vite/client ambient types are not installed here
    const appSources: Record<string, string> = import.meta.glob('../*.tsx', {
      query: '?raw',
      import: 'default',
      eager: true,
    })
    // @ts-expect-error vite/client ambient types are not installed here
    const componentSources: Record<string, string> = import.meta.glob(
      '../components/*.tsx',
      { query: '?raw', import: 'default', eager: true }
    )
    const sources = { ...appSources, ...componentSources }
    expect(Object.keys(sources).length).toBeGreaterThan(3)

    for (const [file, source] of Object.entries(sources)) {
      expect(source, `${file} must not call alert()`).not.toMatch(/\balert\s*\(/)
    }
  })
})
