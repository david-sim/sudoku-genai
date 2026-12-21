// Tests for the same-origin BFF client (REQ-040/042/080/083):
// credentials, memory-only CSRF, mutation header injection, refetch-before-
// mutate, error envelope normalisation, offline detection, re-auth listener,
// path guard and zero persistence of secrets.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apiRequest,
  clearProtectedCaches,
  registerCsrfBootstrap,
  registerProtectedCacheCleaner,
  registerUnauthenticatedListener,
} from '../../api/client'
import { clearCsrfToken, getCsrfToken, setCsrfToken } from '../../api/csrf'
import { ApiError } from '../../api/errors'
import {
  createFetchHarness,
  errorEnvelope,
  stubFetch,
  TEST_CSRF,
} from './fetchMock'

beforeEach(() => {
  clearCsrfToken()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearCsrfToken()
})

describe('request primitives', () => {
  it('GETs use same-origin credentials and never attach the CSRF header', async () => {
    const harness = createFetchHarness(() => ({ status: 200, body: {} }))
    stubFetch(harness.fetchMock)
    setCsrfToken(TEST_CSRF)

    await apiRequest('/api/auth/session')

    const call = harness.calls[0]
    expect(call.url).toBe('/api/auth/session')
    expect(call.method).toBe('GET')
    expect(call.credentials).toBe('same-origin')
    expect(call.headers['X-CSRF-Token']).toBeUndefined()
  })

  it('mutations attach the memory CSRF token and JSON content type', async () => {
    const harness = createFetchHarness(() => ({ status: 204 }))
    stubFetch(harness.fetchMock)
    setCsrfToken(TEST_CSRF)

    await apiRequest('/api/v1/sessions/abc', { method: 'PUT', body: { a: 1 } })

    const call = harness.calls[0]
    expect(call.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(call.headers['Content-Type']).toBe('application/json')
    expect(call.body).toEqual({ a: 1 })
    expect(call.credentials).toBe('same-origin')
  })

  it('refetches the CSRF token via the bootstrap before a mutation and reuses it after', async () => {
    const harness = createFetchHarness((call) =>
      call.method === 'POST' ? { status: 204 } : { status: 200, body: {} }
    )
    stubFetch(harness.fetchMock)
    let bootstrapCalls = 0
    const detach = registerCsrfBootstrap(async () => {
      bootstrapCalls += 1
      setCsrfToken('rotated-token')
    })

    await apiRequest('/api/auth/signout', { method: 'POST' })
    expect(bootstrapCalls).toBe(1)
    expect(harness.calls[0].headers['X-CSRF-Token']).toBe('rotated-token')

    await apiRequest('/api/auth/signout', { method: 'POST' })
    // Token is now in memory: no second refetch (bootstrap only re-runs when
    // the in-memory copy is gone, e.g. after sign-out or page reload).
    expect(bootstrapCalls).toBe(1)
    expect(harness.calls[1].headers['X-CSRF-Token']).toBe('rotated-token')
    detach()
  })

  it('fails a mutation locally as REAUTH_REQUIRED when bootstrap yields no session', async () => {
    const harness = createFetchHarness(() => ({ status: 200, body: {} }))
    stubFetch(harness.fetchMock)
    const detach = registerCsrfBootstrap(async () => {
      // Bootstrap finds no session: token stays absent from memory.
    })

    const error = await apiRequest('/api/auth/signout', { method: 'POST' }).catch((e) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(401)
    expect((error as ApiError).code).toBe('REAUTH_REQUIRED')
    // The mutation must not even hit the network without a token.
    expect(harness.calls).toHaveLength(0)
    detach()
  })

  it('rejects non /api paths so credentials can never leave the origin', async () => {
    const harness = createFetchHarness(() => ({ status: 200 }))
    stubFetch(harness.fetchMock)

    for (const bad of [
      'https://evil.example/api/session',
      '//evil.example/api/session',
      '/other/path',
      'api/auth/session',
      '/apixyz',
    ]) {
      const error = await apiRequest(bad).catch((e) => e)
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).code).toBe('INTERNAL_ERROR')
    }
    expect(harness.calls).toHaveLength(0)
  })

  it('returns parsed JSON on success and null on 204', async () => {
    const harness = createFetchHarness((call) =>
      call.method === 'DELETE' ? { status: 204 } : { status: 200, body: { hello: 'world' } }
    )
    stubFetch(harness.fetchMock)

    await expect(apiRequest('/api/v1/me')).resolves.toEqual({ hello: 'world' })
    setCsrfToken(TEST_CSRF)
    await expect(apiRequest('/api/v1/me', { method: 'DELETE' })).resolves.toBeNull()
  })
})

