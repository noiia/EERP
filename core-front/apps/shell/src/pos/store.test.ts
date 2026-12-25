import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { canonicalEvent, canonicalTicket, chainHash, generateDeviceKey, genesis, type WireEvent } from './chain'
import { CATALOG_PAGE, fetchCatalog, INITIAL_CATALOG_PAGE, lastDatabase, mergeCatalog, openPosStore, OtherDatabase, rememberDatabase, storeName, SessionOpenError, UnsyncedError, type PosStore, type TicketDraft } from './store'
import type { Bootstrap, CardSale } from './types'

const draft = (total: number): TicketDraft => ({ session_id: 's', market_id: 'm', kind: 'sale', cancels_ref: null, issued_at: '2026-01-01T00:00:00Z', lines: [], payments: [], total_ttc: total, total_tax: 0, change: 0 })

const sale: CardSale = { marketId: 'm', marketName: 'M', basket: [], cards: [{ id: 'c1', amount: 100, status: 'pending' }] }

async function fresh(): Promise<PosStore> {
  globalThis.indexedDB = new IDBFactory()
  const s = await openPosStore()
  const g = await genesis('dev')
  await s.saveDevice({ id: 'dev', code: 'T01', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 })
  return s
}

describe('PosStore', () => {
  let s: PosStore
  beforeEach(async () => { s = await fresh() })

  it('numbers tickets 1..3 on a valid chain', async () => {
    const g = await genesis('dev')
    let prev = g
    let grand = 0
    for (let n = 1; n <= 3; n++) {
      const t = await s.issueTicket(draft(100))
      grand += 100
      expect(t.number).toBe(n)
      expect(t.prev_hash).toBe(prev)
      expect(t.grand_total).toBe(grand)
      expect(t.hash).toBe(await chainHash(canonicalTicket(t), prev))
      prev = t.hash
    }
    expect((await s.device())!.lastNumber).toBe(3)
  })

  it('never reuses a number under concurrency', async () => {
    const ts = await Promise.all([1, 2, 3, 4, 5].map(() => s.issueTicket(draft(1))))
    expect(ts.map((t) => t.number).sort()).toEqual([1, 2, 3, 4, 5])
    expect((await s.pending()).tickets).toHaveLength(5)
  })

  it('chains events separately', async () => {
    await s.issueTicket(draft(1))
    const e1 = await s.logEvent('open', { a: 1 })
    const e2: WireEvent = await s.logEvent('close', {})
    expect([e1.seq, e2.seq]).toEqual([1, 2])
    expect(e1.prev_hash).toBe(await genesis('dev'))
    expect(e2.hash).toBe(await chainHash(canonicalEvent(e2), e1.hash))
  })

  it('fails without a device', async () => {
    await s.resetDevice()
    await expect(s.issueTicket(draft(1))).rejects.toThrow('device')
  })

  it('markSynced drops queued rows and sessions', async () => {
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 })
    await s.issueTicket(draft(1)); await s.issueTicket(draft(1)); await s.logEvent('k', {})
    expect((await s.pending()).sessions).toHaveLength(1)
    await s.markSynced(1, 1, ['a'])
    const p = await s.pending()
    expect(p.tickets.map((t) => t.number)).toEqual([2])
    expect(p.events).toHaveLength(0)
    expect(p.sessions).toHaveLength(0)
  })

  it('markSynced moves tickets to history; tickets() lists queued + history newest first, per session', async () => {
    await s.issueTicket(draft(1)); await s.issueTicket({ ...draft(2), session_id: 'other' }); await s.issueTicket(draft(3))
    await s.markSynced(2, 0, [])
    expect((await s.pending()).tickets.map((t) => t.number)).toEqual([3])
    expect((await s.tickets('s')).map((t) => t.number)).toEqual([3, 1])
    expect((await s.tickets()).map((t) => t.number)).toEqual([3, 2, 1])
  })

  it('prunes history older than 60 days on open', async () => {
    await s.issueTicket({ ...draft(1), issued_at: new Date(Date.now() - 61 * 86_400_000).toISOString() })
    await s.issueTicket({ ...draft(1), issued_at: new Date().toISOString() })
    await s.markSynced(2, 0, [])
    const again = await openPosStore()
    expect((await again.tickets()).map((t) => t.number)).toEqual([2])
  })

  it('sessions() lists local sessions newest first, with their Z', async () => {
    await s.openSession({ id: 'a', market_id: 'm', opened_at: '2026-01-01T08:00:00Z', opening_float: 0 })
    await s.closeSession('2026-01-01T18:00:00Z', { total_ttc: 5 } as never)
    await s.openSession({ id: 'b', market_id: 'm', opened_at: '2026-01-02T08:00:00Z', opening_float: 0 })
    expect((await s.sessions()).map((x) => [x.id, x.z?.total_ttc])).toEqual([['b', undefined], ['a', 5]])
    expect((await s.pending()).sessions[1]).not.toHaveProperty('z')
  })

  it('resetDevice refuses while unsynced, then clears', async () => {
    await s.issueTicket(draft(1))
    await expect(s.resetDevice()).rejects.toBeInstanceOf(UnsyncedError)
    await s.markSynced(1, 0, [])
    await s.resetDevice()
    expect(await s.device()).toBeNull()
  })

  it('resetDevice refuses with a pending card or unsynced session', async () => {
    await s.saveCardSale(sale)
    await expect(s.resetDevice()).rejects.toBeInstanceOf(UnsyncedError)
    await s.saveCardSale(null)
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 })
    await expect(s.resetDevice()).rejects.toBeInstanceOf(UnsyncedError)
  })

  it('resetDevice({ orphaned }) drops an open unsynced session and its events, never a sale', async () => {
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 })
    await s.logEvent('session_open', { session: 'a' })
    await s.saveCardSale(sale)
    await expect(s.resetDevice({ orphaned: true })).rejects.toBeInstanceOf(UnsyncedError)
    await s.saveCardSale(null)
    await s.issueTicket(draft(1))
    await expect(s.resetDevice({ orphaned: true })).rejects.toBeInstanceOf(UnsyncedError)
    expect(await s.device()).not.toBeNull()
  })

  it('resetDevice({ orphaned }) clears a device with only a session and events', async () => {
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 })
    await s.logEvent('session_open', { session: 'a' })
    await s.resetDevice({ orphaned: true })
    expect(await s.device()).toBeNull()
    expect(await s.currentSession()).toBeNull()
    const p = await s.pending()
    expect(p.sessions.length + p.events.length).toBe(0)
  })

  it('resetDevice refuses while a synced session is still open', async () => {
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 })
    await s.markSynced(0, 0, ['a'])
    await expect(s.resetDevice()).rejects.toBeInstanceOf(SessionOpenError)
    await s.closeSession('y')
    await s.resetDevice()
    expect(await s.device()).toBeNull()
  })

  it('issueTicket can drop the card sale in the same transaction', async () => {
    await s.saveCardSale(sale)
    await s.issueTicket(draft(100))
    expect(await s.cardSale()).toEqual(sale)
    await s.issueTicket(draft(100), { clearCardSale: true })
    expect(await s.cardSale()).toBeNull()
  })

  it('discardCard drops the card and logs it in one transaction, never twice', async () => {
    await s.saveCardSale({ ...sale, cards: [{ id: 'c1', amount: 100, status: 'successful' }, { id: 'c2', amount: 50, status: 'successful' }] })
    expect(await s.discardCard('c1', 100)).toBe(true)
    expect((await s.cardSale())!.cards.map((c) => c.id)).toEqual(['c2'])
    expect(await s.discardCard('c1', 100)).toBe(false)
    expect(await s.discardCard('c2', 50)).toBe(true)
    expect(await s.cardSale()).toBeNull()
    expect((await s.pending()).events.map((e) => [e.kind, JSON.parse(e.payload)])).toEqual([['card_discarded', { id: 'c1', amount: 100 }], ['card_discarded', { id: 'c2', amount: 50 }]])
  })

  it('turns a legacy bare pendingCard into a card sale of an unknown market, and resetDevice refuses the legacy key', async () => {
    const raw = async (fn: (meta: IDBObjectStore) => void) => {
      const db = await new Promise<IDBDatabase>((ok, ko) => { const r = indexedDB.open('eerp-pos', 2); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error) })
      const t = db.transaction(['meta'], 'readwrite'); fn(t.objectStore('meta'))
      await new Promise((ok) => { t.oncomplete = ok }); db.close()
    }
    await raw((m) => m.put('old', 'pendingCard'))
    await expect(s.resetDevice()).rejects.toBeInstanceOf(UnsyncedError)
    const s2 = await openPosStore()
    expect(await s2.cardSale()).toEqual({ marketId: '', marketName: '', basket: [], cards: [{ id: 'old', amount: 0, status: 'pending' }] })
    await s2.saveCardSale(null)
    await s2.resetDevice() // legacy key gone
  })

  it('markSynced only marks the sessions named', async () => {
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 0 })
    await s.openSession({ id: 'b', market_id: 'm', opened_at: 'y', opening_float: 0 })
    await s.markSynced(0, 0, ['a'])
    expect((await s.pending()).sessions.map((x) => x.id)).toEqual(['b'])
  })

  it('stores catalog, pending card and sessions', async () => {
    const b = { market: { id: 'm1' } } as Bootstrap
    expect(await s.catalog('m1')).toBeNull()
    await s.saveCatalog(b)
    expect((await s.catalog('m1'))!.market.id).toBe('m1')
    expect(await s.cardSale()).toBeNull()
    await s.saveCardSale(sale); expect(await s.cardSale()).toEqual(sale)
    await s.saveCardSale(null); expect(await s.cardSale()).toBeNull()
    expect(await s.printer()).toBeNull()
    await s.savePrinter({ kind: 'usb', usbVendorId: 1, usbProductId: 2 }); expect(await s.printer()).toEqual({ kind: 'usb', usbVendorId: 1, usbProductId: 2 })
    await s.savePrinter(null); expect(await s.printer()).toBeNull()
    expect(await s.currentSession()).toBeNull()
    await s.closeSession('z')
    await s.openSession({ id: 'a', market_id: 'm', opened_at: 'x', opening_float: 5 })
    expect((await s.currentSession())!.id).toBe('a')
    await s.closeSession('z')
    expect(await s.currentSession()).toBeNull()
  })

  it('downloads the whole catalog once, then only the changes', async () => {
    const p = (id: string, name: string) => ({ id, name }) as Bootstrap['products'][number]
    const bootstrap = vi.fn(async (_m: string, since?: string): Promise<Bootstrap> => since
      ? ({ market: { id: 'm1', name: 'new' }, company: {}, products: [p('b', 'Beta 2'), p('d', 'Delta')], removed: ['c'], synced_at: 't2' }) as unknown as Bootstrap
      : ({ market: { id: 'm1', name: 'old' }, company: {}, products: [p('a', 'Alpha'), p('b', 'Beta'), p('c', 'Gamma')], synced_at: 't1' }) as unknown as Bootstrap)
    expect((await fetchCatalog(s, bootstrap, 'm1')).more).toBe(false)
    expect(bootstrap).toHaveBeenLastCalledWith('m1', undefined, { after: undefined, limit: INITIAL_CATALOG_PAGE })
    const { boot: next, more } = await fetchCatalog(s, bootstrap, 'm1')
    expect(bootstrap).toHaveBeenLastCalledWith('m1', 't1', { after: undefined, limit: CATALOG_PAGE })
    expect(more).toBe(false)
    expect(await s.catalog('m1')).toEqual(next)
    expect(next.products.map((x) => x.name)).toEqual(['Alpha', 'Beta 2', 'Delta'])
    expect(next).toMatchObject({ market: { name: 'new' }, synced_at: 't2', removed: [] })
  })

  it('stores each page, resumes an interrupted download at its cursor, then asks what changed meanwhile', async () => {
    const page = (products: string[], next: string | null, synced_at: string) => ({ market: { id: 'm1' }, company: {}, products: products.map((id) => ({ id, name: id })), next, synced_at }) as unknown as Bootstrap
    const bootstrap = vi.fn()
      .mockResolvedValueOnce(page(['a', 'b'], 'b', 't1'))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(page(['c'], null, 't2'))
      .mockResolvedValueOnce(page(['a2'], 'x', 't3')) // a paged change: same protocol from `since`
      .mockResolvedValueOnce(page([], null, 't4'))
      .mockResolvedValueOnce(page([], null, 't5'))
    const asked = () => { const [, since, q] = bootstrap.mock.lastCall!; return [since, q.after] }
    expect((await fetchCatalog(s, bootstrap, 'm1')).more).toBe(true)
    expect(await s.catalog('m1')).toMatchObject({ next: 'b', pending_synced_at: 't1' })
    expect((await s.catalog('m1'))!.synced_at).toBeUndefined()
    await expect(fetchCatalog(s, bootstrap, 'm1')).rejects.toThrow('offline')
    const last = await fetchCatalog(s, bootstrap, 'm1')
    expect(asked()).toEqual([undefined, 'b'])
    expect(last.boot.products.map((p) => p.id)).toEqual(['a', 'b', 'c'])
    expect(last).toMatchObject({ more: true, boot: { synced_at: 't1' } }) // the first page's: nothing changed since is missed
    await fetchCatalog(s, bootstrap, 'm1')
    expect(asked()).toEqual(['t1', undefined])
    expect(await s.catalog('m1')).toMatchObject({ synced_at: 't1', pending_synced_at: 't3', next: 'x' })
    expect((await fetchCatalog(s, bootstrap, 'm1')).boot.synced_at).toBe('t3')
    expect(asked()).toEqual(['t1', 'x'])
    expect(await fetchCatalog(s, bootstrap, 'm1')).toMatchObject({ more: false, boot: { synced_at: 't5' } })
  })

  it('requests INITIAL_CATALOG_PAGE on cold start and CATALOG_PAGE on continuation pages', async () => {
    const page = (products: string[], next: string | null, synced_at: string) => ({ market: { id: 'm1' }, company: {}, products: products.map((id) => ({ id, name: id })), next, synced_at }) as unknown as Bootstrap
    const bootstrap = vi.fn()
      .mockResolvedValueOnce(page(['a'], 'a', 't1'))
      .mockResolvedValueOnce(page(['b'], null, 't2'))
    expect(INITIAL_CATALOG_PAGE).toBe(200)
    expect(CATALOG_PAGE).toBe(2000)
    await fetchCatalog(s, bootstrap, 'm1')
    expect(bootstrap).toHaveBeenNthCalledWith(1, 'm1', undefined, { after: undefined, limit: INITIAL_CATALOG_PAGE })
    await fetchCatalog(s, bootstrap, 'm1')
    expect(bootstrap).toHaveBeenNthCalledWith(2, 'm1', undefined, { after: 'a', limit: CATALOG_PAGE })
  })

  it('mergeCatalog keeps the cached products reference on empty deltas and sorts deterministically on changes', () => {
    const p = (id: string, name: string) => ({ id, name }) as Bootstrap['products'][number]
    const cached = { market: { id: 'm1' }, products: [p('p1', 'Alpha')], removed: [] } as unknown as Bootstrap
    const unchanged = mergeCatalog(cached, { market: { id: 'm1' }, products: [], removed: [] } as unknown as Bootstrap)
    expect(unchanged.products).toBe(cached.products)
    expect(unchanged.removed).toEqual([])
    const unchangedNoRemoved = mergeCatalog(cached, { market: { id: 'm1' }, products: [] } as unknown as Bootstrap)
    expect(unchangedNoRemoved.products).toBe(cached.products)
    const removedOnly = mergeCatalog(cached, { market: { id: 'm1' }, products: [], removed: ['p1'] } as unknown as Bootstrap)
    expect(removedOnly.products).toEqual([])
    const changed = mergeCatalog(cached, {
      market: { id: 'm1' },
      products: [p('b', 'Crème'), p('a', 'creme'), p('c', 'Zeste')],
      removed: [],
    } as unknown as Bootstrap)
    expect(changed.products.map((x) => x.id)).toEqual(['p1', 'a', 'b', 'c'])
  })

  it('merges nothing from another database', async () => {
    localStorage.clear()
    storeName('a')
    const bootstrap = async () => ({ market: { id: 'm1' }, company: {}, products: [], database: 'b' }) as unknown as Bootstrap
    await expect(fetchCatalog(s, bootstrap, 'm1', 'a')).rejects.toThrow(OtherDatabase)
    expect(await s.catalog('m1')).toBeNull()
    localStorage.clear()
  })

  it('a catalog stored before synced_at existed is downloaded whole', async () => {
    await s.saveCatalog({ market: { id: 'm1' }, products: [] } as unknown as Bootstrap)
    const bootstrap = vi.fn(async () => ({ market: { id: 'm1' }, company: {}, products: [], synced_at: 't' }) as unknown as Bootstrap)
    await fetchCatalog(s, bootstrap, 'm1')
    expect(bootstrap).toHaveBeenCalledWith('m1', undefined, { after: undefined, limit: CATALOG_PAGE })
    expect(mergeCatalog({ products: [] } as unknown as Bootstrap, { products: [] } as unknown as Bootstrap).removed).toEqual([])
  })

  it('converts the company logo once per picture version and keeps it', async () => {
    const logo = { key: 'L@1', width: 8, height: 1, bits: 'gA==' }
    const getLogo = vi.fn(async (_id: string, key: string) => ({ ...logo, key }))
    let version = '1'
    const bootstrap = async () => ({ market: { id: 'm1' }, company: { logo_id: 'L', logo_version: version }, products: [], synced_at: 't' }) as unknown as Bootstrap
    const logoNow = async (b = bootstrap) => (await fetchCatalog(s, b, 'm1', null, getLogo)).boot.logo
    expect(await logoNow()).toEqual(logo)
    expect(await logoNow()).toEqual(logo)
    expect(getLogo).toHaveBeenCalledTimes(1)
    version = '2'
    expect((await logoNow())?.key).toBe('L@2')
    getLogo.mockResolvedValueOnce(null as never)
    version = '3' // unreadable picture: the logo converted earlier still prints
    expect((await logoNow())?.key).toBe('L@2')
    const none = async () => ({ market: { id: 'm1' }, company: { logo_id: '' }, products: [], synced_at: 't' }) as unknown as Bootstrap
    expect(await logoNow(none)).toBeNull()
  })
})

describe('storeName', () => {
  beforeEach(() => localStorage.clear())
  it('keeps the legacy store for the first database and one store per other database', () => {
    expect(storeName(null)).toBe('eerp-pos')
    expect(storeName('poc')).toBe('eerp-pos')
    expect(storeName('other')).toBe('eerp-pos:other')
    expect(storeName('poc')).toBe('eerp-pos')
    expect(lastDatabase()).toBeNull()
    rememberDatabase('other')
    expect(lastDatabase()).toBe('other')
  })
})
