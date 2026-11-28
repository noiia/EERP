// Pure payment state of one sale. A cash payment's `amount` is the cash GIVEN and
// the change is derived, so the ticket reads "Cash 20,00 / Change 3,50" and
// Σ payments − change == total (what the server checks).
import type { WirePayment } from './chain'

export interface PaymentState { total: number; payments: WirePayment[]; pendingCard: { id: string; amount: number } | null }

const sum = (ps: WirePayment[]) => ps.reduce((a, p) => a + p.amount, 0)
const cashGiven = (s: PaymentState) => sum(s.payments.filter((p) => p.method === 'cash'))

export function remaining(s: PaymentState): number {
  return Math.max(0, s.total - sum(s.payments) - (s.pendingCard?.amount ?? 0))
}

/** Only cash makes change; a card or check over the total never does. */
export function change(s: PaymentState): number {
  return Math.min(cashGiven(s), Math.max(0, sum(s.payments) - s.total))
}

/** Card or check parts alone exceed the total: the sale can't be balanced. */
export function overpaid(s: PaymentState): boolean {
  return sum(s.payments) - cashGiven(s) > s.total
}

const open = (s: PaymentState) => !s.pendingCard && remaining(s) > 0

/** Records the cash given; whatever exceeds the remaining is change. */
export function addCash(s: PaymentState, given: number): PaymentState {
  if (!open(s) || !(given > 0)) return s
  return { ...s, payments: [...s.payments, { method: 'cash', amount: given, card_payment_id: null }] }
}

export function addCheck(s: PaymentState, amount: number): PaymentState {
  if (!open(s) || !(amount > 0) || amount > remaining(s)) return s
  return { ...s, payments: [...s.payments, { method: 'check', amount, card_payment_id: null }] }
}

export function canAddCard(s: PaymentState, amount: number): boolean {
  return amount > 0 && amount <= remaining(s) && !s.pendingCard
}

export function startCard(s: PaymentState, id: string, amount: number): PaymentState {
  return { ...s, pendingCard: { id, amount } }
}

/** A successful card becomes a payment at the server's amount; anything else comes off. */
export function settleCard(s: PaymentState, r: { id: string; status: string; amount: number }): PaymentState {
  if (s.pendingCard?.id !== r.id) return s
  if (r.status === 'pending') return { ...s, pendingCard: { id: r.id, amount: r.amount } }
  const payments = r.status === 'successful' ? [...s.payments, { method: 'card' as const, amount: r.amount, card_payment_id: r.id }] : s.payments
  return { ...s, payments, pendingCard: null }
}

/** A card part is money taken: it never comes off by hand. */
export function removeAt(s: PaymentState, i: number): PaymentState {
  if (s.payments[i]?.method === 'card') return s
  return { ...s, payments: s.payments.filter((_, j) => j !== i) }
}

/** A card refunded outside the till (SumUp app) leaves the sale. */
export function dropCard(s: PaymentState, id: string): PaymentState {
  return { ...s, payments: s.payments.filter((p) => p.card_payment_id !== id) }
}

export function isComplete(s: PaymentState): boolean {
  return remaining(s) === 0 && !s.pendingCard && sum(s.payments) - change(s) === s.total
}
