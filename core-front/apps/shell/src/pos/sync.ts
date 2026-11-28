import type { PosStore } from './store'
import { PosApiError, type SyncApi } from './types'

export type SyncResult = 'synced' | 'offline' | { chainError: string }
export interface SyncState { state: 'synced' | 'offline' | 'syncing' | 'error'; pending: number; chainError?: string }

export async function syncOnce(store: PosStore, api: SyncApi): Promise<SyncResult> {
  const dev = await store.device()
  if (!dev) return 'synced'
  const p = await store.pending()
  try {
    const r = await api.sync({
      device_id: dev.id,
      sessions: p.sessions.map(({ id, market_id, opened_at, opening_float }) => ({ id, market_id, opened_at, opening_float })),
      events: p.events,
      tickets: p.tickets,
    })
    await store.markSynced(r.last_number, r.last_event_seq)
    return 'synced'
  } catch (e) {
    if (e instanceof TypeError) return 'offline'
    if (e instanceof PosApiError && e.status === 409 && e.code === 'CHAIN_ERROR') return { chainError: e.message }
    throw e
  }
}

export function startSyncLoop(store: PosStore, api: SyncApi, onState: (s: SyncState) => void): () => void {
  let running = false
  let stopped = false
  const count = async () => { const p = await store.pending(); return p.sessions.length + p.events.length + p.tickets.length }
  const tick = async () => {
    if (running || stopped) return
    running = true
    try {
      onState({ state: 'syncing', pending: await count() })
      const r = await syncOnce(store, api)
      const pending = await count()
      onState(typeof r === 'object' ? { state: 'error', pending, chainError: r.chainError } : { state: r, pending })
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
