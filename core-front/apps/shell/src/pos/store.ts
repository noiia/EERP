import { canonicalEvent, canonicalTicket, chainHash, signHash, type WireEvent, type WireTicket } from './chain'
import type { PosClient } from './client'
import type { SavedPrinter } from './printer/transports'
import { loadLogo } from './printer/logo'
import { SessionClosing, type Bootstrap, type CardSale, type SessionDraft, type ZReport } from './types'

export interface DeviceState { id: string; code: string; key: CryptoKeyPair; lastNumber: number; lastHash: string; lastEventSeq: number; lastEventHash: string; grandTotal: number }
export type TicketDraft = Omit<WireTicket, 'device_code' | 'number' | 'prev_hash' | 'hash' | 'signature' | 'grand_total'>
/** A session as the till keeps it: `z` is the Z report the server answered at closing. */
export type LocalSession = SessionDraft & { synced: boolean; z?: ZReport }
type StoredSession = LocalSession
const draftOf = (s: StoredSession): SessionDraft => { const d: Partial<StoredSession> = { ...s }; delete d.synced; delete d.z; return d as SessionDraft }
/** Synced tickets stay this long in `history`, for reprints and cancels offline. */
export const HISTORY_DAYS = 60

export class UnsyncedError extends Error {
  constructor() { super('unsynced tickets, events or sessions remain'); this.name = 'UnsyncedError' }
}

/** resetDevice refuses while a session is open: once reset, nothing could close it. */
export class SessionOpenError extends Error {
  constructor() { super('Close the session first'); this.name = 'SessionOpenError' }
}

export class AlreadyCancelled extends Error {
  constructor(ref: string) { super(`ticket ${ref} is already cancelled`); this.name = 'AlreadyCancelled' }
}

const productNameCollator = new Intl.Collator(undefined, { sensitivity: 'base' })

