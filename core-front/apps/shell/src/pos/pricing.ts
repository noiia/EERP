// Mirrors sale's computeLineTotal/resolveUnitPrice/variantRate/percentageRate, pinned by
// core/modules/pos/testdata/pricing_fixture.json. Same IEEE-754 float arithmetic as Go.
import type { WireLine } from './chain'

export interface PosTax { kind: 'percentage' | 'fixed'; rate: number; amount: number }

/** Round half away from zero, like Go's math.Round (Math.round rounds -0.5 up). */
export const roundHalfAway = (x: number): number => Math.sign(x) * Math.round(Math.abs(x))

function compute(
  p: { unit_price: number; taxes: PosTax[] },
  v: { unit_price: number | null; tax_rate: number | null } | null,
  included: boolean,
) {
  const base = v?.unit_price ?? p.unit_price
  const legacy = v?.tax_rate ?? 0
  let rate = legacy
  let pct = 0
  let fixed = 0
  for (const t of p.taxes) {
    if (t.kind === 'fixed') fixed += t.amount
    else { rate += t.rate; pct += t.rate }
  }
  const subtotal = included ? (base - fixed) / (1 + rate) : base
  const total = included ? base : base + base * rate + fixed
  return { total, subtotal, rate_bp: roundHalfAway((legacy + pct) * 10000) }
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
