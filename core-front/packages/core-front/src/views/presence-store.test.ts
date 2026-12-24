import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  connectPresenceSocket,
  disconnectPresenceSocket,
  presenceStatusOf,
  usePresenceStore,
  watchRecord,
} from './presence-store'
import { onLiveReconnect, useNotificationStore } from './notification-store'
import { CHATTER_REFRESH, useEntityRefreshStore } from './entity-refresh-store'

class MockWebSocket {
  static instances: MockWebSocket[] = []
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
  readyState = 0 // CONNECTING
  closed = false
  sent: string[] = []
  send(data: string) {
    this.sent.push(data)
  }
  constructor(public url: string) {
    MockWebSocket.instances.push(this)
  }
  close() {
    this.closed = true
    this.readyState = 3
  }
}
// WebSocket.OPEN/CONNECTING constants connectPresenceSocket reads.
;(MockWebSocket as unknown as { OPEN: number; CONNECTING: number }).OPEN = 1
;(MockWebSocket as unknown as { OPEN: number; CONNECTING: number }).CONNECTING = 0

beforeEach(() => {
  usePresenceStore.setState({ statuses: {} })
  MockWebSocket.instances = []
  vi.stubGlobal('WebSocket', MockWebSocket)
  vi.useFakeTimers()
})

