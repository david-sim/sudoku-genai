// Component tests for the accessible Account area (REQ-043/044, WCAG 2.1 AA):
// bootstrap rendering, sign-in redirect, sign-out, delete confirmation
// dialog (focus handling, Escape, cancel), re-auth prompt without losing the
// in-progress guest game, offline retry, and a console-hygiene guard so no
// email or token ever leaks into logs.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AccountPanel } from '../../components/AccountPanel'
import { getMe } from '../../api/auth'
import { clearCsrfToken } from '../../api/csrf'
import { clearProtectedCaches, registerProtectedCacheCleaner } from '../../api/client'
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

function signedInRoutes(extra: Record<string, () => MockReply> = {}) {
  return (call: RecordedCall): MockReply => {
    const key = `${call.method} ${call.url}`
    if (extra[key]) return extra[key]()
    if (call.url === '/api/auth/session') {
      return { status: 200, body: authedSession(TEST_EMAIL, TEST_CSRF) }
    }
    return { status: 404, body: errorEnvelope('NOT_FOUND') }
  }
}

function guestRoutes(extra: Record<string, () => MockReply> = {}) {
  return (call: RecordedCall): MockReply => {
    const key = `${call.method} ${call.url}`
    if (extra[key]) return extra[key]()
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
})

describe('signed-out view', () => {
  it('announces loading, then offers Google sign-in which redirects to /api/auth/start', async () => {
    const user = userEvent.setup()
    stubFetch(createFetchHarness(guestRoutes()).fetchMock)
    const navigate = vi.fn()
    render(<AccountPanel navigate={navigate} />)

    expect(screen.getByRole('status')).toHaveTextContent('Checking your account')

    const signIn = await screen.findByRole('button', { name: 'Sign in with Google' })
    await user.click(signIn)

    expect(navigate).toHaveBeenCalledWith('/api/auth/start')
  })
})

