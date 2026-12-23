# ADR-052: Tax ranks: a cascade by ascending rank

## Status

Accepted

## Context

A line's taxes were summed onto one base: every percentage rate added to the
same rate, fixed amounts added on top, regardless of order. Some business
rules need an order. A small-parcel tax must be applied **before** VAT, so
the VAT is computed on the price plus the parcel tax: at 10.00, a 0.50 fixed
parcel tax and 20% VAT, the flat sum gives 12.50 while the business wants
(10.00 + 0.50) × 1.20 = 12.60.

## Decision

- `sale_tax` gains `rank` (integer, lower computed first, negative values
  allowed, default 0, added by the boot migration with
  `INTEGER NOT NULL DEFAULT 0`, so every existing tax is rank 0 and every
  existing total is unchanged).
- Taxes cascade by ascending rank: each rank is computed on the base plus
  the taxes of the previous ranks. Taxes sharing a rank share the same base
  and are summed, exactly as before. One function,
  `sale.ComputeLineTotal` (with its `taxLevels` grouping), computes both
  `tax_excluded` (accumulate forward) and `tax_included` (solve the subtotal
  backwards, highest rank first); `propertymanagement` delegates to it.
- The line's legacy rate (a variant's extra `tax_rate`) joins rank
  `DefaultTaxRank` (0).
- Quote lines store a single rate: `effectiveRate` returns the plain sum for
  a single rate-bearing level and the compounded product minus 1 for
  several; fixed taxes stay ignored on quotes, as before.
- The POS computes offline in TypeScript: `pricing.ts` ports the algorithm
  line for line, pinned to Go by the shared `pricing_fixture.json` (a
  missing `rank`, from an old cached catalog, means 0).
- The tax list opens ordered by `rank` (`listFilter`) and `rank` is
  editable inline in the list (`inlineEditFields: ['rank']`, tree views
  only, number fields only, write permission required).

## Alternatives rejected

- **A single global order** (one fixed sequence for every tenant): cannot
  express "parcel tax before VAT" for one business and "VAT before parcel
  tax" for another.
- **Per-tax "applies on" flags** (each tax names what it applies to): a
  graph instead of a total order; cycles and ambiguous bases, and a much
  larger UI and validation surface than a single integer.

## Consequences

- With all taxes at rank 0, totals are identical to before, in both tax
  modes; the single-level floating-point operation order is preserved.
- Quotes compound percentage taxes across ranks but still ignore fixed
  taxes (a fixed amount cannot be a stored rate).
- The POS twin must stay in sync: any change to the cascade adds fixture
  cases asserted by both the Go and the TypeScript tests.
- The rank column is boot-migrated with a default, so the upgrade tool
  needs no step.