/** Applies a `since` answer to the cached catalog: changed products replace theirs, removed ones go. */
export function mergeCatalog(cached: Bootstrap, delta: Bootstrap): Bootstrap {
  if (delta.products.length === 0 && (delta.removed?.length ?? 0) === 0) {
    return { ...delta, products: cached.products, removed: [] }
  }
  const byId = new Map(cached.products.map((p) => [p.id, p]))
  for (const id of delta.removed ?? []) byId.delete(id)
  for (const p of delta.products) byId.set(p.id, p)
  const products = [...byId.values()].sort((a, b) => productNameCollator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { ...delta, products, removed: [] }
}

/** The server answered from another database than the one this store belongs to: nothing was merged. */
export class OtherDatabase extends Error {
  constructor(public database: string) { super('The server runs another database: reload the till'); this.name = 'OtherDatabase' }
}

/** First cold-start page for fast till unlock; subsequent pages use CATALOG_PAGE. */
export const INITIAL_CATALOG_PAGE = 200
/** Products per download step. */
export const CATALOG_PAGE = 2000
type CatalogStore = Pick<PosStore, 'catalog' | 'saveCatalog'>
const steps = new WeakMap<CatalogStore, Promise<unknown>>()

/** One step of the catalog download, merged and stored: the next page of the whole catalog when it isn't stored yet,
 *  else of the changes since the stored copy. Each step is stored with its cursor, so an interrupted download resumes.
 *  Call it again while `more`: pages remain, or something may have changed while they were downloading.
 *  Steps of one store run one after the other (Settings refreshes while the till still downloads).
 *  The company logo is converted for the printer once per picture version and kept with it. */
export function fetchCatalog(store: CatalogStore, bootstrap: PosClient['bootstrap'], marketId: string, database = lastDatabase(), getLogo = loadLogo): Promise<{ boot: Bootstrap; more: boolean }> {
  const step = (steps.get(store) ?? Promise.resolve()).then(() => catalogStep(store, bootstrap, marketId, database, getLogo))
  steps.set(store, step.catch(() => undefined))
  return step
}

async function catalogStep(store: CatalogStore, bootstrap: PosClient['bootstrap'], marketId: string, database: string | null, getLogo: typeof loadLogo): Promise<{ boot: Bootstrap; more: boolean }> {
  const cached = await store.catalog(marketId)
  const since = cached?.synced_at
  const after = cached?.next ?? undefined
  const limit = cached ? CATALOG_PAGE : INITIAL_CATALOG_PAGE
  const fresh = await bootstrap(marketId, since, { after, limit })
  if (fresh.database && storeName(fresh.database) !== storeName(database)) throw new OtherDatabase(fresh.database)
  const b = mergeCatalog(cached && (since || after) ? cached : { ...fresh, products: [] }, fresh)
  const syncedAt = after ? cached?.pending_synced_at : fresh.synced_at
  if (fresh.next) { b.synced_at = since; b.pending_synced_at = syncedAt } else b.synced_at = syncedAt
  const id = b.company.logo_id
  const key = id ? `${id}@${b.company.logo_version ?? ''}` : ''
  b.logo = !id ? null : cached?.logo?.key === key ? cached.logo : ((await getLogo(id, key)) ?? cached?.logo ?? null)
  await store.saveCatalog(b)
  if (b.database) rememberDatabase(b.database)
  return { boot: b, more: Boolean(fresh.next || after) }
}

export interface PosStore {
  device(): Promise<DeviceState | null>
  saveDevice(d: DeviceState): Promise<void>
  catalog(marketId: string): Promise<Bootstrap | null>
  saveCatalog(b: Bootstrap): Promise<void>
  /** `clearCardSale` drops the stored card sale in the same transaction as the ticket.
   *  A cancel draft throws AlreadyCancelled when a cancel of the same ref is already stored;
   *  a draft for a session marked closing (or closed) throws SessionClosing. */
  issueTicket(draft: TicketDraft, opts?: { clearCardSale?: boolean }): Promise<WireTicket>
  logEvent(kind: string, payload: object): Promise<WireEvent>
  /** Removes one card from the card sale and logs `card_discarded` in one transaction; false when it was already gone. */
  discardCard(id: string, amount: number): Promise<boolean>
  /** Logs a `reprint` event and bumps the persisted duplicate count of `ref` in one transaction; returns the new count. */
  reprint(ref: string): Promise<number>
  /** Queued and history tickets, newest first; of one session when given. */
  tickets(sessionId?: string): Promise<WireTicket[]>
  /** Local sessions, newest first. */
  sessions(): Promise<LocalSession[]>
  pending(): Promise<{ sessions: SessionDraft[]; events: WireEvent[]; tickets: WireTicket[] }>
  markSynced(lastNumber: number, lastEventSeq: number, sessionIds: string[]): Promise<void>
  /** Forgets the device. Refused while anything is unsynced or a session is open, except with `orphaned`
   *  (the database no longer knows the device, so nothing can ever sync): then only a sale or card payment refuses,
   *  and unsynced sessions and events are dropped with it. */
  resetDevice(opts?: { orphaned?: boolean }): Promise<void>
  cardSale(): Promise<CardSale | null>
  saveCardSale(s: CardSale | null): Promise<void>
  printer(): Promise<SavedPrinter | null>
  savePrinter(p: SavedPrinter | null): Promise<void>
  openSession(s: SessionDraft): Promise<void>
  currentSession(): Promise<SessionDraft | null>
  /** Closes the current session; clears its `closing` mark. */
  closeSession(closedAt: string, z?: ZReport): Promise<void>
  markClosing(sessionId: string, on: boolean): Promise<void>
}

type StoreName = 'meta' | 'catalog' | 'tickets' | 'events' | 'sessions' | 'history'

const req = <T>(r: IDBRequest<T>): Promise<T> => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error) })
const done = (t: IDBTransaction): Promise<void> => new Promise((ok, ko) => { t.oncomplete = () => ok(); t.onerror = () => ko(t.error); t.onabort = () => ko(t.error) })

const LAST_DB = 'eerp-pos-database'
const LEGACY_OWNER = 'eerp-pos-legacy-database'

/** The database the till last reached online (null before the first bootstrap). */
export const lastDatabase = (): string | null => globalThis.localStorage?.getItem(LAST_DB) ?? null
export const rememberDatabase = (database: string): void => globalThis.localStorage?.setItem(LAST_DB, database)

/** One IndexedDB per EERP database, so a session or device of one never shows up in another.
 *  The store from before this split ('eerp-pos') belongs to the first database the till reaches. */
export function storeName(database: string | null): string {
  if (!database) return 'eerp-pos'
  const ls = globalThis.localStorage
  let owner = ls?.getItem(LEGACY_OWNER) ?? null
  if (!owner && ls) { owner = database; ls.setItem(LEGACY_OWNER, database) }
  return owner === database ? 'eerp-pos' : `eerp-pos:${database}`
}

