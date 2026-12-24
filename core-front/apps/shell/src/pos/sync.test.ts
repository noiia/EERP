import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateDeviceKey, genesis } from './chain'
import { openPosStore, type PosStore, type TicketDraft } from './store'
import { startSyncLoop, syncOnce, type SyncState } from './sync'
import { PosApiError, type SyncApi } from './types'

const draft: TicketDraft = { session_id: 's', market_id: 'm', kind: 'sale', cancels_ref: null, issued_at: '2026-01-01T00:00:00Z', lines: [], payments: [], total_ttc: 1, total_tax: 0, change: 0 }
let s: PosStore
beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  s = await openPosStore()
  const g = await genesis('dev')
  await s.saveDevice({ id: 'dev', code: 'T01', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 })
  await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0, closed_at: null })
  await s.issueTicket(draft); await s.issueTicket(draft); await s.logEvent('k', {})
})
afterEach(() => vi.useRealTimers())

describe('syncOnce', () => {
  it('posts the queue in order then marks synced', async () => {
    const sync = vi.fn().mockResolvedValue({ last_number: 2, last_event_seq: 1 })
    expect(await syncOnce(s, { sync })).toBe('synced')
    const b = sync.mock.calls[0][0]
    expect(b.device_id).toBe('dev')
    expect(b.tickets.map((t: { number: number }) => t.number)).toEqual([1, 2])
    expect(b.sessions).toEqual([{ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 }])
    const p = await s.pending()
    expect(p.tickets.length + p.events.length + p.sessions.length).toBe(0)
  })

  it('is offline on a fetch TypeError and keeps the queue', async () => {
    expect(await syncOnce(s, { sync: () => Promise.reject(new TypeError('fetch failed')) })).toBe('offline')
    expect((await s.pending()).tickets).toHaveLength(2)
  })

  it('surfaces a 409 CHAIN_ERROR and keeps the queue', async () => {
    const api: SyncApi = { sync: () => Promise.reject(new PosApiError('number 3, expected 1', 409, 'CHAIN_ERROR')) }
    expect(await syncOnce(s, api)).toEqual({ chainError: 'number 3, expected 1' })
    expect((await s.pending()).tickets).toHaveLength(2)
  })

  it('reports a device unknown to the database and keeps the queue', async () => {
    const api: SyncApi = { sync: () => Promise.reject(new PosApiError('gone', 404, 'DEVICE_UNKNOWN')) }
    expect(await syncOnce(s, api)).toBe('device_unknown')
    expect((await s.pending()).tickets).toHaveLength(2)
  })

  it('rethrows anything else', async () => {
    await expect(syncOnce(s, { sync: () => Promise.reject(new PosApiError('boom', 500)) })).rejects.toThrow('boom')
    await expect(syncOnce(s, { sync: () => Promise.reject(new PosApiError('x', 409, 'OTHER')) })).rejects.toThrow('x')
  })

  it('keeps a session opened mid-sync in the queue', async () => {
    const sync = vi.fn<(b: { sessions: { id: string }[] }) => Promise<{ last_number: number; last_event_seq: number }>>(async () => {
      await s.openSession({ id: 'late', market_id: 'm', opened_at: 'y', opening_float: 0 })
      return { last_number: 2, last_event_seq: 1 }
    })
    await syncOnce(s, { sync })
    // the next batch carries it; it was never marked synced unsent
    expect(sync.mock.calls[1][0].sessions.map((x: { id: string }) => x.id)).toEqual(['late'])
    expect((await s.pending()).sessions).toHaveLength(0)
  })

  it('sends 450 tickets in chunks of 200, in order', async () => {
    for (let i = 0; i < 448; i++) await s.issueTicket(draft)
    const sizes: number[][] = []
    const sync = vi.fn(async (b: { tickets: { number: number }[] }) => {
      sizes.push([b.tickets[0].number, b.tickets.length])
      return { last_number: b.tickets.at(-1)!.number, last_event_seq: 1 }
    })
    expect(await syncOnce(s, { sync })).toBe('synced')
    expect(sizes).toEqual([[1, 200], [201, 200], [401, 50]])
    expect((await s.pending()).tickets).toHaveLength(0)
  })

  it('halves the batch on a 413 until it fits', async () => {
    for (let i = 0; i < 6; i++) await s.issueTicket(draft) // 8 tickets
    const sizes: number[] = []
    const sync = vi.fn(async (b: { tickets: { number: number }[] }) => {
      sizes.push(b.tickets.length)
      if (b.tickets.length > 2) throw new PosApiError('too large', 413)
      return { last_number: b.tickets.at(-1)!.number, last_event_seq: 1 }
    })
    expect(await syncOnce(s, { sync })).toBe('synced')
    expect(sizes).toEqual([8, 4, 2, 2, 2, 2])
    expect((await s.pending()).tickets).toHaveLength(0)
  })

  it('gives up on a 413 for a single record', async () => {
    await s.markSynced(1, 1, ['a'])
    await expect(syncOnce(s, { sync: () => Promise.reject(new PosApiError('too large', 413)) })).rejects.toThrow('too large')
  })

  it('stops when the server makes no progress', async () => {
    const sync = vi.fn().mockResolvedValue({ last_number: 0, last_event_seq: 0 })
    await syncOnce(s, { sync })
    expect(sync).toHaveBeenCalledTimes(2) // 1st marks the session, 2nd shows no progress
  })

  it('treats aborts, timeouts and 502/503/504 as offline', async () => {
    for (const e of [new DOMException('x', 'AbortError'), new DOMException('x', 'TimeoutError'), new PosApiError('g', 503)])
      expect(await syncOnce(s, { sync: () => Promise.reject(e) })).toBe('offline')
  })

  it('does nothing without a device', async () => {
    await s.markSynced(2, 1, ['a']); await s.closeSession('y'); await s.resetDevice()
    const sync = vi.fn()
    expect(await syncOnce(s, { sync })).toBe('synced')
    expect(sync).not.toHaveBeenCalled()
  })
})

