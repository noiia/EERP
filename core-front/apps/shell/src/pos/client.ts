import { PosApiError, type Bootstrap, type SyncApi, type SyncBatch, type ZReport } from './types'

// Typed browser client for the POS BFF (/api/pos/* → Go /api/v1/pos/*). A network
// failure stays a TypeError on purpose: sync.ts reads it as "offline".

export interface Device { id: string; code: string; genesis: string }
export interface CatalogQuery { after?: string; limit?: number; search?: string }
export interface CardPayment { id: string; status: 'pending' | 'successful' | 'failed' | 'cancelled'; amount: number }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/pos${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null
    throw new PosApiError(err?.error?.message ?? res.statusText, res.status, err?.error?.code, err)
  }
  const text = res.status === 204 ? '' : await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

const id = encodeURIComponent

export const posClient = {
  /** With `since` (a previous answer's synced_at), `products` holds only the changes and `removed` the dropped ids.
   *  `limit` pages the answer (`next` = the following page's `after`); `search` answers only the matching products. */
  bootstrap: (marketId: string, since?: string, page: CatalogQuery = {}) => {
    const q = new URLSearchParams(Object.entries({ since, ...page }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString()
    return call<Bootstrap>('GET', `/markets/${id(marketId)}/bootstrap${q ? `?${q}` : ''}`)
  },
  registerDevice: (name: string, publicKeyB64: string) => call<Device>('POST', '/devices', { name, public_key: publicKeyB64 }),
  sync: (batch: SyncBatch) => call<{ last_number: number; last_event_seq: number }>('POST', '/sync', batch),
  closeSession: (sessionId: string, body: { last_number: number; closing_count: number }) =>
    call<ZReport>('POST', `/sessions/${id(sessionId)}/close`, body),
  startCard: (body: { device_id: string; market_id: string; amount: number }) => call<CardPayment>('POST', '/card_payments', body),
  cardStatus: (cardId: string) => call<CardPayment>('GET', `/card_payments/${id(cardId)}`),
  cancelCard: (cardId: string) => call<CardPayment>('POST', `/card_payments/${id(cardId)}/cancel`),
  pairReader: (marketId: string, pairingCode: string, name: string) =>
    call<{ id: string; name: string; status: string }>('POST', `/markets/${id(marketId)}/readers`, { pairing_code: pairingCode, name }),
  setVisibility: (productId: string, hidden: boolean) => call<void>('PUT', `/products/${id(productId)}/visibility`, { hidden }),
  setVisibilityBulk: (body: { hidden: boolean; ids?: string[]; all?: boolean; search?: string }) =>
    call<{ updated: number }>('PUT', '/products/visibility', body),
  setPassword: (marketId: string, password: string) => call<void>('PUT', `/markets/${id(marketId)}/password`, { password }),
}

export type PosClient = typeof posClient
// Structural check: the client is what sync.ts needs.
export const syncApi: SyncApi = posClient
