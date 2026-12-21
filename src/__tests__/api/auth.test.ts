// Tests for the auth/account endpoint wrappers (§4.2/§4.3): bootstrap,
// CSRF rotation across sessions, sign-out, me, delete and the sign-in
// redirect contract.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteAccount,
  ensureCsrfBootstrap,
  fetchSession,
  getMe,
  parseSessionPayload,
  signOut,
  startSignIn,
  SIGN_IN_PATH,
} from '../../api/auth'
import { clearCsrfToken, getCsrfToken, setCsrfToken } from '../../api/csrf'
import { ApiError } from '../../api/errors'
import {
  authedSession,
  createFetchHarness,
  errorEnvelope,
  signedOutSession,
  stubFetch,
  TEST_CSRF,
  TEST_EMAIL,
} from './fetchMock'

beforeEach(() => {
  clearCsrfToken()
  ensureCsrfBootstrap()
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearCsrfToken()
})

describe('fetchSession (GET /api/auth/session)', () => {
  it('stores the freshly issued CSRF token in memory and returns the user', async () => {
    const harness = createFetchHarness(() => ({
      status: 200,
      body: authedSession(TEST_EMAIL, TEST_CSRF),
    }))
    stubFetch(harness.fetchMock)

    const session = await fetchSession()

    expect(session.authenticated).toBe(true)
    expect(session.user?.email).toBe(TEST_EMAIL)
    expect(session.user?.name).toBe('Test Player')
    expect(getCsrfToken()).toBe(TEST_CSRF)
    expect(harness.calls[0].url).toBe('/api/auth/session')
    expect(harness.calls[0].method).toBe('GET')
    // Nothing persisted (S1).
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(document.cookie).toBe('')
  })

  it('replaces any stale token on every bootstrap (rotation, never reused)', async () => {
    setCsrfToken('stale-token-from-previous-session')
    const harness = createFetchHarness((call) => {
      if (call.url === '/api/auth/session') {
        return { status: 200, body: authedSession(TEST_EMAIL, 'rotated-token') }
      }
      return { status: 204 }
    })
    stubFetch(harness.fetchMock)

    await fetchSession()
    expect(getCsrfToken()).toBe('rotated-token')
  })

  it('clears the in-memory token when the bootstrap says signed-out', async () => {
    setCsrfToken('old-token')
    const harness = createFetchHarness(() => ({
      status: 200,
      body: signedOutSession(),
    }))
    stubFetch(harness.fetchMock)

    const session = await fetchSession()
    expect(session.authenticated).toBe(false)
    expect(session.user).toBeNull()
    expect(getCsrfToken()).toBeNull()
  })

  it('throws a protocol error on malformed payloads instead of poisoning state', async () => {
    const harness = createFetchHarness(() => ({ status: 200, body: { nonsense: true } }))
    stubFetch(harness.fetchMock)

    const error = (await fetchSession().catch((e) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.code).toBe('INTERNAL_ERROR')
    expect(getCsrfToken()).toBeNull()
  })

  it('parseSessionPayload rejects authenticated sessions without a CSRF token', () => {
    expect(
      parseSessionPayload({ authenticated: true, user: { email: TEST_EMAIL } })
    ).toBeNull()
    expect(
      parseSessionPayload({ authenticated: true, user: { email: TEST_EMAIL }, csrfToken: 't' })
    ).toEqual({
      authenticated: true,
      user: { sub: undefined, email: TEST_EMAIL, name: undefined, createdAt: undefined },
      csrfToken: 't',
    })
  })
})

describe('sign-out, me and delete endpoints', () => {
  it('signOut POSTs /api/auth/signout carrying the CSRF token', async () => {
    const harness = createFetchHarness((call) =>
      call.url === '/api/auth/session'
        ? { status: 200, body: authedSession(TEST_EMAIL, 'boot-token') }
        : { status: 204 }
    )
    stubFetch(harness.fetchMock)

    // No token in memory (fresh page reload scenario): the client must
    // bootstrap the session first, then mutate with the returned token.
    await signOut()

    expect(harness.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/auth/session',
      'POST /api/auth/signout',
    ])
    expect(harness.calls[1].headers['X-CSRF-Token']).toBe('boot-token')
  })

  it('signOut uses an existing in-memory token without re-bootstrapping', async () => {
    setCsrfToken(TEST_CSRF)
    const harness = createFetchHarness(() => ({ status: 204 }))
    stubFetch(harness.fetchMock)

    await signOut()

    expect(harness.calls).toHaveLength(1)
    expect(harness.calls[0].headers['X-CSRF-Token']).toBe(TEST_CSRF)
  })

  it('getMe returns the minimal profile and surfaces REAUTH_REQUIRED', async () => {
    const ok = createFetchHarness(() => ({
      status: 200,
      body: { user: { sub: 's1', email: TEST_EMAIL, name: 'Test Player' } },
    }))
    stubFetch(ok.fetchMock)
    await expect(getMe()).resolves.toEqual({
      sub: 's1',
      email: TEST_EMAIL,
      name: 'Test Player',
      createdAt: undefined,
    })

    const expired = createFetchHarness(() => ({
      status: 401,
      body: errorEnvelope('REAUTH_REQUIRED'),
    }))
    stubFetch(expired.fetchMock)
    const error = (await getMe().catch((e) => e)) as ApiError
    expect(error.code).toBe('REAUTH_REQUIRED')
    expect(error.status).toBe(401)
  })

  it('deleteAccount DELETEs /api/v1/me with CSRF and accepts 202', async () => {
    setCsrfToken(TEST_CSRF)
    const harness = createFetchHarness(() => ({ status: 202 }))
    stubFetch(harness.fetchMock)

    await expect(deleteAccount()).resolves.toBeUndefined()
    expect(harness.calls[0].method).toBe('DELETE')
    expect(harness.calls[0].url).toBe('/api/v1/me')
    expect(harness.calls[0].headers['X-CSRF-Token']).toBe(TEST_CSRF)
  })
})

describe('sign-in redirect', () => {
  it('navigates to the bare /api/auth/start path with no tokens in the URL', () => {
    const navigate = vi.fn()
    startSignIn(navigate)

    expect(navigate).toHaveBeenCalledWith('/api/auth/start')
    expect(SIGN_IN_PATH).toBe('/api/auth/start')
    expect(navigate.mock.calls[0][0]).not.toMatch(/[?#]/)
  })
})
