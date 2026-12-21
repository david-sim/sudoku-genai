// BFF session-data API client tests (REQ-050/051/053/055/056). All fetch is
// mocked via the shared harness; no live calls.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeSession,
  deleteSession,
  getSession,
  listSessions,
  newIdempotencyKey,
  putSession,
  SessionConflictError,
  toSessionPayload,
} from '../../api/sessions'
import { ApiError } from '../../api/errors'
import { clearCsrfToken, setCsrfToken } from '../../api/csrf'
import { serializeSession } from '../../state/serializer'
import { createSessionState, applyMove } from '../../state/session'
import { measurePayloadBytes } from '../../state/serializer'
import { MAX_SESSION_PAYLOAD_BYTES } from '../../state/limits'
import type { Cell, SavedSessionV2, SessionState } from '../../types'
import {
  authedSession,
  createFetchHarness,
  errorEnvelope,
  signedOutSession,
  stubFetch,
  TEST_CSRF,
} from './fetchMock'
import type { MockReply, RecordedCall, RouteFn } from './fetchMock'
import { TEST_CREATED_AT, TEST_SESSION_ID, TEST_UPDATED_AT } from '../helpers/stateFixtures'

function emptyCells(size: number): Cell[][] {
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => ({
      value: 0,
      isFixed: false,
      row,
      col,
    }))
  )
}

function baseState(): SessionState {
  const cells = emptyCells(4)
  cells[0][0] = { value: 1, isFixed: true, row: 0, col: 0 }
  cells[1][2] = { value: 4, isFixed: true, row: 1, col: 2 }
  const session = createSessionState({
    sessionId: TEST_SESSION_ID,
    size: 4,
    initialGrid: cells,
    createdAt: TEST_CREATED_AT,
    updatedAt: TEST_UPDATED_AT,
    now: () => new Date(TEST_UPDATED_AT),
  })
  const withMove = applyMove(session, 0, 1, 2)
  return { ...withMove.state, elapsedMs: 4200 }
}

function validRecord(overrides: Partial<SavedSessionV2> = {}): SavedSessionV2 {
  return { ...serializeSession(baseState()), ...overrides }
}

const okPut = (version = 1): MockReply => ({
  status: 200,
  body: { sessionId: TEST_SESSION_ID, version, updatedAt: '2026-03-01T10:00:00Z' },
})

function routeWith(routes: Record<string, MockReply | (() => MockReply)>): RouteFn {
  return (call: RecordedCall): MockReply => {
    const key = `${call.method} ${call.url}`
    const handler = routes[key]
    if (handler === undefined) return { status: 404, body: errorEnvelope('NOT_FOUND') }
    return typeof handler === 'function' ? handler() : handler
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

describe('listSessions', () => {
  it('maps summaries and skips malformed rows', async () => {
    const harness = createFetchHarness(
      routeWith({
        'GET /api/v1/sessions?status=active&limit=50': {
          status: 200,
          body: {
            items: [
              {
                sessionId: TEST_SESSION_ID,
                size: 9,
                difficulty: 'hard',
                status: 'active',
                elapsedMs: 12345,
                updatedAt: '2026-03-01T10:00:00Z',
                isComplete: false,
              },
              { sessionId: 'not-a-uuid', size: 9, status: 'active', elapsedMs: 1, updatedAt: '2026-03-01T10:00:00Z' },
              { sessionId: '123e4567-e89b-42d3-a456-426614174001', size: 7, status: 'active', elapsedMs: 1, updatedAt: '2026-03-01T10:00:00Z' },
            ],
            nextCursor: 'b2Zmc2V0OjUw',
          },
        },
      })
    )
    stubFetch(harness.fetchMock)

    const page = await listSessions()
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ size: 9, difficulty: 'hard', elapsedMs: 12345 })
    expect(page.nextCursor).toBe('b2Zmc2V0OjUw')
    expect(harness.calls[0]?.credentials).toBe('same-origin')
  })

  it('propagates 401 as an ApiError', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          'GET /api/v1/sessions?status=active&limit=50': () => ({
            status: 401,
            body: errorEnvelope('AUTH_REQUIRED'),
          }),
        })
      ).fetchMock
    )
    await expect(listSessions()).rejects.toMatchObject({ status: 401, code: 'AUTH_REQUIRED' })
  })
})

