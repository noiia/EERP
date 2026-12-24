import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateDeviceKey, genesis, type WireTicket } from './chain'
import { cancelTicket, closeSession, NeedsConnection, NotSynced, PosRefusal, PreviousSessionOpen, openSession, printLines, reprint, uuidv7 } from './session'
import { AlreadyCancelled, openPosStore, type PosStore, type TicketDraft } from './store'
import { PosApiError, SessionClosing, type ZReport } from './types'

const printLinesHtml = vi.fn()
const reconnectPrinter = vi.fn()
vi.mock('./printer/ticket', async (orig) => ({ ...(await orig<typeof import('./printer/ticket')>()), printLinesHtml: (...a: unknown[]) => printLinesHtml(...a) }))
vi.mock('./printer/transports', () => ({ reconnectPrinter: (...a: unknown[]) => reconnectPrinter(...a) }))

const SESSION = '11111111-1111-4111-8111-111111111111'
const sale = (over: Partial<TicketDraft> = {}): TicketDraft => ({
  session_id: SESSION, market_id: 'm', kind: 'sale', cancels_ref: null, issued_at: new Date().toISOString(),
  lines: [{ product_id: 'p', variant_id: null, name: 'Miel', quantity: 2, unit_ttc: 800, total_ttc: 1600, tax: 84, rate_bp: 550 }],
  payments: [{ method: 'cash', amount: 1000, card_payment_id: null }, { method: 'card', amount: 600, card_payment_id: 'c1' }, { method: 'cash', amount: 500, card_payment_id: null }],
  total_ttc: 1600, total_tax: 84, change: 500, ...over,
})
const z: ZReport = { session_id: SESSION, device_code: 'T01', opened_at: 'x', closed_at: '2026-11-28T18:00:00Z', tickets: 1, total_ttc: 1600, by_rate: [], by_method: [], cancels: 0, expected_cash: 1000, closing_count: 1000, difference: 0, grand_total: 1600 }

let s: PosStore
beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  s = await openPosStore()
  const g = await genesis('dev')
  await s.saveDevice({ id: 'dev', code: 'T01', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 })
  printLinesHtml.mockReset(); reconnectPrinter.mockReset()
})
const events = async () => (await s.pending()).events.map((e) => [e.kind, JSON.parse(e.payload)])