afterEach(() => {
  disconnectPresenceSocket()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('usePresenceStore', () => {
  it('setSnapshot replaces the whole map', () => {
    usePresenceStore.getState().setSnapshot([
      { user_id: 'u1', status: 'online' },
      { user_id: 'u2', status: 'busy' },
    ])
    expect(usePresenceStore.getState().statuses).toEqual({ u1: 'online', u2: 'busy' })
  })

  it('setOne updates a single user without touching the rest', () => {
    usePresenceStore.getState().setSnapshot([{ user_id: 'u1', status: 'online' }])
    usePresenceStore.getState().setOne('u2', 'absent')
    expect(usePresenceStore.getState().statuses).toEqual({ u1: 'online', u2: 'absent' })
  })

  it('presenceStatusOf defaults an unknown user to offline', () => {
    expect(presenceStatusOf('nobody')).toBe('offline')
  })
})

describe('connectPresenceSocket', () => {
  it('applies a snapshot message to the store', () => {
    connectPresenceSocket()
    const ws = MockWebSocket.instances[0]!
    ws.onmessage?.({
      data: JSON.stringify({ type: 'snapshot', users: [{ user_id: 'u1', status: 'busy' }] }),
    })
    expect(usePresenceStore.getState().statuses.u1).toBe('busy')
  })

  it('applies an update message for a single user', () => {
    connectPresenceSocket()
    const ws = MockWebSocket.instances[0]!
    ws.onmessage?.({ data: JSON.stringify({ type: 'update', user_id: 'u2', status: 'do_not_disturb' }) })
    expect(usePresenceStore.getState().statuses.u2).toBe('do_not_disturb')
  })

  it('re-reads open chatters on a chatter_refresh frame', () => {
    connectPresenceSocket()
    const before = useEntityRefreshStore.getState().bumps[CHATTER_REFRESH] ?? 0
    MockWebSocket.instances[0]!.onmessage?.({ data: JSON.stringify({ type: 'chatter_refresh' }) })
    expect(useEntityRefreshStore.getState().bumps[CHATTER_REFRESH]).toBe(before + 1)
  })

  it('sends the watched record on open and on change, and clears it on cleanup', () => {
    const stop = watchRecord('invoice', 'r1') // before the socket: sent once it opens
    connectPresenceSocket()
    const ws = MockWebSocket.instances[0]!
    ws.readyState = 1
    ws.onopen?.()
    const stop2 = watchRecord('quote', 'r2')
    stop() // stale cleanup: r2 stays watched
    stop2()
    expect(ws.sent.map((d) => JSON.parse(d))).toEqual([
      { type: 'watch', table: 'invoice', record: 'r1' },
      { type: 'watch', table: 'quote', record: 'r2' },
      { type: 'watch', table: '', record: '' },
    ])
  })

  it('routes notification frames to the notification store, not presence', () => {
    useNotificationStore.setState({ items: [], unread: 0, hasNew: false, loaded: true })
    connectPresenceSocket()
    MockWebSocket.instances[0]!.onmessage?.({
      data: JSON.stringify({
        type: 'notification',
        notification: { id: 'n1', category: 'cron', kind: 'activity', title: 'Nightly', body: '', link: '/cron/1',
          status: 'running', progress: null, progress_label: null, finished_at: null, created_at: '2026-10-13T10:00:00Z', data: null },
      }),
    })
    expect(useNotificationStore.getState()).toMatchObject({ unread: 1, hasNew: true })
    expect(usePresenceStore.getState().statuses).toEqual({})
  })

  it('tells listeners when the socket reopens, not on its first open (consumers read on mount)', () => {
    const listener = vi.fn()
    const stop = onLiveReconnect(listener)
    connectPresenceSocket()
    MockWebSocket.instances[0]!.onopen?.()
    expect(listener).not.toHaveBeenCalled()
    MockWebSocket.instances[0]!.onclose?.()
    vi.advanceTimersByTime(60000)
    MockWebSocket.instances[1]!.onopen?.()
    expect(listener).toHaveBeenCalledTimes(1)
    // A new session (disconnect, then connect) starts over.
    disconnectPresenceSocket()
    connectPresenceSocket()
    MockWebSocket.instances.at(-1)!.onopen?.()
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
  })

  it('ignores malformed frames instead of throwing', () => {
    connectPresenceSocket()
    const ws = MockWebSocket.instances[0]!
    expect(() => ws.onmessage?.({ data: 'not json' })).not.toThrow()
  })

  it('does not open a second socket while one is already connecting', () => {
    connectPresenceSocket()
    connectPresenceSocket()
    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('reconnects after a backoff that doubles on each failure and resets once a socket stayed open', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5) // no jitter
    const closeLast = () => MockWebSocket.instances.at(-1)!.onclose?.()
    connectPresenceSocket()
    closeLast()
    vi.advanceTimersByTime(2999)
    expect(MockWebSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(MockWebSocket.instances).toHaveLength(2)
    // Second failure in a row: 6s.
    closeLast()
    vi.advanceTimersByTime(5999)
    expect(MockWebSocket.instances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(MockWebSocket.instances).toHaveLength(3)
    // Open for 30s, then dropped: back to 3s.
    MockWebSocket.instances.at(-1)!.onopen?.()
    vi.advanceTimersByTime(30000)
    closeLast()
    vi.advanceTimersByTime(3000)
    expect(MockWebSocket.instances).toHaveLength(4)
    // Never above 60s.
    for (let i = 0; i < 10; i++) {
      closeLast()
      vi.advanceTimersByTime(60000)
    }
    expect(MockWebSocket.instances).toHaveLength(14)
  })

  it('disconnectPresenceSocket closes the socket and cancels any pending reconnect', () => {
    connectPresenceSocket()
    const ws = MockWebSocket.instances[0]!
    disconnectPresenceSocket()
    expect(ws.closed).toBe(true)
    vi.advanceTimersByTime(10000)
    expect(MockWebSocket.instances).toHaveLength(1)
  })
})

describe('chat frames on the presence socket', () => {
  it('leaves presence statuses untouched', () => {
    usePresenceStore.getState().setSnapshot([{ user_id: 'u1', status: 'online' }])
    connectPresenceSocket()
    MockWebSocket.instances[0]!.onmessage?.({ data: JSON.stringify({ type: 'chat_message', channel_id: 'c' }) })
    expect(usePresenceStore.getState().statuses).toEqual({ u1: 'online' })
  })
})