describe('error envelope handling', () => {
  it('normalises known codes and keeps a well-formed requestId', async () => {
    const harness = createFetchHarness(() => ({
      status: 429,
      body: errorEnvelope('RATE_LIMITED', 'req-429'),
    }))
    stubFetch(harness.fetchMock)

    const error = (await apiRequest('/api/v1/me').catch((e) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(429)
    expect(error.code).toBe('RATE_LIMITED')
    expect(error.requestId).toBe('req-429')
    // Copy is client-fixed, never the raw server message (no PII leak).
    expect(error.message).toBe('Too many requests. Please wait a moment and try again.')
    expect(error.message).not.toMatch(/example\.org|raw server detail/i)
  })

  it('maps unknown codes and garbage bodies to allowlisted codes by status', async () => {
    const harness = createFetchHarness((call) => {
      if (call.url.includes('unknown-code')) {
        return { status: 400, body: { error: { code: 'TOTALLY_MADE_UP!!!' } } }
      }
      return { status: 418, body: '<html>teapot</html>' }
    })
    stubFetch(harness.fetchMock)

    const unknown = (await apiRequest('/api/x/unknown-code').catch((e) => e)) as ApiError
    expect(unknown.code).toBe('INTERNAL_ERROR')
    expect(unknown.requestId).toBeNull()

    const garbage = (await apiRequest('/api/x/other').catch((e) => e)) as ApiError
    expect(garbage.code).toBe('INTERNAL_ERROR')
  })

  it('derives a CSRF_FAILED code for bare 403 responses', async () => {
    const harness = createFetchHarness(() => ({ status: 403 }))
    stubFetch(harness.fetchMock)
    setCsrfToken(TEST_CSRF)

    const error = (await apiRequest('/api/v1/me', { method: 'DELETE' }).catch((e) => e)) as ApiError
    expect(error.status).toBe(403)
    expect(error.code).toBe('CSRF_FAILED')
  })

  it('flags transport failures as offline errors', async () => {
    const harness = createFetchHarness(() => ({ networkError: true }))
    stubFetch(harness.fetchMock)

    const error = (await apiRequest('/api/auth/session').catch((e) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.offline).toBe(true)
    expect(error.code).toBe('NETWORK_ERROR')
    expect(error.status).toBe(0)
  })
})

describe('re-auth notification and protected cache cleanup', () => {
  it('notifies listeners only for REAUTH_REQUIRED 401s', async () => {
    const reauth = createFetchHarness(() => ({
      status: 401,
      body: errorEnvelope('REAUTH_REQUIRED'),
    }))
    stubFetch(reauth.fetchMock)
    const seen: string[] = []
    const detach = registerUnauthenticatedListener((code) => seen.push(code))

    await apiRequest('/api/v1/me').catch(() => undefined)
    expect(seen).toEqual(['REAUTH_REQUIRED'])

    const authRequired = createFetchHarness(() => ({
      status: 401,
      body: errorEnvelope('AUTH_REQUIRED'),
    }))
    vi.stubGlobal('fetch', authRequired.fetchMock)
    await apiRequest('/api/v1/me').catch(() => undefined)
    expect(seen).toEqual(['REAUTH_REQUIRED'])
    detach()
  })

  it('clears the CSRF token and runs every registered cache cleaner', () => {
    const first = vi.fn()
    const throwing = vi.fn(() => {
      throw new Error('boom')
    })
    const second = vi.fn()
    const detachers = [
      registerProtectedCacheCleaner(first),
      registerProtectedCacheCleaner(throwing),
      registerProtectedCacheCleaner(second),
    ]
    setCsrfToken(TEST_CSRF)

    expect(() => clearProtectedCaches()).not.toThrow()
    expect(getCsrfToken()).toBeNull()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    detachers.forEach((detach) => detach())
    setCsrfToken(TEST_CSRF)
    clearProtectedCaches()
    expect(first).toHaveBeenCalledTimes(1)
  })
})

describe('CSRF token is memory-only (REQ-083)', () => {
  it('never reaches storage, cookies or the recorded request URL', async () => {
    const harness = createFetchHarness(() => ({ status: 204 }))
    stubFetch(harness.fetchMock)
    setCsrfToken(TEST_CSRF)

    await apiRequest('/api/v1/sessions/some-id', { method: 'PUT', body: { v: 1 } })

    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(document.cookie).not.toContain(TEST_CSRF)
    for (const call of harness.calls) {
      expect(call.url).not.toContain(TEST_CSRF)
    }
    clearProtectedCaches()
  })
})
