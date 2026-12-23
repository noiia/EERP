# ADR-054: Money is stored exact and rounded where it is shown

**Status:** Accepted (2026-12-23)

## Context

A line's subtotal and total come out of the tax cascade ([ADR-052](ADR-052-tax-rank-cascade.md))
with more digits than a currency has: 10.40 € at 20 % is 12.48 €, but 3 × 0.333 € is 0.999 €,
and a tax-included price solved backwards rarely lands on a cent. Rounding each stored figure
would make a document's total drift from the sum of its lines, and would change totals each
time a currency's digits are changed.

Currencies also differ: the yen has no minor unit, the Kuwaiti dinar three.

## Decision

- **Stored values stay exact.** Nothing rounds at write time; changing a setting changes no
  stored value.
- **Rounded where money leaves the computation**: form widgets, list columns, the totals recap,
  PDFs, the Send email and card charges all round to the currency's digits, half away from zero
  (`settings.RoundMoney` in Go, `toFixed` in the browser).
- **A total is the rounding of the exact sum**, never the sum of rounded lines.
- **Digits per currency** (Settings → Formats, `GET|PUT /api/v1/settings/format/currencies`,
  key `format.currency_decimals`, workspace-wide): an override per ISO code, 0 to 6; without
  one, the ISO 4217 minor units. The active company's digits ride along `GET /me/preferences`
  (`active_company.currency_decimals`) into `useCompanyStore`; the print route sets
  `record.currency_decimals`.
- **The exact value is one hover away**: a rounded money field or list cell shows its every
  digit in a tooltip, and the totals' Tax row shows the computation rank by rank from
  `GET /api/v1/{quote|invoice}/:id/taxes`.
- **Input is limited** to the currency's digits in `number/monetary` widgets (unless the field
  sets `widgetOptions.decimals`).

## Consequences

- A PDF, the email and Stripe show and charge the same figure the form shows.
- The POS keeps its own integer-cents model ([ADR-045](ADR-045-point-of-sale.md)), out of scope.
- Pitfall: Go code formatting money must round with `RoundMoney` first — `fmt`'s `%.0f`
  rounds half to even (1234.5 → 1234) where the browser shows 1235.
- Pitfall: a report column printing money needs `format: 'monetary'`; without it the raw
  stored value is printed.
