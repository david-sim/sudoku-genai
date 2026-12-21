// Tests for the useAuth view-model hook (REQ-040/042/043/089): bootstrap,
// sign-out cleanup, offline degradation, re-auth prompt without data loss,
// and account deletion outcomes. All fetch traffic is mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useAuth } from '../../auth/useAuth'
import { clearProtectedCaches, registerProtectedCacheCleaner } from '../../api/client'
import { getMe } from '../../api/auth'
import { clearCsrfToken, getCsrfToken, setCsrfToken } from '../../api/csrf'
import {
  authedSession,
  createFetchHarness,
  errorEnvelope,
  signedOutSession,
  stubFetch,
  TEST_CSRF,
  TEST_EMAIL,
} from '../api/fetchMock'
import type { MockReply, RecordedCall } from '../api/fetchMock'

function routeByEndpoint(
  overrides: Record<string, (call: RecordedCall) => MockReply> = {}
): (call: RecordedCall) => MockReply {
  return (call: RecordedCall) => {
    const key = `${call.method} ${call.url}`
    if (overrides[key]) return overrides[key](call)
    if (call.url === '/api/auth/session') {
      return { status: 200, body: signedOutSession() }
    }
    return { status: 404, body: errorEnvelope('NOT_FOUND') }
  }
}

beforeEach(() => {
  clearCsrfToken()
  clearProtectedCaches()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearCsrfToken()
  clearProtectedCaches()
})

describe('bootstrap', () => {
  it('resolves a signed-out bootstrap to the signedOut phase', async () => {
    stubFetch(createFetchHarness(routeByEndpoint()).fetchMock)
    const { result } = renderHook(() => useAuth())

    await waitFor(() => expect(result.current.phase).toBe('signedOut'))
    expect(result.current.user).toBeNull()
    expect(result.current.reauthRequired).toBe(false)
  })

  it('adopts an authenticated session without persisting anything', async () => {
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () => ({
            status: 200,
            body: authedSession(TEST_EMAIL, TEST_CSRF),
          }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())

    await waitFor(() => expect(result.current.phase).toBe('signedIn'))
    expect(result.current.user?.email).toBe(TEST_EMAIL)
    expect(getCsrfToken()).toBe(TEST_CSRF)
    // S1 hard constraint: no browser-readable persistence of the token.
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(document.cookie).toBe('')
  })

  it('treats a 401 bootstrap as signed-out (defensive)', async () => {
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () => ({
            status: 401,
            body: errorEnvelope('AUTH_REQUIRED'),
          }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())

    await waitFor(() => expect(result.current.phase).toBe('signedOut'))
    expect(getCsrfToken()).toBeNull()
  })

  it('degrades to a retryable offline state and recovers on retry', async () => {
    let bootOk = false
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () =>
            bootOk
              ? { status: 200, body: authedSession(TEST_EMAIL, TEST_CSRF) }
              : { networkError: true },
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())

    await waitFor(() => expect(result.current.phase).toBe('offline'))

    bootOk = true
    await act(async () => {
      await result.current.retryBootstrap()
    })
    await waitFor(() => expect(result.current.phase).toBe('signedIn'))
    expect(result.current.user?.email).toBe(TEST_EMAIL)
  })
})

