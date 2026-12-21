// Progress endpoint client tests (REQ-054/088). Defensive parsing only;
// all fetch is mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getProgress } from '../../api/progress'
import { ApiError } from '../../api/errors'
import { clearCsrfToken, setCsrfToken } from '../../api/csrf'
import { createFetchHarness, errorEnvelope, stubFetch, TEST_CSRF } from './fetchMock'
import type { RecordedCall, RouteFn } from './fetchMock'

function routeWith(routes: Record<string, () => import('./fetchMock').MockReply>): RouteFn {
  return (call: RecordedCall) => {
    const key = `${call.method} ${call.url}`
    return routes[key]?.() ?? { status: 404, body: errorEnvelope('NOT_FOUND') }
  }
}

beforeEach(() => {
  clearCsrfToken()
  setCsrfToken(TEST_CSRF)
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearCsrfToken()
})

describe('getProgress', () => {
  it('parses the full aggregate including the per-variant breakdown', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          'GET /api/v1/progress': () => ({
            status: 200,
            body: {
              gamesStarted: 12,
              gamesCompleted: 9,
              completionPercent: 75,
              bestBySizeDifficulty: { '9-hard': 120000 },
              averageBySizeDifficulty: { '9-easy': 240000 },
              currentStreak: 3,
              mistakes: 14,
              hintsUsed: 0,
              byVariant: { classic: { completed: 7 }, anti_knight: { completed: 2 } },
              updatedAt: '2026-03-04T00:00:00Z',
            },
          }),
        })
      ).fetchMock
    )

    const progress = await getProgress()
    expect(progress).toEqual({
      gamesStarted: 12,
      gamesCompleted: 9,
      completionPercent: 75,
      bestBySizeDifficulty: { '9-hard': 120000 },
      averageBySizeDifficulty: { '9-easy': 240000 },
      byVariant: { classic: { completed: 7 }, anti_knight: { completed: 2 } },
      currentStreak: 3,
      mistakes: 14,
      hintsUsed: 0,
      updatedAt: '2026-03-04T00:00:00Z',
    })
  })

  it('normalises malformed fields instead of rendering them raw', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          'GET /api/v1/progress': () => ({
            status: 200,
            body: {
              gamesStarted: 'twelve',
              gamesCompleted: -5,
              completionPercent: 4000,
              bestBySizeDifficulty: [1, 2, 3],
              averageBySizeDifficulty: null,
              currentStreak: Number.NaN,
              mistakes: 1.5,
              hintsUsed: undefined,
              updatedAt: 12345,
            },
          }),
        })
      ).fetchMock
    )

    const progress = await getProgress()
    expect(progress.gamesStarted).toBe(0)
    expect(progress.gamesCompleted).toBe(0)
    expect(progress.completionPercent).toBe(100) // clamped
    expect(progress.bestBySizeDifficulty).toEqual({})
    expect(progress.averageBySizeDifficulty).toEqual({})
    expect(progress.byVariant).toEqual({})
    expect(progress.currentStreak).toBe(0)
    expect(progress.mistakes).toBe(0)
    expect(progress.hintsUsed).toBe(0)
    expect(progress.updatedAt).toBeNull()
  })

  it('propagates 401 AUTH_REQUIRED', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          'GET /api/v1/progress': () => ({ status: 401, body: errorEnvelope('AUTH_REQUIRED') }),
        })
      ).fetchMock
    )
    await expect(getProgress()).rejects.toBeInstanceOf(ApiError)
  })
})
