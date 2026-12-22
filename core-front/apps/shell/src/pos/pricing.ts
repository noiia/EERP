// Mirrors sale's ComputeLineTotal/resolveUnitPrice/variantRate/effectiveRate, pinned by
// core/modules/pos/testdata/pricing_fixture.json. Same IEEE-754 float arithmetic as Go.
import type { WireLine } from './chain'

export interface PosTax { kind: 'percentage' | 'fixed'; rate: number; amount: number; rank?: number }

/** Round half away from zero, like Go's math.Round (Math.round rounds -0.5 up). */
export const roundHalfAway = (x: number): number => Math.sign(x) * Math.round(Math.abs(x))

// DefaultTaxRank: the level of every tax created before ranks existed; a
// missing rank (old cached catalog) means 0.
const DefaultTaxRank = 0

interface TaxLevel { rank: number; rate: number; fixed: number }

function taxLevels(legacyRate: number, taxes: PosTax[]): TaxLevel[] {
  const byRank = new Map<number, TaxLevel>()
  const level = (rank: number): TaxLevel => {
    let l = byRank.get(rank)
    if (!l) {
      l = { rank, rate: 0, fixed: 0 }
      byRank.set(rank, l)
    }
    return l
  }
  if (legacyRate !== 0) level(DefaultTaxRank).rate += legacyRate
  for (const t of taxes) {
    const l = level(t.rank ?? DefaultTaxRank)
    if (t.kind === 'fixed') l.fixed += t.amount
    else l.rate += t.rate
  }
  return [...byRank.values()].sort((a, b) => a.rank - b.rank)
}

function percentageRate(taxes: PosTax[]): number {
  let rate = 0
  for (const t of taxes) if (t.kind !== 'fixed') rate += t.rate
  return rate
}

function effectiveRate(legacyRate: number, taxes: PosTax[]): number {
  const levels = taxLevels(legacyRate, taxes).filter((l) => l.rate !== 0)
  if (levels.length === 0) return 0
  if (levels.length === 1) return percentageRate(taxes) + legacyRate
  let f = 1.0
  for (const l of levels) f *= 1 + l.rate
  return f - 1
}

function compute(
  p: { unit_price: number; taxes: PosTax[] },
  v: { unit_price: number | null; tax_rate: number | null } | null,
  included: boolean,
) {
  const base = v?.unit_price ?? p.unit_price
  const legacy = v?.tax_rate ?? 0
  const levels = taxLevels(legacy, p.taxes)
  let subtotal: number
  let total: number
  if (included) {
    subtotal = base
    for (let i = levels.length - 1; i >= 0; i--) {
      subtotal = (subtotal - levels[i].fixed) / (1 + levels[i].rate)
    }
    total = base
  } else {
    let acc = base
    for (const l of levels) acc = acc + acc * l.rate + l.fixed
    subtotal = base
    total = acc
  }
  return { total, subtotal, rate_bp: roundHalfAway(effectiveRate(legacy, p.taxes) * 10000) }
}

export function unitPrice(
  p: { unit_price: number; taxes: PosTax[] },
  v: { unit_price: number | null; tax_rate: number | null } | null,
  included: boolean,
): { unit_ttc: number; tax: number; rate_bp: number } {
  const c = compute(p, v, included)
  return { unit_ttc: roundHalfAway(c.total * 100), tax: roundHalfAway((c.total - c.subtotal) * 100), rate_bp: c.rate_bp }
}

export function buildLine(
  product: { id: string; name: string; unit_price: number; taxes: PosTax[] },
  variant: { id: string; unit_price: number | null; tax_rate: number | null } | null,
  quantity: number,
  included: boolean,
): WireLine {
  const c = compute(product, variant, included)
  const unit_ttc = roundHalfAway(c.total * 100)
  return {
    product_id: product.id, variant_id: variant?.id ?? null, name: product.name, quantity,
    unit_ttc, total_ttc: unit_ttc * quantity, // tax rounds per line, from the unrounded unit figures
    tax: roundHalfAway((c.total - c.subtotal) * quantity * 100), rate_bp: c.rate_bp,
  }
}