describe('signed-in view', () => {
  it('shows the minimal Google identity (email + name)', async () => {
    stubFetch(createFetchHarness(signedInRoutes()).fetchMock)
    render(<AccountPanel navigate={vi.fn()} />)

    const emailValue = await screen.findByText(TEST_EMAIL)
    expect(emailValue).toBeInTheDocument()
    expect(screen.getByText('Test Player')).toBeInTheDocument()
    // Identity is rendered as a labelled description list (term/definition).
    expect(screen.getAllByRole('term').map((t) => t.textContent)).toEqual([
      'Name',
      'Email',
    ])
  })

  it('signs out via the BFF (CSRF header) and returns to the guest state', async () => {
    const user = userEvent.setup()
    const harness = createFetchHarness(
      signedInRoutes({ 'POST /api/auth/signout': () => ({ status: 204 }) })
    )
    stubFetch(harness.fetchMock)
    render(<AccountPanel navigate={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    expect(
      await screen.findByRole('button', { name: 'Sign in with Google' })
    ).toBeInTheDocument()
    const signoutCall = harness.calls.find((c) => c.url === '/api/auth/signout')
    expect(signoutCall?.method).toBe('POST')
    expect(signoutCall?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(screen.getByRole('status')).toHaveTextContent('signed out')
  })
})

describe('delete-account confirmation dialog', () => {
  it('opens an accessible modal, cancels without a request and restores focus', async () => {
    const user = userEvent.setup()
    const harness = createFetchHarness(signedInRoutes())
    stubFetch(harness.fetchMock)
    render(<AccountPanel navigate={vi.fn()} />)

    const trigger = await screen.findByRole('button', { name: 'Delete account…' })
    await user.click(trigger)

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleName('Delete your account?')
    // Identity is confirmed inside the dialog copy.
    expect(dialog.textContent).toContain(TEST_EMAIL)
    // Focus moved into the dialog for keyboard users.
    expect(dialog.contains(document.activeElement)).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(harness.calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('closes on Escape', async () => {
    const user = userEvent.setup()
    stubFetch(createFetchHarness(signedInRoutes()).fetchMock)
    render(<AccountPanel navigate={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: 'Delete account…' }))
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('confirms deletion: DELETE /api/v1/me with CSRF, then a clean signed-out state', async () => {
    const user = userEvent.setup()
    const cleaner = vi.fn()
    const detach = registerProtectedCacheCleaner(cleaner)
    const harness = createFetchHarness(
      signedInRoutes({ 'DELETE /api/v1/me': () => ({ status: 202 }) })
    )
    stubFetch(harness.fetchMock)
    render(<AccountPanel navigate={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: 'Delete account…' }))
    await user.click(await screen.findByRole('button', { name: 'Delete my account' }))

    expect(
      await screen.findByRole('button', { name: 'Sign in with Google' })
    ).toBeInTheDocument()
    const deleteCall = harness.calls.find((c) => c.method === 'DELETE')
    expect(deleteCall?.url).toBe('/api/v1/me')
    expect(deleteCall?.headers['X-CSRF-Token']).toBe(TEST_CSRF)
    expect(cleaner).toHaveBeenCalledTimes(1)
    detach()
  })

  it('keeps the dialog open with an error when deletion fails', async () => {
    const user = userEvent.setup()
    stubFetch(
      createFetchHarness(
        signedInRoutes({
          'DELETE /api/v1/me': () => ({
            status: 403,
            body: errorEnvelope('FORBIDDEN'),
          }),
        })
      ).fetchMock
    )
    render(<AccountPanel navigate={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: 'Delete account…' }))
    await user.click(screen.getByRole('button', { name: 'Delete my account' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('could not be deleted')
  })
})

describe('re-auth without data loss (REQ-042)', () => {
  function GuestGameProbe() {
    const [moves, setMoves] = useState(0)
    return (
      <button type="button" onClick={() => setMoves((m) => m + 1)}>
        Guest moves: {moves}
      </button>
    )
  }

  it('prompts for re-auth while the in-progress game state survives', async () => {
    const user = userEvent.setup()
    stubFetch(
      createFetchHarness(
        signedInRoutes({
          'GET /api/v1/me': () => ({
            status: 401,
            body: errorEnvelope('REAUTH_REQUIRED'),
          }),
        })
      ).fetchMock
    )
    render(
      <>
        <GuestGameProbe />
        <AccountPanel navigate={vi.fn()} />
      </>
    )

    const probe = await screen.findByRole('button', { name: /Guest moves/ })
    await user.click(probe)
    await user.click(probe)
    await screen.findByRole('button', { name: 'Sign out' })

    // A different module makes a protected call and gets 401 REAUTH_REQUIRED.
    await act(async () => {
      await getMe().catch(() => undefined)
    })

    expect(
      await screen.findByText('Your account session expired. Your current game is untouched — sign in again to restore cloud features.')
    ).toBeInTheDocument()
    // The in-progress guest game (sibling state) is NOT discarded.
    expect(probe).toHaveTextContent('Guest moves: 2')
    // The prompt offers the sign-in again path.
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })
})

describe('offline behaviour (REQ-089)', () => {
  it('shows a retryable notice when the bootstrap cannot reach the BFF', async () => {
    const user = userEvent.setup()
    let bootFails = true
    stubFetch(
      createFetchHarness((call) => {
        if (call.url === '/api/auth/session') {
          if (bootFails) return { networkError: true }
          return { status: 200, body: authedSession(TEST_EMAIL, TEST_CSRF) }
        }
        return { status: 404, body: errorEnvelope('NOT_FOUND') }
      }).fetchMock
    )
    render(<AccountPanel navigate={vi.fn()} />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Can't reach the account service right now")
    expect(alert).toHaveTextContent('keep playing as a guest')

    bootFails = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await screen.findByRole('button', { name: 'Sign out' })
    expect(screen.getByText(TEST_EMAIL)).toBeInTheDocument()
  })
})

describe('log hygiene (REQ-080)', () => {
  it('never logs the email or the CSRF token during the full flow', async () => {
    const user = userEvent.setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    stubFetch(
      createFetchHarness(
        signedInRoutes({ 'DELETE /api/v1/me': () => ({ status: 202 }) })
      ).fetchMock
    )
    const navigate = vi.fn()
    render(<AccountPanel navigate={navigate} />)

    await user.click(await screen.findByRole('button', { name: 'Delete account…' }))
    await user.click(screen.getByRole('button', { name: 'Delete my account' }))
    await screen.findByRole('button', { name: 'Sign in with Google' })

    for (const spy of [log, info, warn, errorSpy]) {
      for (const call of spy.mock.calls) {
        const line = call.map(String).join(' ')
        expect(line).not.toContain(TEST_EMAIL)
        expect(line).not.toContain(TEST_CSRF)
      }
    }
  })
})
