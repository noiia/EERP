// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./bff', () => ({ forwardedFor: async () => ({}) }))

import { getPasswordPolicy } from './password-policy-actions'

beforeEach(() => {
  process.env.API_BASE = 'http://api.test'
})
afterEach(() => vi.unstubAllGlobals())

describe('getPasswordPolicy', () => {
  it('returns what Go answers', async () => {
    const body = {
      min_length: 9,
      require_upper: false,
      require_lower: true,
      require_digit: true,
      require_special: false,
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body)))
    vi.stubGlobal('fetch', fetchMock)
    expect(await getPasswordPolicy()).toEqual(body)
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(
      'http://api.test/api/v1/auth/password_policy',
    )
  })

  it('is null on a Go error or a network failure (the checklist keeps the default)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 500 })),
    )
    expect(await getPasswordPolicy()).toBeNull()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('down')
      }),
    )
    expect(await getPasswordPolicy()).toBeNull()
  })
})