describe('getSession', () => {
  it('validates the server row through the serializer and preserves variant fields', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          [`GET /api/v1/sessions/${TEST_SESSION_ID}`]: {
            status: 200,
            body: {
              session: {
                sessionId: TEST_SESSION_ID,
                schemaVersion: 2,
                size: 9,
                difficulty: 'easy',
                variant: 'anti_knight',
                variantVersion: 1,
                puzzle: [[0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 5, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 0],
                          [0, 0, 0, 0, 0, 0, 0, 0, 9]],
                grid: [[0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 5, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 0],
                       [0, 0, 0, 0, 0, 0, 0, 0, 9]],
                elapsedMs: 654321,
                timerStatus: 'paused',
                moves: [],
                mistakes: 2,
                hintsUsed: 0,
              },
              version: 4,
              updatedAt: '2026-03-01T10:00:00Z',
              schemaVersion: 2,
            },
          },
        })
      ).fetchMock
    )

    const loaded = await getSession(TEST_SESSION_ID)
    expect(loaded.session.variant).toBe('anti_knight')
    expect(loaded.session.variantVersion).toBe(1)
    expect(loaded.session.elapsedMs).toBe(654321)
    expect(loaded.session.difficulty).toBe('easy')
    expect(loaded.version).toBe(4)
  })

  it('rejects unsupported schema versions with a typed error and never resumes them', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          [`GET /api/v1/sessions/${TEST_SESSION_ID}`]: {
            status: 200,
            body: {
              session: {
                sessionId: TEST_SESSION_ID,
                schemaVersion: 3,
                size: 4,
                variant: 'classic',
                variantVersion: 1,
                puzzle: [],
                grid: [],
                elapsedMs: 0,
                timerStatus: 'running',
                moves: [],
              },
              version: 1,
              updatedAt: '2026-03-01T10:00:00Z',
              schemaVersion: 3,
            },
          },
        })
      ).fetchMock
    )

    await expect(getSession(TEST_SESSION_ID)).rejects.toMatchObject({
      name: 'SessionValidationError',
      code: 'UNSUPPORTED_SCHEMA_VERSION',
    })
  })

  it('refuses non-UUID session ids before any request', async () => {
    const harness = createFetchHarness(routeWith({}))
    stubFetch(harness.fetchMock)
    await expect(getSession('garbage/../admin')).rejects.toBeInstanceOf(ApiError)
    expect(harness.calls).toHaveLength(0)
  })
})

