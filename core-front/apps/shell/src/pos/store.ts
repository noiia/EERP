import { canonicalEvent, canonicalTicket, chainHash, signHash, type WireEvent, type WireTicket } from './chain'
import type { SavedPrinter } from './printer/transports'
import type { Bootstrap, CardSale, SessionDraft } from './types'

export interface DeviceState { id: string; code: string; key: CryptoKeyPair; lastNumber: number; lastHash: string; lastEventSeq: number; lastEventHash: string; grandTotal: number }
export type TicketDraft = Omit<WireTicket, 'device_code' | 'number' | 'prev_hash' | 'hash' | 'signature' | 'grand_total'>
type StoredSession = SessionDraft & { synced: boolean }
const draftOf = (s: StoredSession): SessionDraft => { const d: Partial<StoredSession> = { ...s }; delete d.synced; return d as SessionDraft }

export class UnsyncedError extends Error {
  constructor() { super('unsynced tickets, events or sessions remain'); this.name = 'UnsyncedError' }
}

export interface PosStore {
  device(): Promise<DeviceState | null>
  saveDevice(d: DeviceState): Promise<void>
  catalog(marketId: string): Promise<Bootstrap | null>
  saveCatalog(b: Bootstrap): Promise<void>
  /** `clearCardSale` drops the stored card sale in the same transaction as the ticket. */
  issueTicket(draft: TicketDraft, opts?: { clearCardSale?: boolean }): Promise<WireTicket>
  logEvent(kind: string, payload: object): Promise<WireEvent>
  /** Removes one card from the card sale and logs `card_discarded` in one transaction; false when it was already gone. */
  discardCard(id: string, amount: number): Promise<boolean>
  pending(): Promise<{ sessions: SessionDraft[]; events: WireEvent[]; tickets: WireTicket[] }>
  markSynced(lastNumber: number, lastEventSeq: number, sessionIds: string[]): Promise<void>
  resetDevice(): Promise<void>
  cardSale(): Promise<CardSale | null>
  saveCardSale(s: CardSale | null): Promise<void>
  printer(): Promise<SavedPrinter | null>
  savePrinter(p: SavedPrinter | null): Promise<void>
  openSession(s: SessionDraft): Promise<void>
  currentSession(): Promise<SessionDraft | null>
  closeSession(closedAt: string): Promise<void>
}

type StoreName = 'meta' | 'catalog' | 'tickets' | 'events' | 'sessions'

const req = <T>(r: IDBRequest<T>): Promise<T> => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error) })
const done = (t: IDBTransaction): Promise<void> => new Promise((ok, ko) => { t.oncomplete = () => ok(); t.onerror = () => ko(t.error); t.onabort = () => ko(t.error) })

export function openPosStore(): Promise<PosStore> {
  const open = indexedDB.open('eerp-pos', 1)
  open.onupgradeneeded = () => {
    const db = open.result
    db.createObjectStore('meta')
    db.createObjectStore('catalog')
    db.createObjectStore('tickets', { keyPath: 'number' })
    db.createObjectStore('events', { keyPath: 'seq' })
    db.createObjectStore('sessions', { keyPath: 'id' })
  }
  return req(open).then(async (db) => { await migrateLegacyCard(db); return makeStore(db) })
}

async function buildEvent(d: DeviceState, kind: string, payload: object): Promise<WireEvent> {
  const e: WireEvent = { device_code: d.code, seq: d.lastEventSeq + 1, kind, at: new Date().toISOString(), payload: JSON.stringify(payload), prev_hash: d.lastEventHash, hash: '', signature: '' }
  e.hash = await chainHash(canonicalEvent(e), e.prev_hash)
  e.signature = await signHash(d.key.privateKey, e.hash)
  return e
}

/** Before card sales, a bare card id was stored under `pendingCard`: keep it as a card sale of an unknown market
 *  (blocks Card on every market until it is checked and resolved). */
async function migrateLegacyCard(db: IDBDatabase): Promise<void> {
  const t = db.transaction(['meta'], 'readwrite')
  const meta = t.objectStore('meta')
  const id = await req<string | undefined>(meta.get('pendingCard'))
  if (id) {
    if (!(await req(meta.get('cardSale')))) meta.put({ marketId: '', marketName: '', basket: [], cards: [{ id, amount: 0, status: 'pending' }] } satisfies CardSale, 'cardSale')
    meta.delete('pendingCard')
  }
  await done(t)
}

