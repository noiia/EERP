import { ticketRef, type WirePayment, type WireTicket } from './chain'
import type { PosClient } from './client'
import { linesEscPos, printLinesHtml, zReportText } from './printer/ticket'
import { reconnectPrinter } from './printer/transports'
import type { PosStore } from './store'
import { syncOnce } from './sync'
import { PosApiError, PosRefusal, SessionClosing, type SessionDraft, type ZReport } from './types'

export { PosRefusal, SessionClosing }
export class PreviousSessionOpen extends PosRefusal {
  constructor() { super('PREVIOUS_SESSION_OPEN', 'A session from an earlier day is still open: close it in Former collections first') }
}
export class NeedsConnection extends PosRefusal {
  constructor() { super('NEEDS_CONNECTION', 'Closing a session needs a connection') }
}
export class NotSynced extends PosRefusal {
  constructor() { super('NOT_SYNCED', 'Some sales are not sent yet — try again') }
}

const localDay = (d: Date) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()

/** Throws when `cur` can't be collected on for `marketId` today. */
export function checkOpenSession(cur: SessionDraft, marketId: string, now = new Date()): void {
  if (cur.closing) throw new SessionClosing()
  if (localDay(new Date(cur.opened_at)) < localDay(now)) throw new PreviousSessionOpen()
  if (cur.market_id !== marketId) throw new PosRefusal('OTHER_MARKET_SESSION', 'Close the session of the other market first')
}

/** A UUIDv7 like the server's ids: the millisecond, then randomUUID's random bits and variant. */
export function uuidv7(now = Date.now()): string {
  const t = now.toString(16).padStart(12, '0')
  return `${t.slice(0, 8)}-${t.slice(8)}-7${crypto.randomUUID().slice(15)}`
}

/** Today's session of this market: the open one, else a new one with its opening float. */
export async function openSession(store: PosStore, marketId: string, openingFloat: number): Promise<SessionDraft> {
  const cur = await store.currentSession()
  if (cur) { checkOpenSession(cur, marketId); return cur }
  const s: SessionDraft = { id: uuidv7(), market_id: marketId, opened_at: new Date().toISOString(), opening_float: openingFloat }
  await store.openSession(s)
  // Best-effort: the session is open either way, the event only records it.
  store.logEvent('session_open', { session: s.id, float: openingFloat }).catch(() => undefined)
  return s
}

/** ESC/POS to the saved printer; the browser's print dialog when none is saved or it fails. */
export async function printLines(store: Pick<PosStore, 'printer'>, lines: string[]): Promise<void> {
  const saved = await store.printer()
  if (saved) {
    try {
      const tr = await reconnectPrinter(saved)
      if (tr) { await tr.write(linesEscPos(lines)); return }
    } catch { /* fall back to HTML below */ }
  }
  printLinesHtml(lines)
}

/** Sends everything, closes the open session on the server, keeps and prints its Z report.
 *  The session is marked `closing` before the call: if the answer is lost, nothing more is sold into a
 *  session the server may have closed; a retry resolves it (success or ALREADY_CLOSED). */
export async function closeSession(store: PosStore, api: Pick<PosClient, 'sync' | 'closeSession'>, closingCount: number, currency: string): Promise<ZReport> {
  const cur = await store.currentSession()
  if (!cur) throw new PosRefusal('NO_SESSION', 'No session is open')
  const r = await syncOnce(store, api)
  if (r === 'offline') throw new NeedsConnection()
  if (r === 'device_unknown') throw new PosRefusal('DEVICE_UNKNOWN', "This device isn't registered in this database: reset it in Settings")
  if (typeof r === 'object') throw new PosRefusal('CHAIN_ERROR', r.chainError)
  const p = await store.pending()
  if (p.tickets.length || p.sessions.length) throw new NotSynced()
  await store.markClosing(cur.id, true)
  // Another tab may have issued a ticket between the sync and the mark.
  if ((await store.pending()).tickets.length) { await store.markClosing(cur.id, false); throw new NotSynced() }
  const dev = await store.device()
  let z: ZReport
  try {
    z = await api.closeSession(cur.id, { last_number: dev!.lastNumber, closing_count: closingCount })
  } catch (e) {
    if (e instanceof TypeError || (e instanceof PosApiError && [502, 503, 504].includes(e.status))) throw new NeedsConnection() // outcome unknown: stays closing
    if (e instanceof PosApiError && e.code === 'ALREADY_CLOSED') {
      await store.closeSession(new Date().toISOString()) // closed by an earlier attempt: its Z is in the ERP
      throw new PosRefusal('ALREADY_CLOSED', 'This session was already closed: its Z report is in the ERP')
    }
    if (e instanceof PosApiError && e.status >= 400 && e.status < 500) {
      // A first call's refusal means it closed nothing. On a retry the lost first call may have closed it
      // (a 401 next morning proves nothing); only NOT_SYNCED proves it open (Go checks closed first).
      if (e.code === 'NOT_SYNCED' || !cur.closing) await store.markClosing(cur.id, false)
      if (e.code === 'NOT_SYNCED') throw new NotSynced()
    }
    throw e
  }
  await store.closeSession(z.closed_at, z)
  store.logEvent('session_close', { session: cur.id, total_ttc: z.total_ttc, expected_cash: z.expected_cash, closing_count: closingCount }).catch(() => undefined)
  await printLines(store, zReportText(z, currency)).catch(() => undefined) // kept on the session: printable again
  return z
}

/** Payments to give back: per method, the cash net of the change; card refunds go through the SumUp app. */
function refunds(t: WireTicket): WirePayment[] {
  const by = new Map<WirePayment['method'], number>()
  for (const p of t.payments) by.set(p.method, (by.get(p.method) ?? 0) + p.amount)
  by.set('cash', (by.get('cash') ?? 0) - t.change)
  return [...by].filter(([, a]) => a !== 0).map(([method, a]) => ({ method, amount: -a, card_payment_id: null }))
}

/** Cancels a sale with a new, negative ticket in today's open session (the original is never touched). */
export async function cancelTicket(store: PosStore, original: WireTicket): Promise<WireTicket> {
  const ref = ticketRef(original.device_code, original.number)
  if (original.kind === 'cancel') throw new PosRefusal('CANCEL_OF_CANCEL', 'A cancellation cannot be cancelled')
  const cur = await store.currentSession()
  if (!cur) throw new PosRefusal('NO_SESSION', 'Open a session to cancel a ticket')
  // checkOpenSession refuses a closing session too (the store re-checks in the ticket's transaction)
  checkOpenSession(cur, cur.market_id)
  const tk = await store.issueTicket({
    session_id: cur.id, market_id: cur.market_id, kind: 'cancel', cancels_ref: ref, issued_at: new Date().toISOString(),
    lines: original.lines.map((l) => ({ ...l, quantity: -l.quantity, total_ttc: -l.total_ttc, tax: -l.tax })),
    payments: refunds(original), total_ttc: -original.total_ttc, total_tax: -original.total_tax, change: 0,
  })
  store.logEvent('cancel', { ref: ticketRef(tk.device_code, tk.number), cancels: ref }).catch(() => undefined)
  return tk
}

/** Logs the reprint and returns its DUPLICATA number. */
export const reprint = (store: PosStore, ticket: WireTicket): Promise<number> => store.reprint(ticketRef(ticket.device_code, ticket.number))