describe('putSession', () => {
  const url = `/api/v1/sessions/${TEST_SESSION_ID}`

  it('sends the allowlisted payload with CSRF and Idempotency-Key headers', async () => {
    const harness = createFetchHarness(
      routeWith({ [`PUT ${url}`]: okPut(3) })
    )
    stubFetch(harness.fetchMock)

    const result = await putSession(TEST_SESSION_ID, validRecord(), {
      expectedVersion: 2,
      idempotencyKey: 'sk-attempt-1',
    })
    expect(result).toEqual({ sessionId: TEST_SESSION_ID, version: 3, updatedAt: '2026-03-01T10:00:00Z' })

    const call = harness.calls.find((c) => c.method === 'PUT')
    expect(call).toBeDefined()
    expect(call?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(call?.headers['Idempotency-Key']).toBe('sk-attempt-1')
    expect(call?.headers['Content-Type']).toBe('application/json')
    expect(call?.credentials).toBe('same-origin')

    const body = call?.body as { session: Record<string, unknown>; expectedVersion: number }
    expect(body.expectedVersion).toBe(2)
    // Exact BFF allowlist for a size-4 record (no difficulty at this size).
    expect(Object.keys(body.session).sort()).toEqual(
      [
        'elapsedMs',
        'grid',
        'hintsUsed',
        'mistakes',
        'moves',
        'puzzle',
        'schemaVersion',
        'sessionId',
        'size',
        'timerStatus',
        'variant',
        'variantVersion',
      ].sort()
    )
    // Fields that must NEVER leave the client:
    expect(body.session).not.toHaveProperty('createdAt')
    expect(body.session).not.toHaveProperty('updatedAt')
    expect(body.session).not.toHaveProperty('version')
    expect(body.session).not.toHaveProperty('clientVersion')
    expect(body.session).not.toHaveProperty('isComplete')
    expect(body.session).not.toHaveProperty('movesTruncated')
  })

  it('bootstraps the CSRF token through /api/auth/session when memory is empty', async () => {
    clearCsrfToken()
    const harness = createFetchHarness(
      routeWith({
        'GET /api/auth/session': () => ({ status: 200, body: authedSession() }),
        [`PUT ${url}`]: okPut(1),
      })
    )
    stubFetch(harness.fetchMock)

    await putSession(TEST_SESSION_ID, validRecord(), {
      expectedVersion: 0,
      idempotencyKey: 'sk-attempt-bootstrap',
    })
    expect(harness.calls[0]?.url).toBe('/api/auth/session')
    const put = harness.calls.find((c) => c.method === 'PUT')
    expect(put?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
  })

  it('fails locally with REAUTH_REQUIRED when there is no session at all', async () => {
    clearCsrfToken()
    const harness = createFetchHarness(
      routeWith({
        'GET /api/auth/session': () => ({ status: 200, body: signedOutSession() }),
      })
    )
    stubFetch(harness.fetchMock)

    await expect(
      putSession(TEST_SESSION_ID, validRecord(), {
        expectedVersion: 0,
        idempotencyKey: 'sk-attempt-anon',
      })
    ).rejects.toMatchObject({ status: 401, code: 'REAUTH_REQUIRED' })
    expect(harness.calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('surfaces 409 VERSION_CONFLICT with the server version', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          [`PUT ${url}`]: () => ({
            status: 409,
            body: {
              error: {
                code: 'VERSION_CONFLICT',
                message: 'hidden server detail',
                requestId: 'req-conflict',
                currentVersion: 7,
                updatedAt: '2026-03-02T08:00:00Z',
              },
            },
          }),
        })
      ).fetchMock
    )

    const error = await putSession(TEST_SESSION_ID, validRecord(), {
      expectedVersion: 1,
      idempotencyKey: 'sk-conflict',
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SessionConflictError)
    const conflict = error as SessionConflictError
    expect(conflict.conflict).toEqual({
      serverVersion: 7,
      serverUpdatedAt: '2026-03-02T08:00:00Z',
    })
    expect(conflict.requestId).toBe('req-conflict')
    // The raw server message never propagates as the error message.
    expect(conflict.message).not.toContain('hidden server detail')
  })

  it('blocks oversized payloads BEFORE any network call (65,536 B cap)', async () => {
    const oversized = validRecord({
      size: 12,
      moves: Array.from({ length: 5000 }, () => [11, 11, 12, 12] as [number, number, number, number]),
    })
    // Project manually (toSessionPayload itself refuses >64 KB) to prove the
    // un-capped body really exceeds the limit.
    const projection: Record<string, unknown> = { ...oversized }
    for (const forbidden of [
      'createdAt',
      'updatedAt',
      'version',
      'clientVersion',
      'isComplete',
      'movesTruncated',
      'droppedMoveCount',
    ]) {
      delete projection[forbidden]
    }
    expect(measurePayloadBytes(projection)).toBeGreaterThan(MAX_SESSION_PAYLOAD_BYTES)

    const harness = createFetchHarness(routeWith({}))
    stubFetch(harness.fetchMock)
    await expect(
      putSession(TEST_SESSION_ID, oversized, {
        expectedVersion: 0,
        idempotencyKey: 'sk-big',
      })
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE', status: 413 })
    expect(harness.calls).toHaveLength(0)
  })

  it('rejects a completed record claim only through the payload projection', async () => {
    // toSessionPayload never transmits isComplete (the server forbids it), even
    // when the local record is finished.
    const finished = validRecord({ isComplete: true })
    const payload = toSessionPayload(finished)
    expect(payload).not.toHaveProperty('isComplete')
  })
})

describe('completeSession', () => {
  const url = `/api/v1/sessions/${TEST_SESSION_ID}/complete`

  it('relays the completion claim with an idempotency key and parses the result', async () => {
    const harness = createFetchHarness(
      routeWith({
        [`POST ${url}`]: {
          status: 200,
          body: { gameId: 'game-1', completedAt: '2026-03-03T09:00:00Z', progress: {} },
        },
      })
    )
    stubFetch(harness.fetchMock)

    const result = await completeSession(TEST_SESSION_ID, {
      expectedVersion: 5,
      idempotencyKey: 'sk-complete-1',
      elapsedMs: 9000,
    })
    expect(result).toEqual({ gameId: 'game-1', completedAt: '2026-03-03T09:00:00Z' })
    const call = harness.calls[0]
    expect(call?.method).toBe('POST')
    expect(call?.headers['Idempotency-Key']).toBe('sk-complete-1')
    expect(call?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(call?.body).toEqual({ expectedVersion: 5, elapsedMs: 9000 })
  })

  it('surfaces a server-verified rejection without leaking detail', async () => {
    stubFetch(
      createFetchHarness(
        routeWith({
          [`POST ${url}`]: () => ({
            status: 422,
            body: errorEnvelope('VALIDATION_FAILED'),
          }),
        })
      ).fetchMock
    )
    await expect(
      completeSession(TEST_SESSION_ID, { expectedVersion: 1, idempotencyKey: 'sk-reject' })
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_FAILED' })
  })

  it('generates distinct, bounded idempotency keys', () => {
    const a = newIdempotencyKey()
    const b = newIdempotencyKey()
    expect(a).not.toBe(b)
    expect(a.length).toBeLessThanOrEqual(200)
    expect(a).toBe(a.trim())
  })
})

describe('deleteSession', () => {
  it('resolves on 204 and reports 404 as NOT_FOUND', async () => {
    const harness = createFetchHarness(
      routeWith({
        [`DELETE /api/v1/sessions/${TEST_SESSION_ID}`]: { status: 204 },
        'DELETE /api/v1/sessions/123e4567-e89b-42d3-a456-426614174001': () => ({
          status: 404,
          body: errorEnvelope('NOT_FOUND'),
        }),
      })
    )
    stubFetch(harness.fetchMock)

    await expect(deleteSession(TEST_SESSION_ID)).resolves.toBeUndefined()
    await expect(
      deleteSession('123e4567-e89b-42d3-a456-426614174001')
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
    const deleteCall = harness.calls.find((c) => c.method === 'DELETE')
    expect(deleteCall?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
  })
})