describe('startSyncLoop', () => {
  it('syncs at start, on online and on the timer, never twice at once', async () => {
    let release!: () => void
    const sync = vi.fn(() => new Promise<{ last_number: number; last_event_seq: number }>((r) => { release = () => r({ last_number: 2, last_event_seq: 1 }) }))
    const states: SyncState[] = []
    const stop = startSyncLoop(s, { sync }, (x) => states.push(x))
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('online'))
    await new Promise((r) => setTimeout(r, 20))
    expect(sync).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ state: 'synced', pending: 0 }))
    expect(states[0]).toMatchObject({ state: 'syncing', pending: 4 })
    stop()
    const n = states.length
    window.dispatchEvent(new Event('online'))
    await new Promise((r) => setTimeout(r, 20))
    expect(sync).toHaveBeenCalledTimes(1)
    expect(states.length).toBe(n)
  })

  it('reports offline, chain errors, and failures', async () => {
    const run = async (err: unknown) => {
      const states: SyncState[] = []
      const stop = startSyncLoop(s, { sync: () => Promise.reject(err) }, (x) => states.push(x))
      await vi.waitFor(() => expect(states.length).toBeGreaterThan(1))
      stop()
      return states.at(-1)
    }
    expect(await run(new TypeError('x'))).toEqual({ state: 'offline', pending: 4 })
    expect(await run(new PosApiError('bad', 409, 'CHAIN_ERROR'))).toEqual({ state: 'error', pending: 4, chainError: 'bad' })
    expect(await run(new Error('boom'))).toEqual({ state: 'error', pending: 4 })
    expect(await run(new PosApiError('gone', 404, 'DEVICE_UNKNOWN'))).toEqual({ state: 'error', pending: 4, deviceUnknown: true })
  })

  it('keeps the chain error while retrying, and clears it once accepted', async () => {
    const states: SyncState[] = []
    const sync = vi.fn().mockRejectedValueOnce(new PosApiError('bad', 409, 'CHAIN_ERROR')).mockRejectedValueOnce(new TypeError('x'))
      .mockResolvedValue({ last_number: 2, last_event_seq: 1 })
    const stop = startSyncLoop(s, { sync }, (x) => states.push(x))
    await vi.waitFor(() => expect(states.at(-1)?.state).toBe('error'))
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(states.at(-1)?.state).toBe('offline'))
    expect(states.at(-2)).toMatchObject({ state: 'syncing', chainError: 'bad' })
    expect(states.at(-1)).toMatchObject({ chainError: 'bad' })
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ state: 'synced', pending: 0 }))
    stop()
  })

  it('ticks every 30 s', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const sync = vi.fn().mockRejectedValue(new TypeError('x'))
    const stop = startSyncLoop(s, { sync }, () => {})
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1))
    vi.advanceTimersByTime(30_000)
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2))
    stop()
  })
})