export function openPosStore(database: string | null = null): Promise<PosStore> {
  const open = indexedDB.open(storeName(database), 2)
  open.onupgradeneeded = (ev) => {
    const db = open.result
    if (ev.oldVersion < 1) {
      db.createObjectStore('meta')
      db.createObjectStore('catalog')
      db.createObjectStore('tickets', { keyPath: 'number' })
      db.createObjectStore('events', { keyPath: 'seq' })
      db.createObjectStore('sessions', { keyPath: 'id' })
    }
    if (ev.oldVersion < 2) db.createObjectStore('history', { keyPath: 'number' })
  }
  return req(open).then(async (db) => { await migrateLegacyCard(db); await pruneHistory(db); return makeStore(db) })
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

async function pruneHistory(db: IDBDatabase): Promise<void> {
  const cutoff = Date.now() - HISTORY_DAYS * 86_400_000
  const t = db.transaction(['history'], 'readwrite')
  const h = t.objectStore('history')
  for (const tk of await req<WireTicket[]>(h.getAll())) if (Date.parse(tk.issued_at) < cutoff) h.delete(tk.number)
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
  // `check` runs inside the same transaction, before the record is written; false aborts it (append returns null).
  async function append<T>(build: (d: DeviceState) => Promise<{ record: T; head: Partial<DeviceState>; store: 'tickets' | 'events' }>, check?: (t: IDBTransaction) => Promise<boolean>): Promise<T | null> {
    for (;;) {
      const d = await get<DeviceState>('meta', 'device')
      if (!d) throw new Error('device not registered')
      const { record, head, store } = await build(d)
      const t = tx(['meta', 'tickets', 'events', 'history', 'sessions'], 'readwrite')
      const cur = await req<DeviceState | undefined>(t.objectStore('meta').get('device'))
      if (!cur) { t.abort(); await done(t).catch(() => undefined); throw new Error('device not registered') }
      if (cur.lastNumber !== d.lastNumber || cur.lastEventSeq !== d.lastEventSeq) { t.abort(); await done(t).catch(() => undefined); continue }
      if (check && !(await check(t))) { t.abort(); await done(t).catch(() => undefined); return null }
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

  const ticketsOf = async (sessionId?: string) => {
    const t = tx(['tickets', 'history'])
    const [q, h] = await Promise.all([req<WireTicket[]>(t.objectStore('tickets').getAll()), req<WireTicket[]>(t.objectStore('history').getAll())])
    return [...q, ...h].filter((x) => sessionId === undefined || x.session_id === sessionId).sort((a, b) => b.number - a.number)
  }

  return {
    async device() { return (await get<DeviceState>('meta', 'device')) ?? null },
    async saveDevice(d) { const t = tx(['meta'], 'readwrite'); t.objectStore('meta').put(d, 'device'); await done(t) },
    async catalog(id) { return (await get<Bootstrap>('catalog', id)) ?? null },
    async saveCatalog(b) { const t = tx(['catalog'], 'readwrite'); t.objectStore('catalog').put(b, b.market.id); await done(t) },

    issueTicket: (draft, opts) => serial(async () => {
      let refusal: Error = new AlreadyCancelled(draft.cancels_ref ?? '')
      const r = await append(async (d) => {
      const number = d.lastNumber + 1
      const t: WireTicket = { ...draft, device_code: d.code, number, prev_hash: d.lastHash, grand_total: d.grandTotal + draft.total_ttc, hash: '', signature: '' }
      t.hash = await chainHash(canonicalTicket(t), t.prev_hash)
      t.signature = await signHash(d.key.privateKey, t.hash)
      return { record: t, store: 'tickets' as const, head: { lastNumber: number, lastHash: t.hash, grandTotal: t.grand_total } }
    }, async (t) => {
      const ss = await req<StoredSession | undefined>(t.objectStore('sessions').get(draft.session_id))
      if (ss?.closing || ss?.closed_at) { refusal = new SessionClosing(); return false } // also across tabs
      if (draft.kind === 'cancel') {
        const [q, h] = await Promise.all([req<WireTicket[]>(t.objectStore('tickets').getAll()), req<WireTicket[]>(t.objectStore('history').getAll())])
        if ([...q, ...h].some((x) => x.kind === 'cancel' && x.cancels_ref === draft.cancels_ref)) return false
      }
      if (opts?.clearCardSale) t.objectStore('meta').delete('cardSale')
      return true
    })
    if (!r) throw refusal
    return r }),

    logEvent: (kind, payload) => serial(() => append(async (d) => {
      const e = await buildEvent(d, kind, payload)
      return { record: e, store: 'events' as const, head: { lastEventSeq: e.seq, lastEventHash: e.hash } }
    })) as Promise<WireEvent>,

    discardCard: (id, amount) => serial(async () => (await append(async (d) => {
      const e = await buildEvent(d, 'card_discarded', { id, amount })
      return { record: e, store: 'events' as const, head: { lastEventSeq: e.seq, lastEventHash: e.hash } }
    }, async (t) => {
      const meta = t.objectStore('meta')
      const sale = await req<CardSale | undefined>(meta.get('cardSale'))
      if (!sale?.cards.some((c) => c.id === id)) return false // already discarded: never log twice
      const cards = sale.cards.filter((c) => c.id !== id)
      if (cards.length) meta.put({ ...sale, cards }, 'cardSale'); else meta.delete('cardSale')
      return true
    })) !== null),

    reprint: (ref) => serial(async () => {
      const prev = (await get<Record<string, number>>('meta', 'reprints'))?.[ref] ?? 0
      const e = await append(async (d) => {
        const ev = await buildEvent(d, 'reprint', { ref, duplicate: prev + 1 })
        return { record: ev, store: 'events' as const, head: { lastEventSeq: ev.seq, lastEventHash: ev.hash } }
      }, async (t) => {
        const meta = t.objectStore('meta')
        const all = (await req<Record<string, number> | undefined>(meta.get('reprints'))) ?? {}
        if ((all[ref] ?? 0) !== prev) return false // another tab reprinted meanwhile
        meta.put({ ...all, [ref]: prev + 1 }, 'reprints')
        return true
      })
      if (!e) throw new Error('the reprint count moved, try again')
      return prev + 1
    }),

    tickets: ticketsOf,
    async sessions() { return (await all<StoredSession>('sessions')).sort((a, b) => b.opened_at.localeCompare(a.opened_at)) },

    pending,

    async markSynced(lastNumber, lastEventSeq, sessionIds) {
      const t = tx(['tickets', 'events', 'sessions', 'history'], 'readwrite')
      const synced = await req<WireTicket[]>(t.objectStore('tickets').getAll(IDBKeyRange.upperBound(lastNumber)))
      for (const tk of synced) t.objectStore('history').put(tk) // kept for reprints and cancels offline
      t.objectStore('tickets').delete(IDBKeyRange.upperBound(lastNumber))
      t.objectStore('events').delete(IDBKeyRange.upperBound(lastEventSeq))
      const ss = t.objectStore('sessions')
      for (const s of await req<StoredSession[]>(ss.getAll())) if (!s.synced && sessionIds.includes(s.id)) ss.put({ ...s, synced: true })
      await done(t)
    },

    resetDevice: (opts) => serial(async () => {
      const t = tx(['meta', 'tickets', 'events', 'sessions', 'history'], 'readwrite')
      const [tickets, events, card, sessions] = await Promise.all([
        req(t.objectStore('tickets').count()), req(t.objectStore('events').count()),
        req(t.objectStore('meta').get('cardSale')), req<StoredSession[]>(t.objectStore('sessions').getAll()),
      ])
      const legacy = await req(t.objectStore('meta').get('pendingCard'))
      const refusal = opts?.orphaned ? (tickets || card || legacy ? new UnsyncedError() : null)
        : tickets || events || card || legacy || sessions.some((x) => !x.synced) ? new UnsyncedError()
          : sessions.some((x) => !x.closed_at) ? new SessionOpenError() : null
      if (refusal) { t.abort(); await done(t).catch(() => undefined); throw refusal }
      t.objectStore('meta').clear()
      t.objectStore('sessions').clear()
      t.objectStore('events').clear() // empty unless orphaned
      t.objectStore('history').clear() // all synced; a new device numbers from 1 again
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
    async markClosing(id, on) {
      const t = tx(['sessions'], 'readwrite')
      const s = await req<StoredSession | undefined>(t.objectStore('sessions').get(id))
      if (s) t.objectStore('sessions').put({ ...s, closing: on })
      await done(t)
    },
    async closeSession(closedAt, z) {
      const id = await get<string>('meta', 'currentSession')
      const s = id ? await get<StoredSession>('sessions', id) : undefined
      if (!s) return
      const t = tx(['meta', 'sessions'], 'readwrite')
      t.objectStore('sessions').put({ ...s, closed_at: closedAt, closing: false, ...(z ? { z } : {}) })
      t.objectStore('meta').delete('currentSession')
      await done(t)
    },
  }
}