it('uuidv7 carries the time, the version and the variant', () => {
  expect(uuidv7(0x0123456789ab)).toMatch(/^01234567-89ab-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

describe('openSession', () => {
  it('opens a session with its float and logs session_open', async () => {
    const o = await openSession(s, 'm', 2000)
    expect(o).toMatchObject({ market_id: 'm', opening_float: 2000 })
    expect((await s.currentSession())!.id).toBe(o.id)
    await vi.waitFor(async () => expect(await events()).toEqual([['session_open', { session: o.id, float: 2000 }]]))
    expect((await openSession(s, 'm', 0)).id).toBe(o.id) // today's session is reused
  })
  it("refuses while yesterday's session is open", async () => {
    await s.openSession({ id: 'y', market_id: 'm', opened_at: new Date(Date.now() - 86_400_000).toISOString(), opening_float: 0 })
    await expect(openSession(s, 'm', 0)).rejects.toBeInstanceOf(PreviousSessionOpen)
  })
  it("refuses another market's session", async () => {
    await s.openSession({ id: 'o', market_id: 'other', opened_at: new Date().toISOString(), opening_float: 0 })
    await expect(openSession(s, 'm', 0)).rejects.toMatchObject({ code: 'OTHER_MARKET_SESSION' })
  })
})

describe('closeSession', () => {
  const api = () => ({ sync: vi.fn().mockResolvedValue({ last_number: 0, last_event_seq: 0 }), closeSession: vi.fn().mockResolvedValue(z) })
  beforeEach(async () => { await s.openSession({ id: SESSION, market_id: 'm', opened_at: new Date().toISOString(), opening_float: 0 }) })

  it('throws NeedsConnection offline', async () => {
    const a = api(); a.sync.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toBeInstanceOf(NeedsConnection)
    expect(a.closeSession).not.toHaveBeenCalled()
  })
  it('refuses on a device unknown to the database', async () => {
    const a = api(); a.sync.mockRejectedValue(new PosApiError('gone', 404, 'DEVICE_UNKNOWN'))
    const e = await closeSession(s, a, 1000, 'EUR').catch((x: unknown) => x)
    expect(e).toMatchObject({ code: 'DEVICE_UNKNOWN' })
    expect(a.closeSession).not.toHaveBeenCalled()
  })
  it('refuses while something is still queued', async () => {
    await s.issueTicket(sale())
    const a = api() // the server answers without taking the ticket
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toBeInstanceOf(NotSynced)
  })
  it('maps 409 NOT_SYNCED', async () => {
    const a = api()
    a.sync.mockImplementation(async () => { await s.markSynced(0, 0, [SESSION]); return { last_number: 0, last_event_seq: 0 } })
    a.closeSession.mockRejectedValue(new PosApiError('x', 409, 'NOT_SYNCED'))
    const e = await closeSession(s, a, 1000, 'EUR').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(NotSynced)
    expect((e as Error).message).toBe('Some sales are not sent yet — try again')
  })
  it('closes locally on ALREADY_CLOSED', async () => {
    const a = api()
    a.sync.mockImplementation(async () => { await s.markSynced(0, 0, [SESSION]); return { last_number: 0, last_event_seq: 0 } })
    a.closeSession.mockRejectedValue(new PosApiError('x', 409, 'ALREADY_CLOSED'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toMatchObject({ code: 'ALREADY_CLOSED' })
    expect(await s.currentSession()).toBeNull()
  })
  it('closes, keeps the Z on the session, logs session_close and prints the Z', async () => {
    await s.issueTicket(sale())
    const a = api()
    a.sync.mockImplementation(async () => { await s.markSynced(1, 0, [SESSION]); return { last_number: 1, last_event_seq: 0 } })
    expect(await closeSession(s, a, 1000, 'EUR')).toEqual(z)
    expect(a.closeSession).toHaveBeenCalledWith(SESSION, { last_number: 1, closing_count: 1000 })
    expect(await s.currentSession()).toBeNull()
    expect((await s.sessions())[0]).toMatchObject({ id: SESSION, closed_at: z.closed_at, z })
    await vi.waitFor(async () => expect(await events()).toEqual([['session_close', { session: SESSION, total_ttc: 1600, expected_cash: 1000, closing_count: 1000 }]]))
    expect(printLinesHtml).toHaveBeenCalledWith(expect.arrayContaining(['Z - CLÔTURE DE SESSION']))
  })
  const synced = (a: ReturnType<typeof api>) => a.sync.mockImplementation(async () => { const n = (await s.device())!.lastNumber; await s.markSynced(n, 0, [SESSION]); return { last_number: n, last_event_seq: 0 } })

  it('a lost answer leaves the session closing: no sale, no cancel, no reopen; a retry with ALREADY_CLOSED closes it', async () => {
    const tk = await s.issueTicket(sale())
    const a = api(); synced(a)
    a.closeSession.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toBeInstanceOf(NeedsConnection)
    expect((await s.currentSession())!.closing).toBe(true)
    await expect(s.issueTicket(sale())).rejects.toBeInstanceOf(SessionClosing)
    await expect(cancelTicket(s, tk)).rejects.toBeInstanceOf(SessionClosing)
    await expect(openSession(s, 'm', 0)).rejects.toBeInstanceOf(SessionClosing)
    a.closeSession.mockRejectedValue(new PosApiError('x', 503, undefined))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toBeInstanceOf(NeedsConnection) // still unknown
    expect((await s.currentSession())!.closing).toBe(true)
    a.closeSession.mockRejectedValue(new PosApiError('expired', 401, 'UNAUTHENTICATED'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toMatchObject({ status: 401 }) // a refused retry proves nothing
    expect((await s.currentSession())!.closing).toBe(true)
    await expect(s.issueTicket(sale())).rejects.toBeInstanceOf(SessionClosing)
    a.closeSession.mockRejectedValue(new PosApiError('x', 409, 'ALREADY_CLOSED'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toMatchObject({ code: 'ALREADY_CLOSED' })
    expect(await s.currentSession()).toBeNull()
  })
  it('NOT_SYNCED and other 4xx clear the closing mark', async () => {
    const a = api(); synced(a)
    a.closeSession.mockRejectedValue(new PosApiError('x', 409, 'NOT_SYNCED'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toBeInstanceOf(NotSynced)
    expect((await s.currentSession())!.closing).toBe(false)
    await s.issueTicket(sale()) // selling goes on
    a.closeSession.mockRejectedValue(new PosApiError('nope', 422, 'VALIDATION_ERROR'))
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toMatchObject({ status: 422 })
    expect((await s.currentSession())!.closing).toBe(false)
  })
  it('a ticket slipped in between the sync and the mark unmarks and reports NOT_SYNCED', async () => {
    const a = api(); synced(a)
    const mark = s.markClosing.bind(s)
    s.markClosing = async (id, on) => { if (on) await s.issueTicket(sale()); await mark(id, on) } // another tab sells just before the mark
    await expect(closeSession(s, a, 1000, 'EUR')).rejects.toBeInstanceOf(NotSynced)
    expect((await s.currentSession())!.closing).toBe(false)
    expect(a.closeSession).not.toHaveBeenCalled()
  })
  it('without a session refuses', async () => {
    await s.closeSession('z')
    await expect(closeSession(s, api(), 0, 'EUR')).rejects.toMatchObject({ code: 'NO_SESSION' })
  })
})

describe('cancelTicket', () => {
  let original: WireTicket
  beforeEach(async () => {
    await s.openSession({ id: SESSION, market_id: 'm', opened_at: new Date().toISOString(), opening_float: 0 })
    original = await s.issueTicket(sale())
  })
  it('negates lines, totals and payments, sets cancels_ref, never a card id', async () => {
    const c = await cancelTicket(s, original)
    expect(c).toMatchObject({ kind: 'cancel', cancels_ref: 'T01-000001', total_ttc: -1600, total_tax: -84, change: 0, session_id: SESSION, number: 2 })
    expect(c.lines[0]).toMatchObject({ quantity: -2, unit_ttc: 800, total_ttc: -1600, tax: -84 })
    expect(c.payments).toEqual([{ method: 'cash', amount: -1000, card_payment_id: null }, { method: 'card', amount: -600, card_payment_id: null }])
    expect(c.payments.reduce((a, p) => a + p.amount, 0)).toBe(c.total_ttc)
    await vi.waitFor(async () => expect(await events()).toEqual([['cancel', { ref: 'T01-000002', cancels: 'T01-000001' }]]))
  })
  it('refuses a double cancel, also once synced into history', async () => {
    await cancelTicket(s, original)
    await expect(cancelTicket(s, original)).rejects.toBeInstanceOf(AlreadyCancelled)
    await s.markSynced(2, 0, [SESSION])
    await expect(cancelTicket(s, original)).rejects.toBeInstanceOf(AlreadyCancelled)
  })
  it('refuses cancelling a cancel, or with no session open', async () => {
    const c = await cancelTicket(s, original)
    await expect(cancelTicket(s, c)).rejects.toMatchObject({ code: 'CANCEL_OF_CANCEL' })
    const other = await s.issueTicket(sale())
    await s.closeSession('z')
    await expect(cancelTicket(s, other)).rejects.toBeInstanceOf(PosRefusal)
    await expect(s.issueTicket(sale())).rejects.toBeInstanceOf(SessionClosing) // closed: nothing more goes into it
  })
})

describe('reprint', () => {
  it('counts 1, then 2, and persists across a reopen', async () => {
    const tk = await s.issueTicket(sale())
    expect(await reprint(s, tk)).toBe(1)
    expect(await reprint(s, tk)).toBe(2)
    const again = await openPosStore()
    expect(await reprint(again, tk)).toBe(3)
    expect((await again.pending()).events.map((e) => JSON.parse(e.payload))).toEqual([1, 2, 3].map((n) => ({ ref: 'T01-000001', duplicate: n })))
  })
})

describe('printLines', () => {
  it('writes ESC/POS to the saved printer, else falls back to HTML', async () => {
    const write = vi.fn()
    reconnectPrinter.mockResolvedValue({ write })
    await s.savePrinter({ kind: 'usb' })
    await printLines(s, ['a'])
    expect(write).toHaveBeenCalled()
    reconnectPrinter.mockRejectedValue(new Error('gone'))
    await printLines(s, ['a'])
    expect(printLinesHtml).toHaveBeenCalledWith(['a'])
  })
})
