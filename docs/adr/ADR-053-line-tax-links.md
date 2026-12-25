# ADR-053: Every sale line is taxed by links, variants add their own taxes

## Status

Accepted. Builds on [ADR-052](ADR-052-tax-rank-cascade.md).

## Context

Taxes lived in two shapes. A product carried `product_tax` links and an
invoice line copied them into `sale_line_tax`, but a variant only had one
free `tax_rate` number, and a quote line only a single folded rate. So a
quote could not carry a fixed tax (an eco-tax vanished between quote and
invoice), a variant could not add a named tax, and two code paths (rates and
links) computed the same thing differently, also in the POS port.

## Decision

- **One shape: links.** A line's taxes are always `sale_tax` rows:
  `sale_line_tax` (invoice lines), `quote_line_tax` (quote lines, new),
  `property_management_billing_line_tax`. No line has a rate column any more.
- **Variants inherit and add.** `variant_tax` (new) links a variant to extra
  taxes (the *Extra taxes* field sale adds to the variant form). A line
  created from a variant gets the product's taxes, then the variant's,
  each tax once (`variantLineTaxes`). The POS bootstrap ships them per
  variant (`taxes`) and `pricing.ts` merges them the same way, pinned by
  `pricing_fixture.json`.
- **Quote lines store `subtotal` and `total`**, computed by
  `ComputeLineTotal` like invoice lines, so fixed taxes and ranks apply to
  quotes too.
- **Accept keeps the quoted taxes.** The invoice lines get the quote lines'
  links. Lines whose variant's taxes changed since are named in the accept
  confirmation (`POST /api/v1/quote/:id/tax_check`) and in a chatter log on
  the new invoice.
- **Issued quotes are recalculated on request.** `POST
  /api/v1/quote/:id/recalculate` (*Recalculate*, shown once a quote left
  draft) gives each line its variant's current taxes, prices unchanged.
  Invoices are never re-taxed.
- **Migration, once, at boot** (`migrateLegacyTaxRates`, sale's `Migrate`;
  `sale.ConvertRateColumn` for property billing lines): each non-zero legacy
  rate becomes a link to a percentage tax of that rate (created
  "VAT n%" at rank 0 when missing) and the column is zeroed. Draft invoices
  and draft quotes take their variants' current taxes instead and are
  recomputed; issued documents keep their totals. The old columns stay in
  the database, unused, so no upgrade step is needed.

## Consequences

- A draft's totals may change at the upgrade when its variant's taxes
  differ from the rate it had snapshotted; issued documents never change.
- Rent receipt lines keep their `tax_rate` snapshot: a receipt is printed as
  issued.
- Pitfall: never write a rate on a line; link a tax.
