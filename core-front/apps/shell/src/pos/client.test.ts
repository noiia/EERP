import { afterEach, describe, expect, it, vi } from 'vitest'
import { posClient } from './client'
import { PosApiError } from './types'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
afterEach(() => fetchMock.mockReset())
const ok = (b?: unknown, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status })

const cases: [string, () => Promise<unknown>, string, string, unknown?][] = [
  ['bootstrap', () => posClient.bootstrap('m 1'), 'GET', '/api/pos/markets/m%201/bootstrap'],
  ['bootstrap page', () => posClient.bootstrap('m', 't+1', { after: 'p1', limit: 2 }), 'GET', '/api/pos/markets/m/bootstrap?since=t%2B1&after=p1&limit=2'],
  ['registerDevice', () => posClient.registerDevice('T', 'pk'), 'POST', '/api/pos/devices', { name: 'T', public_key: 'pk' }],
  ['sync', () => posClient.sync({ device_id: 'd', sessions: [], events: [], tickets: [] }), 'POST', '/api/pos/sync', { device_id: 'd', sessions: [], events: [], tickets: [] }],
  ['closeSession', () => posClient.closeSession('s', { last_number: 3, closing_count: 100 }), 'POST', '/api/pos/sessions/s/close', { last_number: 3, closing_count: 100 }],
  ['startCard', () => posClient.startCard({ device_id: 'd', market_id: 'm', amount: 5 }), 'POST', '/api/pos/card_payments', { device_id: 'd', market_id: 'm', amount: 5 }],
  ['cardStatus', () => posClient.cardStatus('c'), 'GET', '/api/pos/card_payments/c'],
  ['cancelCard', () => posClient.cancelCard('c'), 'POST', '/api/pos/card_payments/c/cancel'],
  ['pairReader', () => posClient.pairReader('m', 'code', 'R'), 'POST', '/api/pos/markets/m/readers', { pairing_code: 'code', name: 'R' }],
  ['setVisibility', () => posClient.setVisibility('p', true), 'PUT', '/api/pos/products/p/visibility', { hidden: true }],
  ['setPassword', () => posClient.setPassword('m', 'secret'), 'PUT', '/api/pos/markets/m/password', { password: 'secret' }],
]

describe('pos client', () => {
  it.each(cases)('%s hits the right verb and path', async (_n, run, method, url, body) => {
    fetchMock.mockResolvedValue(ok({}))
    await run()
    const init = fetchMock.mock.calls[0]![1] as RequestInit
    expect(fetchMock.mock.calls[0]![0]).toBe(url)
    expect(init.method).toBe(method)
    expect(init.body).toEqual(body === undefined ? undefined : JSON.stringify(body))
  })

  it('returns undefined on 204', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(posClient.setPassword('m', 'abcd')).resolves.toBeUndefined()
  })

  it('throws PosApiError with Go code and body', async () => {
    fetchMock.mockResolvedValue(ok({ error: { code: 'CHAIN_ERROR', message: 'bad chain' } }, 409))
    const e = await posClient.sync({ device_id: 'd', sessions: [], events: [], tickets: [] }).catch((x) => x)
    expect(e).toBeInstanceOf(PosApiError)
    expect(e).toMatchObject({ status: 409, code: 'CHAIN_ERROR', message: 'bad chain' })
  })

  it('falls back to the status text on a non-JSON error', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 502, statusText: 'Bad Gateway' }))
    await expect(posClient.bootstrap('m')).rejects.toMatchObject({ status: 502, message: 'Bad Gateway', code: undefined })
  })

  it('lets a network failure through as a TypeError', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(posClient.bootstrap('m')).rejects.toBeInstanceOf(TypeError)
  })
})
