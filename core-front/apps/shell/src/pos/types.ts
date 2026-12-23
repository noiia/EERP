import type { WireEvent, WireTicket } from './chain'
import type { Logo } from './printer/logo'

// Mirrors core/modules/pos/handler.go Bootstrap.
export interface BootTax { id?: string; kind: 'percentage' | 'fixed'; rate: number; amount: number; rank?: number }
export interface BootVariant { id: string; name: string; unit_price: number | null; taxes?: BootTax[]; picture: boolean }
export interface BootProduct { id: string; name: string; reference: string; picture: boolean; picture_id?: string | null; picture_version?: string; unit_price: number; uom: string; taxes: BootTax[]; variants: BootVariant[] }
export interface Bootstrap {
  market: { id: string; name: string; company_id: string | null; reader_id: string; header: string; footer: string; allow_cash: boolean; allow_card: boolean; allow_check: boolean }
  secret: { salt: string; iterations: number; hash: string }
  company: { name: string; address: string; siret: string; vat: string; logo_id?: string; logo_version?: string }
  currency: string
  /** The database the answer came from: the till keeps one local store per database. */
  database?: string
  /** Added by the till (never sent by Go): the company logo converted for the receipt printer. */
  logo?: Logo | null
  tax_included: boolean
  products: BootProduct[]
  /** Asked with `since`: ids of the products to drop (deleted or hidden since then). */
  removed?: string[]
  /** Server time of this answer: the `since` of the next catalog download. Unset in the stored catalog until its first download is complete. */
  synced_at?: string
  /** Asked with `limit`: the `after` of the next page, null on the last. Kept in the stored catalog, so an interrupted download resumes there. */
  next?: string | null
  /** Added by the till while `next` is set: the first page's synced_at, which becomes synced_at once the last page is stored. */
  pending_synced_at?: string
}

export interface BasketItem { product: BootProduct; variant: BootVariant | null; quantity: number }

/** The card parts of a sale in progress, kept until its ticket is issued so a reload or crash never loses a charge. */
export interface CardSale {
  marketId: string
  marketName: string
  basket: BasketItem[]
  cards: { id: string; amount: number; status: 'pending' | 'successful' }[]
}

/** `closing`: a close was sent and its outcome is unknown; nothing may be sold into it until the close resolves. */
export interface SessionDraft { id: string; market_id: string; opened_at: string; opening_float: number; closed_at?: string | null; closing?: boolean }

/** A refusal the till shows as is (translated); `code` names it for ErrorAlert. */
export class PosRefusal extends Error {
  constructor(public code: string, message: string) { super(message); this.name = code }
}
export class SessionClosing extends PosRefusal {
  constructor() { super('SESSION_CLOSING', 'Closing in progress — retry the close') }
}

export interface SyncBatch { device_id: string; sessions: SessionDraft[]; events: WireEvent[]; tickets: WireTicket[] }
export interface SyncApi { sync(batch: SyncBatch): Promise<{ last_number: number; last_event_seq: number }> }

/** Thrown by the HTTP client for a non-2xx answer; `code`/`body` come from {error:{code}}. */
export class PosApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public body?: unknown) {
    super(message)
    this.name = 'PosApiError'
  }
}

// Mirrors core/modules/pos/session.go ZReport.
export interface ZReport {
  session_id: string; device_code: string; opened_at: string; closed_at: string
  tickets: number; total_ttc: number
  by_rate: { rate_bp: number; ttc: number; tax: number }[]
  by_method: { method: string; amount: number }[]
  cancels: number; expected_cash: number; closing_count: number; difference: number; grand_total: number
}