function makeStore(db: IDBDatabase): PosStore {
  const tx = (names: StoreName[], mode: IDBTransactionMode = 'readonly') => db.transaction(names, mode)
  const get = <T>(name: StoreName, key: IDBValidKey) => req<T | undefined>(tx([name]).objectStore(name).get(key))
  const all = <T>(name: StoreName) => req<T[]>(tx([name]).objectStore(name).getAll())

  // Per-store serializer: concurrent issues queue here; the head re-check below is the safety net.
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const r = chain.then(fn)
    chain = r.catch(() => undefined)
    return r
  }

  // Sign outside any IDB transaction (async crypto would auto-commit it), then commit
  // record + head atomically, retrying if the head moved meanwhile.
  // `withMeta` runs inside the same transaction, before the record is written; false aborts it (append returns null).
  async function append<T>(build: (d: DeviceState) => Promise<{ record: T; head: Partial<DeviceState>; store: 'tickets' | 'events' }>, withMeta?: (meta: IDBObjectStore) => Promise<boolean>): Promise<T | null> {
    for (;;) {
      const d = await get<DeviceState>('meta', 'device')
      if (!d) throw new Error('device not registered')
      const { record, head, store } = await build(d)
      const t = tx(['meta', 'tickets', 'events'], 'readwrite')
      const cur = await req<DeviceState | undefined>(t.objectStore('meta').get('device'))
      if (!cur) { t.abort(); await done(t).catch(() => undefined); throw new Error('device not registered') }
      if (cur.lastNumber !== d.lastNumber || cur.lastEventSeq !== d.lastEventSeq) { t.abort(); await done(t).catch(() => undefined); continue }
      if (withMeta && !(await withMeta(t.objectStore('meta')))) { t.abort(); await done(t).catch(() => undefined); return null }
      t.objectStore(store).put(record)
      t.objectStore('meta').put({ ...cur, ...head }, 'device')
      await done(t)
      return record
    }
  }

  const pending: PosStore['pending'] = async () => ({
    sessions: (await all<StoredSession>('sessions')).filter((s) => !s.synced).map(draftOf),
    events: await all<WireEvent>('events'),
    tickets: await all<WireTicket>('tickets'),
  })

  return {
    async device() { return (await get<DeviceState>('meta', 'device')) ?? null },
    async saveDevice(d) { const t = tx(['meta'], 'readwrite'); t.objectStore('meta').put(d, 'device'); await done(t) },
    async catalog(id) { return (await get<Bootstrap>('catalog', id)) ?? null },
    async saveCatalog(b) { const t = tx(['catalog'], 'readwrite'); t.objectStore('catalog').put(b, b.market.id); await done(t) },

    issueTicket: (draft, opts) => serial(() => append(async (d) => {
      const number = d.lastNumber + 1
      const t: WireTicket = { ...draft, device_code: d.code, number, prev_hash: d.lastHash, grand_total: d.grandTotal + draft.total_ttc, hash: '', signature: '' }
      t.hash = await chainHash(canonicalTicket(t), t.prev_hash)
      t.signature = await signHash(d.key.privateKey, t.hash)
      return { record: t, store: 'tickets' as const, head: { lastNumber: number, lastHash: t.hash, grandTotal: t.grand_total } }
    }, opts?.clearCardSale ? async (meta) => { meta.delete('cardSale'); return true } : undefined)) as Promise<WireTicket>,

    logEvent: (kind, payload) => serial(() => append(async (d) => {
      const e = await buildEvent(d, kind, payload)
      return { record: e, store: 'events' as const, head: { lastEventSeq: e.seq, lastEventHash: e.hash } }
    })) as Promise<WireEvent>,

    discardCard: (id, amount) => serial(async () => (await append(async (d) => {
      const e = await buildEvent(d, 'card_discarded', { id, amount })
      return { record: e, store: 'events' as const, head: { lastEventSeq: e.seq, lastEventHash: e.hash } }
    }, async (meta) => {
      const sale = await req<CardSale | undefined>(meta.get('cardSale'))
      if (!sale?.cards.some((c) => c.id === id)) return false // already discarded: never log twice
      const cards = sale.cards.filter((c) => c.id !== id)
      if (cards.length) meta.put({ ...sale, cards }, 'cardSale'); else meta.delete('cardSale')
      return true
    })) !== null),

    pending,

    async markSynced(lastNumber, lastEventSeq, sessionIds) {
      const t = tx(['tickets', 'events', 'sessions'], 'readwrite')
      t.objectStore('tickets').delete(IDBKeyRange.upperBound(lastNumber))
      t.objectStore('events').delete(IDBKeyRange.upperBound(lastEventSeq))
      const ss = t.objectStore('sessions')
      for (const s of await req<StoredSession[]>(ss.getAll())) if (!s.synced && sessionIds.includes(s.id)) ss.put({ ...s, synced: true })
      await done(t)
    },

    resetDevice: () => serial(async () => {
      const t = tx(['meta', 'tickets', 'events', 'sessions'], 'readwrite')
      const [tickets, events, card, sessions] = await Promise.all([
        req(t.objectStore('tickets').count()), req(t.objectStore('events').count()),
        req(t.objectStore('meta').get('cardSale')), req<StoredSession[]>(t.objectStore('sessions').getAll()),
      ])
      const legacy = await req(t.objectStore('meta').get('pendingCard'))
      if (tickets || events || card || legacy || sessions.some((x) => !x.synced)) { t.abort(); await done(t).catch(() => undefined); throw new UnsyncedError() }
      t.objectStore('meta').clear()
      t.objectStore('sessions').clear()
      await done(t)
    }),

    async cardSale() { return (await get<CardSale>('meta', 'cardSale')) ?? null },
    async saveCardSale(c) {
      const t = tx(['meta'], 'readwrite')
      if (c === null) t.objectStore('meta').delete('cardSale'); else t.objectStore('meta').put(c, 'cardSale')
      await done(t)
    },
    async printer() { return (await get<SavedPrinter>('meta', 'printer')) ?? null },
    async savePrinter(p) {
      const t = tx(['meta'], 'readwrite')
      if (p === null) t.objectStore('meta').delete('printer'); else t.objectStore('meta').put(p, 'printer')
      await done(t)
    },

    async openSession(s) {
      const t = tx(['meta', 'sessions'], 'readwrite')
      t.objectStore('sessions').put({ ...s, synced: false })
      t.objectStore('meta').put(s.id, 'currentSession')
      await done(t)
    },
    async currentSession() {
      const id = await get<string>('meta', 'currentSession')
      if (!id) return null
      const s = await get<StoredSession>('sessions', id)
      if (!s || s.closed_at) return null
      return draftOf(s)
    },
    async closeSession(closedAt) {
      const id = await get<string>('meta', 'currentSession')
      const s = id ? await get<StoredSession>('sessions', id) : undefined
      if (!s) return
      const t = tx(['meta', 'sessions'], 'readwrite')
      t.objectStore('sessions').put({ ...s, closed_at: closedAt })
      t.objectStore('meta').delete('currentSession')
      await done(t)
    },
  }
}
