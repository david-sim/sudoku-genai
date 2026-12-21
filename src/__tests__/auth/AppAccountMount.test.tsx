// T-009 follow-up: App ↔ AccountPanel integration.
//
// Proves the mount contract:
// - GET /api/auth/session fires once on app load (bootstrap on mount).
// - The account area is visible in BOTH the setup branch and the in-game
//   branch as a SINGLE instance (no second bootstrap across the branch
//   switch — React keeps the same-position AccountPanel element mounted).
// - The existing game flow (size pick → generate → 16 cells) still works
//   with the panel mounted.
// Fetch is fully mocked; no live calls.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../../App'
import { clearCsrfToken } from '../../api/csrf'
import { clearProtectedCaches } from '../../api/client'
import { Cell, GridSize } from '../../types'
import type { WorkerLike } from '../../hooks/puzzleGenerationController'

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

let workers: FakeWorker[]
let sessionCalls: string[]
let requestIdSeq = 0

function workerFactory(): WorkerLike {
  const worker = new FakeWorker()
  workers.push(worker)
  return worker
}

function createRequestId(): string {
  requestIdSeq += 1
  return `req-${requestIdSeq}`
}

beforeEach(() => {
  workers = []
  sessionCalls = []
  requestIdSeq = 0
  const harnessFetch = vi.fn(async (input: RequestInfo | URL) => {
    sessionCalls.push(String(input))
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({ authenticated: false, user: null, csrfToken: null }),
    } as unknown as Response
  })
  vi.stubGlobal('fetch', harnessFetch)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearCsrfToken()
  clearProtectedCaches()
})

function renderAppWithPanel() {
  return render(<App workerFactory={workerFactory} createRequestId={createRequestId} />)
}

describe('AccountPanel integration in App (T-009 follow-up)', () => {
  it('bootstraps the BFF session exactly once on app load and shows the account area', async () => {
    renderAppWithPanel()

    expect(screen.getByRole('region', { name: 'Account' })).toBeInTheDocument()
    // Signed-out guest view is reachable shortly after the bootstrap lands.
    expect(
      await screen.findByRole('button', { name: 'Sign in with Google' })
    ).toBeInTheDocument()
    expect(sessionCalls).toEqual(['/api/auth/session'])
  })

  it('keeps a single panel instance (one bootstrap) across setup → game → back, without disturbing generation', async () => {
    const user = userEvent.setup()
    renderAppWithPanel()
    await screen.findByRole('button', { name: 'Sign in with Google' })

    // Start a real 4x4 game through the (fake) worker pipeline.
    await user.click(screen.getByRole('button', { name: '4×4' }))
    await user.click(screen.getByRole('button', { name: 'Start Game' }))
    expect(screen.getByRole('status')).toHaveTextContent(/Generating your puzzle/)

    act(() => {
      workers[0].emit({
        type: 'result',
        requestId: 'req-1',
        puzzle: syntheticPuzzle(4),
        size: 4,
        variant: 'classic',
        variantVersion: 1,
      })
    })
    expect(screen.getAllByRole('gridcell')).toHaveLength(16)

    // Panel is still visible in the game branch and never remounted:
    // still exactly one bootstrap call for the whole session.
    expect(screen.getByRole('region', { name: 'Account' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument()
    expect(sessionCalls).toEqual(['/api/auth/session'])

    // And the back-to-setup branch works as before with the panel mounted.
    await user.click(screen.getByRole('button', { name: '← Back' }))
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeInTheDocument()
    expect(sessionCalls).toEqual(['/api/auth/session'])
  })
})
