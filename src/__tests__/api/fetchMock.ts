// Shared deterministic fetch mock for the auth/API tests. All BFF traffic is
// mocked here — no live network calls (task constraint).

import { vi } from 'vitest'

export interface RecordedCall {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  credentials: string | undefined
}

export interface MockReply {
  status?: number
  body?: unknown
  /** Simulate a transport failure (DNS/offline/abort) instead of a reply. */
  networkError?: boolean
}

export type RouteFn = (call: RecordedCall) => MockReply

export interface FetchHarness {
  calls: RecordedCall[]
  fetchMock: ReturnType<typeof vi.fn>
}

function makeResponse(status: number, body?: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response
}

function flattenHeaders(
  headers: RequestInit['headers']
): Record<string, string> {
  const out: Record<string, string> = {}
  if (headers === undefined || headers === null) return out
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = String(value)
    return out
  }
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value
    })
    return out
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    out[key] = String(value)
  }
  return out
}

export function createFetchHarness(route: RouteFn): FetchHarness {
  const calls: RecordedCall[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: RecordedCall = {
      url: typeof input === 'string' ? input : String(input),
      method: String(init?.method ?? 'GET').toUpperCase(),
      headers: flattenHeaders(init?.headers),
      body:
        typeof init?.body === 'string'
          ? (() => {
              try {
                return JSON.parse(init.body as string) as unknown
              } catch {
                return init.body
              }
            })()
          : init?.body,
      credentials: init?.credentials,
    }
    calls.push(call)
    const reply = route(call)
    if (reply.networkError) {
      throw new TypeError('Failed to fetch')
    }
    return makeResponse(reply.status ?? 200, reply.body)
  })
  return { calls, fetchMock }
}

export function stubFetch(fetchMock: FetchHarness['fetchMock']): void {
  vi.stubGlobal('fetch', fetchMock)
}

export const TEST_EMAIL = 'player@example.org'
export const TEST_CSRF = 'csrf-memory-secret-1234567890'

export function authedSession(
  email = TEST_EMAIL,
  csrfToken = TEST_CSRF,
  name = 'Test Player'
): Record<string, unknown> {
  return {
    authenticated: true,
    user: { sub: 'google-sub-1', email, name, createdAt: '2026-01-01T00:00:00Z' },
    csrfToken,
  }
}

export function signedOutSession(): Record<string, unknown> {
  return { authenticated: false, user: null, csrfToken: null }
}

/** Envelope with a server message that must NEVER reach UI/logs. */
export function errorEnvelope(code: string, requestId = 'req-abc'): Record<string, unknown> {
  return {
    error: {
      code,
      message: 'raw server detail user@example.com secret',
      requestId,
    },
  }
}
