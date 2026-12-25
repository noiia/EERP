import { describe, expect, it } from 'vitest'
import cases from '../../../../../core/modules/pos/testdata/pricing_fixture.json'
import { buildLine, roundHalfAway, unitPrice, type PosTax } from './pricing'

describe('pricing fixture (Go parity)', () => {
  it.each(cases)('$name', (c) => {
    const v = c.variant_price !== null || c.variant_taxes.length > 0 ? { unit_price: c.variant_price, taxes: c.variant_taxes as PosTax[] } : null
    expect(unitPrice({ unit_price: c.unit_price, taxes: c.taxes as PosTax[] }, v, c.included)).toEqual({
      unit_ttc: c.want_unit_ttc_cents, tax: c.want_unit_tax_cents, rate_bp: c.want_rate_bp })
  })
})

it('a tax without rank (old cached catalog) behaves as rank 0', () => {
  const noRank = unitPrice({ unit_price: 10, taxes: [{ kind: 'percentage', rate: 0.2, amount: 0 }] }, null, false)
  const rank0 = unitPrice({ unit_price: 10, taxes: [{ kind: 'percentage', rate: 0.2, amount: 0, rank: 0 }] }, null, false)
  expect(noRank).toEqual(rank0)
})

it('roundHalfAway rounds .5 away from zero', () => {
  expect([roundHalfAway(2.5), roundHalfAway(-2.5), roundHalfAway(-0.4), roundHalfAway(0)]).toEqual([3, -3, -0, 0])
})

it('buildLine multiplies by quantity', () => {
  const p = { id: 'p', name: 'Miel', unit_price: 10, taxes: [{ kind: 'percentage', rate: 0.2, amount: 0 }] as PosTax[] }
  expect(buildLine(p, { id: 'v', unit_price: null, taxes: [] }, 3, false)).toEqual({
    product_id: 'p', variant_id: 'v', name: 'Miel', quantity: 3, unit_ttc: 1200, total_ttc: 3600, tax: 600, rate_bp: 2000 })
  expect(buildLine(p, null, 1, false).variant_id).toBeNull()
})

it('buildLine rounds tax per line, not per unit', () => {
  const p = { id: 'p', name: 'x', unit_price: 1, taxes: [{ kind: 'percentage', rate: 0.2, amount: 0 }] as PosTax[] }
  expect(buildLine(p, null, 3, true)).toMatchObject({ unit_ttc: 100, total_ttc: 300, tax: 50 })
})

it('a variant from an old cached catalog (no taxes) gets its product\'s', () => {
  const p = { unit_price: 10, taxes: [{ id: 'vat', kind: 'percentage', rate: 0.2, amount: 0 }] as PosTax[] }
  expect(unitPrice(p, { unit_price: null }, false)).toEqual(unitPrice(p, null, false))
})