describe('sign-out', () => {
  it('posts the sign-out mutation then clears CSRF and protected caches', async () => {
    const cleaner = vi.fn()
    const detach = registerProtectedCacheCleaner(cleaner)
    const harness = createFetchHarness(
      routeByEndpoint({
        'GET /api/auth/session': () => ({
          status: 200,
          body: authedSession(TEST_EMAIL, TEST_CSRF),
        }),
        'POST /api/auth/signout': () => ({ status: 204 }),
      })
    )
    stubFetch(harness.fetchMock)
    const { result } = renderHook(() => useAuth())
    await waitFor(() => expect(result.current.phase).toBe('signedIn'))

    await act(async () => {
      await result.current.signOut()
    })

    const signoutCall = harness.calls.find((c) => c.url === '/api/auth/signout')
    expect(signoutCall?.method).toBe('POST')
    expect(signoutCall?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(result.current.phase).toBe('signedOut')
    expect(result.current.user).toBeNull()
    expect(getCsrfToken()).toBeNull()
    expect(cleaner).toHaveBeenCalledTimes(1)
    expect(result.current.notice?.tone).toBe('info')
    // Guest data is explicitly NOT cleared by us: no storage was ever used.
    expect(window.localStorage.length).toBe(0)
    detach()
  })

  it('keeps the signed-in state when the BFF is unreachable', async () => {
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () => ({
            status: 200,
            body: authedSession(TEST_EMAIL, TEST_CSRF),
          }),
          'POST /api/auth/signout': () => ({ networkError: true }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())
    await waitFor(() => expect(result.current.phase).toBe('signedIn'))

    await act(async () => {
      await result.current.signOut()
    })

    expect(result.current.phase).toBe('signedIn')
    expect(result.current.notice?.tone).toBe('error')
    expect(getCsrfToken()).toBe(TEST_CSRF)
  })

  it('treats an already-expired session as a completed sign-out', async () => {
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () => ({
            status: 200,
            body: authedSession(TEST_EMAIL, TEST_CSRF),
          }),
          'POST /api/auth/signout': () => ({
            status: 401,
            body: errorEnvelope('REAUTH_REQUIRED'),
          }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())
    await waitFor(() => expect(result.current.phase).toBe('signedIn'))

    await act(async () => {
      await result.current.signOut()
    })

    expect(result.current.phase).toBe('signedOut')
    expect(getCsrfToken()).toBeNull()
  })
})

describe('re-auth prompt (REQ-042)', () => {
  it('flips reauthRequired on a 401 REAUTH_REQUIRED from any protected call', async () => {
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () => ({
            status: 200,
            body: authedSession(TEST_EMAIL, TEST_CSRF),
          }),
          'GET /api/v1/me': () => ({
            status: 401,
            body: errorEnvelope('REAUTH_REQUIRED'),
          }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())
    await waitFor(() => expect(result.current.phase).toBe('signedIn'))

    await act(async () => {
      await getMe().catch(() => undefined)
    })

    // Prompt appears, but the identity/state stays intact so no in-progress
    // game or queued data is discarded.
    await waitFor(() => expect(result.current.reauthRequired).toBe(true))
    expect(result.current.phase).toBe('signedIn')
    expect(result.current.user?.email).toBe(TEST_EMAIL)
  })

  it('ignores AUTH_REQUIRED 401s for the prompt (guest baseline)', async () => {
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'GET /api/auth/session': () => ({
            status: 200,
            body: authedSession(TEST_EMAIL, TEST_CSRF),
          }),
          'GET /api/v1/me': () => ({
            status: 401,
            body: errorEnvelope('AUTH_REQUIRED'),
          }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth())
    await waitFor(() => expect(result.current.phase).toBe('signedIn'))

    await act(async () => {
      await getMe().catch(() => undefined)
    })
    expect(result.current.reauthRequired).toBe(false)
  })
})

describe('delete account', () => {
  it('on success returns to a clean signed-out state and clears caches', async () => {
    const cleaner = vi.fn()
    const detach = registerProtectedCacheCleaner(cleaner)
    setCsrfToken(TEST_CSRF)
    stubFetch(
      createFetchHarness(
        routeByEndpoint({ 'DELETE /api/v1/me': () => ({ status: 202 }) })
      ).fetchMock
    )
    const { result } = renderHook(() =>
      useAuth({ autoBootstrap: false })
    )

    let outcome: string | undefined
    await act(async () => {
      outcome = await result.current.deleteAccount()
    })

    expect(outcome).toBe('deleted')
    expect(result.current.phase).toBe('signedOut')
    expect(result.current.user).toBeNull()
    expect(getCsrfToken()).toBeNull()
    expect(cleaner).toHaveBeenCalledTimes(1)
    detach()
  })

  it('keeps the signed-in view when deletion fails and reports an error', async () => {
    setCsrfToken(TEST_CSRF)
    stubFetch(
      createFetchHarness(
        routeByEndpoint({
          'DELETE /api/v1/me': () => ({
            status: 403,
            body: errorEnvelope('ACCOUNT_DELETING'),
          }),
        })
      ).fetchMock
    )
    const { result } = renderHook(() => useAuth({ autoBootstrap: false }))

    let outcome: string | undefined
    await act(async () => {
      outcome = await result.current.deleteAccount()
    })

    expect(outcome).toBe('failed')
    expect(result.current.notice?.tone).toBe('error')
    expect(getCsrfToken()).toBe(TEST_CSRF)
  })
})
