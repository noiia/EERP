import type { PosStore } from './store'
import { PosApiError, type SyncApi } from './types'

/** `device_unknown`: the database doesn't know this device (recreated or restored after it registered); nothing it holds can sync. */
export type SyncResult = 'synced' | 'offline' | 'device_unknown' | { chainError: string }
export interface SyncState { state: 'synced' | 'offline' | 'syncing' | 'error'; pending: number; chainError?: string; deviceUnknown?: boolean }

const CHUNK = 200 // keeps a batch well under the server's 1 MB body limit; a 413 halves it
export const isOffline = (e: unknown) =>
  e instanceof TypeError ||
  (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError')) ||
  (e instanceof PosApiError && [502, 503, 504].includes(e.status))

export async function syncOnce(store: PosStore, api: SyncApi): Promise<SyncResult> {
  const dev = await store.device()
  if (!dev) return 'synced'
  let chunk = CHUNK
  try {
    for (;;) {
      const p = await store.pending()
      if (!p.tickets.length && !p.events.length && !p.sessions.length) return 'synced'
      const tickets = p.tickets.slice(0, chunk)
      const events = p.events.slice(0, chunk)
      let r
      try {
        r = await api.sync({
          device_id: dev.id,
          sessions: p.sessions.map(({ id, market_id, opened_at, opening_float }) => ({ id, market_id, opened_at, opening_float })),
          events,
          tickets,
        })
      } catch (e) {
        // Too big (long ticket lines): retry smaller, down to one record a chain.
        if (e instanceof PosApiError && e.status === 413 && Math.max(tickets.length, events.length) > 1) { chunk = Math.max(1, Math.max(tickets.length, events.length) >> 1); continue }
        throw e
      }
      await store.markSynced(r.last_number, r.last_event_seq, p.sessions.map((s) => s.id))
      const q = await store.pending()
      if (q.tickets.length + q.events.length + q.sessions.length >= p.tickets.length + p.events.length + p.sessions.length) return 'synced' // server made no progress: don't spin
    }
  } catch (e) {
    if (isOffline(e)) return 'offline'
    if (e instanceof PosApiError && e.status === 409 && e.code === 'CHAIN_ERROR') return { chainError: e.message }
    if (e instanceof PosApiError && e.status === 404 && e.code === 'DEVICE_UNKNOWN') return 'device_unknown'
    throw e
  }
}

export function startSyncLoop(store: PosStore, api: SyncApi, onState0: (s: SyncState) => void): () => void {
  let running = false
  let stopped = false
  const onState = (s: SyncState) => { if (!stopped) onState0(s) }
  const count = async () => { const p = await store.pending(); return p.sessions.length + p.events.length + p.tickets.length }
  let refused: string | undefined // kept while retrying, so the till's banner doesn't blink every 30 s
  const tick = async () => {
    if (running || stopped) return
    running = true
    try {
      onState({ state: 'syncing', pending: await count(), ...(refused ? { chainError: refused } : {}) })
      const r = await syncOnce(store, api)
      const pending = await count()
      refused = typeof r === 'object' ? r.chainError : r === 'offline' ? refused : undefined
      onState(typeof r === 'object' ? { state: 'error', pending, chainError: r.chainError }
        : r === 'device_unknown' ? { state: 'error', pending, deviceUnknown: true }
          : { state: r, pending, ...(refused ? { chainError: refused } : {}) })
    } catch {
      onState({ state: 'error', pending: await count().catch(() => 0) })
    } finally {
      running = false
    }
  }
  window.addEventListener('online', tick)
  const timer = setInterval(tick, 30_000)
  void tick()
  return () => { stopped = true; window.removeEventListener('online', tick); clearInterval(timer) }
}
