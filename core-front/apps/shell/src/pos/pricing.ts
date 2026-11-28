// Mirrors sale's computeLineTotal/resolveUnitPrice/variantRate/percentageRate, pinned by
// core/modules/pos/testdata/pricing_fixture.json. Same IEEE-754 float arithmetic as Go.
import type { WireLine } from './chain'

export interface PosTax { kind: 'percentage' | 'fixed'; rate: number; amount: number }

/** Round half away from zero, like Go's math.Round (Math.round rounds -0.5 up). */
export const roundHalfAway = (x: number): number => Math.sign(x) * Math.round(Math.abs(x))

export function unitPrice(
  p: { unit_price: number; taxes: PosTax[] },
  v: { unit_price: number | null; tax_rate: number | null } | null,
  included: boolean,
): { unit_ttc: number; tax: number; rate_bp: number } {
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
  return {
    unit_ttc: roundHalfAway(total * 100),
    tax: roundHalfAway((total - subtotal) * 100),
    rate_bp: roundHalfAway((legacy + pct) * 10000),
  }
}

export function buildLine(
  product: { id: string; name: string; unit_price: number; taxes: PosTax[] },
  variant: { id: string; unit_price: number | null; tax_rate: number | null } | null,
  quantity: number,
  included: boolean,
): WireLine {
  const u = unitPrice(product, variant, included)
  return {
    product_id: product.id, variant_id: variant?.id ?? null, name: product.name, quantity,
    unit_ttc: u.unit_ttc, total_ttc: u.unit_ttc * quantity, tax: u.tax * quantity, rate_bp: u.rate_bp,
  }
}
