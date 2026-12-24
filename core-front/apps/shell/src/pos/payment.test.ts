import { describe, expect, it } from 'vitest'
import { addCash, addCheck, canAddCard, change, dropCard, isComplete, overpaid, remaining, removeAt, settleCard, startCard, type PaymentState } from './payment'

const s0 = (total: number): PaymentState => ({ total, payments: [], pendingCard: null })

describe('payment state', () => {
  it('30 € = 20 € cash + 10 € card is complete', () => {
    let s = addCash(s0(3000), 2000)
    expect(remaining(s)).toBe(1000)
    expect(canAddCard(s, 1000)).toBe(true)
    s = startCard(s, 'c1', 1000)
    expect(remaining(s)).toBe(0)
    expect(isComplete(s)).toBe(false) // card still pending
    s = settleCard(s, { id: 'c1', status: 'successful', amount: 1000 })
    expect(s.payments).toEqual([
      { method: 'cash', amount: 2000, card_payment_id: null },
      { method: 'card', amount: 1000, card_payment_id: 'c1' },
    ])
    expect(isComplete(s)).toBe(true)
    expect(change(s)).toBe(0)
  })

  it('22,50 € paid with 50 € cash gives change 27,50', () => {
    const s = addCash(s0(2250), 5000)
    expect(s.payments).toEqual([{ method: 'cash', amount: 5000, card_payment_id: null }])
    expect(change(s)).toBe(2750)
    expect(isComplete(s)).toBe(true)
    expect(s.payments.reduce((a, p) => a + p.amount, 0) - change(s)).toBe(2250)
  })

  it('refuses a card amount over the remaining, zero or while one is pending', () => {
    const s = addCash(s0(3000), 1000)
    expect(canAddCard(s, 2001)).toBe(false)
    expect(canAddCard(s, 0)).toBe(false)
    expect(canAddCard(s, 2000)).toBe(true)
    expect(canAddCard(startCard(s, 'c', 500), 500)).toBe(false)
  })

  it('adds nothing while a card is pending, and after completion', () => {
    const p = startCard(s0(1000), 'c', 400)
    expect(addCash(p, 600)).toBe(p)
    expect(addCheck(p, 600)).toBe(p)
    const done = addCash(s0(1000), 1000)
    expect(addCash(done, 500)).toBe(done)
  })

  it('drops a failed or cancelled card part', () => {
    const s = settleCard(startCard(s0(1000), 'c', 1000), { id: 'c', status: 'failed', amount: 1000 })
    expect(s.payments).toEqual([])
    expect(s.pendingCard).toBeNull()
    expect(remaining(s)).toBe(1000)
    const other = startCard(s0(1000), 'c', 1000)
    expect(settleCard(other, { id: 'x', status: 'successful', amount: 1000 })).toBe(other) // not ours
  })

  it('caps a check at the remaining and removes a payment', () => {
    expect(addCheck(s0(1000), 1500)).toEqual(s0(1000))
    const s = addCheck(s0(1000), 400)
    expect(remaining(s)).toBe(600)
    expect(removeAt(s, 0).payments).toEqual([])
    const card = settleCard(startCard(s, 'c', 600), { id: 'c', status: 'successful', amount: 600 })
    expect(removeAt(card, 1)).toBe(card)
    expect(dropCard(card, 'c').payments).toEqual(s.payments)
  })

  it('never turns a card overpayment into change', () => {
    // a resumed card from an earlier basket can exceed this one's total
    const s = settleCard(startCard(s0(1000), 'c', 1500), { id: 'c', status: 'successful', amount: 1500 })
    expect(change(s)).toBe(0)
    expect(overpaid(s)).toBe(true)
    expect(isComplete(s)).toBe(false)
  })
})
