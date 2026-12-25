# Tax rank: cascade by rank, with inline rank editing (issue #145)

## Intent

Today every percentage rate on a line is summed and applied to the same base,
and fixed amounts are added on top, regardless of any order. A business case
cannot be expressed: a fixed small-parcel tax must be applied **before** the
VAT, so that the VAT is computed on price + parcel tax. With the current math
a 10.00 price, a 0.50 fixed parcel tax and 20% VAT totals 12.50; the business
wants 12.60.

Add a `rank` to `sale_tax`. Taxes are computed by ascending rank, as a
cascade: each rank is computed on the base **plus the taxes of the previous
ranks**. Several taxes can share a rank: they share the same base and are
summed, exactly as today. The rank is editable inline, directly in the tax
list view.

Branch note: this work is stacked on `feat/save-feedback` (PR #143), which
already merged `trackSave` / `SaveFeedbackHost`. The inline-edit task can use
`trackSave` directly; the issue's "if #143 is not merged yet" fallback does
not apply.

## Pinned semantics (do not change)

- `rank` is an integer, **lower is computed first**, negative values are
  allowed, default `0`. Every existing tax already has rank 0 once the boot
  migration adds the column.
- Same rank means same base, amounts summed. This is exactly today's
  behaviour, so with all taxes at rank 0 every total stays **identical** to
  today.
- The line's own legacy rate (a variant's extra `tax_rate`, see
  `variantRate` in `core/modules/sale/product_tax.go`) joins rank
  `DefaultTaxRank` (0).
- Both `tax_excluded` and `tax_included` workspace modes
  (`GET/PUT /api/v1/settings/tax`) support ranks. In `tax_included` mode the
  displayed price is the final price and the pre-tax subtotal is solved
  backwards, from the highest rank down.

Worked examples (pinned test values; base price 10.00, `tax_excluded`):

| taxes | result |
| --- | --- |
| VAT 20% rank 0 only | 12.00 |
| fixed 0.50 rank -1, VAT 20% rank 0 | (10 + 0.50) × 1.20 = **12.60** (today: 12.50) |
| 10% rank 0, 5% rank 1 | 10 × 1.10 × 1.05 = **11.55** (today: 11.50) |
| 10% rank 0, 5% rank 0 | 11.50 (same rank: summed) |

`tax_included`, final price 12.60, fixed 0.50 rank -1, VAT 20% rank 0 →
subtotal 10.00 (12.60 / 1.20 = 10.50, then 10.50 − 0.50 = 10.00), total 12.60.

Floating-point contract: with a single level, the result must be
bit-identical to the current code. Evaluation order of the reference
algorithm below is therefore preserved exactly.

## Reference algorithm (verbatim from the issue)

Put it in `core/modules/sale/handler.go`, replacing the body of
`computeLineTotal`, and export it as `ComputeLineTotal` so
`propertymanagement` stops keeping its own copy (it already imports `sale`).
`percentageRate` stays as the helper `effectiveRate` builds on.

```go
// DefaultTaxRank is the level of every tax created before ranks existed (the
// boot migration adds the column with DEFAULT 0).
const DefaultTaxRank = 0

type taxLevel struct {
    rank        int
    rate, fixed float64
}

// taxLevels groups the taxes by rank, ascending. The line's legacy rate joins DefaultTaxRank.
func taxLevels(legacyRate float64, taxes []SaleTax) []taxLevel {
    byRank := map[int]*taxLevel{}
    level := func(rank int) *taxLevel {
        l, ok := byRank[rank]
        if !ok {
            l = &taxLevel{rank: rank}
            byRank[rank] = l
        }
        return l
    }
    if legacyRate != 0 {
        level(DefaultTaxRank).rate += legacyRate
    }
    for _, t := range taxes {
        l := level(t.Rank)
        if t.Kind == "fixed" {
            l.fixed += t.Amount
        } else {
            l.rate += t.Rate
        }
    }
    out := make([]taxLevel, 0, len(byRank))
    for _, l := range byRank {
        out = append(out, *l)
    }
    sort.Slice(out, func(i, j int) bool { return out[i].rank < out[j].rank })
    return out
}

// ComputeLineTotal: base is quantity x unit price (excluded mode) or the final tax-inclusive price (included mode).
func ComputeLineTotal(base, legacyRate float64, taxes []SaleTax, included bool) (subtotal, total float64) {
    levels := taxLevels(legacyRate, taxes)
    if included {
        sub := base
        for i := len(levels) - 1; i >= 0; i-- {
            sub = (sub - levels[i].fixed) / (1 + levels[i].rate)
        }
        return sub, base
    }
    acc := base
    for _, l := range levels {
        acc = acc + acc*l.rate + l.fixed
    }
    return base, acc
}

// effectiveRate is the single rate reproducing a quote line's percentage taxes (quotes ignore
// fixed amounts, as before). One rate-bearing level -> the plain sum, identical to the old
// percentageRate(taxes)+legacyRate; several -> compounded.
func effectiveRate(legacyRate float64, taxes []SaleTax) float64 {
    var levels []taxLevel
    for _, l := range taxLevels(legacyRate, taxes) {
        if l.rate != 0 {
            levels = append(levels, l)
        }
    }
    switch len(levels) {
    case 0:
        return 0
    case 1:
        return percentageRate(taxes) + legacyRate
    }
    f := 1.0
    for _, l := range levels {
        f *= 1 + l.rate
    }
    return f - 1
}
```

## Backend scope

1. `core/modules/sale/module.go`, struct `SaleTax` (type declared at line
   207): add `Rank int `db:"rank" json:"rank"``. **No hand-written DDL**:
   the boot migration (`ensureColumns` in `core/internal/module/migration.go`,
   called from `Migrate` at line 310) adds `rank INTEGER NOT NULL DEFAULT 0`
   to the existing table, so every existing tax gets rank 0.
2. `core/modules/sale/handler.go`: replace `computeLineTotal` (line 394) by
   the exported `ComputeLineTotal` above and update every caller:
   `handler.go` (lines 119, 210, 324), `reprice.go` (line 107),
   `external.go` (lines 121 and 176), `workflow.go` (line 525, passes `nil`
   taxes: unchanged behaviour). Update `handler_test.go` accordingly
   (`TestComputeLineTotal` at line 134 currently calls `computeLineTotal`).
3. `core/modules/sale/quote_handler.go` (line 208): `line.TaxRate =
   percentageRate(taxes) + variantRate(variant)` becomes
   `line.TaxRate = effectiveRate(variantRate(variant), taxes)`. A repo-wide
   `rg -n "percentageRate\(" core` shows no other production caller (only
   `pos_pricing_test.go` and `handler_test.go`); fix any other caller the
   same way. The helper itself stays, it is used by `effectiveRate`.
4. `core/modules/propertymanagement/handler.go`: make
   `computeBillingLineTotal` (line 443) a thin wrapper that calls
   `sale.ComputeLineTotal` and delete its duplicated body. Its
   `handler_test.go` cases must still pass.
5. `core/internal/devseed/seed.go`: the seeded taxes all have rank 0 (the
   insert at line 222 names no `rank` column), so the seed's rate-sum
   formulas (line 268 and the line-total query near line 410) stay exact.
   Add a comment saying so; do not give any seeded `sale_tax` row another
   rank. `seed_test.go` must still pass unchanged.
6. **POS** (the till computes prices offline in TypeScript, pinned to Go by
   a shared fixture):
   - `core/modules/pos/handler.go`: add `Rank int `json:"rank"`` to
     `bootTax` (line 154) and select `t.rank` in the single tax query that
     builds the bootstrap taxes (line 325). The product query at line 292
     only references `sale_tax` in a freshness subquery and needs no change.
   - `core-front/apps/shell/src/pos/pricing.ts`: add `rank?: number` to
     `PosTax` (missing = 0, an old cached catalog has no rank) and port the
     algorithm line for line (same grouping, same order of floating-point
     operations). `rate_bp` becomes `roundHalfAway(effectiveRate * 10000)`
     using the TS twin of `effectiveRate`.
   - `core/modules/pos/testdata/pricing_fixture.json`: add cases for the
     four worked examples above plus the included example, with expected
     cents and `want_rate_bp`. Add a `rank` key to the taxes of the new
     cases.
   - `core/modules/sale/pos_pricing_test.go`: make `Taxes` carry the rank
     (it unmarshals into `SaleTax`, so the JSON key `rank` is enough), call
     `ComputeLineTotal`, and compute `rate` with
     `effectiveRate(variantRate(variant), c.Taxes)`.
     `core-front/apps/shell/src/pos/pricing.test.ts` already reads the same
     fixture: keep it green.

## Frontend scope

1. `core/modules/sale/views/sale_tax_views.ts`: add the field to
   `saleTaxFields`, after `kind`: `{ name: 'rank', label: 'Rank', type:
   'number', widget: 'int' }`. On `saleTaxListView` add
   `listFilter: { order: 'rank' }` (the list opens sorted by rank; a
   user-chosen order still overrides it because `mergeListOptions` lets the
   search bar's options win, see `core-front/packages/core-front/src/views/loader.tsx`
   line 62: verify this in a test) and `inlineEditFields: ['rank']` (below).
2. **New engine capability: inline editing of a list cell.** Nothing like it
   exists yet.
   - `core-front/packages/core-front/src/views/descriptor.ts`, next to
     `listFilter` (line 1291): add `inlineEditFields?: string[]` to
     `ViewDescriptor`, with a doc comment: tree views only, names fields
     editable straight from the list; v1 supports `type: 'number'` fields
     only.
   - `core-front/packages/core-front/src/registry/registry.ts`
     `validateDescriptor` (line 172): fail registration (error naming module,
     route and field, via the existing wrapper at line 217) when
     `inlineEditFields` is used on a non-`tree` view, names a field that
     does not exist, or names a field that is not `type: 'number'`.
   - `core-front/packages/core-front/src/views/renderers.tsx`,
     `TreeRenderer` DataGrid columns (built at lines 1370-1420, grid at
     line 1435): for each listed field set `editable: true` and
     `type: 'number'` **only when** `usePermission(`${entity}:${entity}:write`)`
     is true and `descriptor.readOnly` is not true (follow the existing
     `canDelete` pattern at line 1222; `TreeRenderer` has no `canWrite`
     local yet). Add `processRowUpdate`: if the new value is empty/NaN or
     unchanged, return the old row; otherwise call
     `actions.update(row.id, { [field]: value })` wrapped in `trackSave`
     (imported from `./save-feedback`; `views/index.ts` line 70 re-exports
     it and the `#143` fallback in the issue does not apply), update the
     local `liveRecords` and return the new row. Add
     `onProcessRowUpdateError` that shows the error through the same
     `ErrorAlert` slot the list already uses (line 1551); the DataGrid then
     restores the old value by itself.
   - Server-paged lists reload from the server on revalidation: make sure
     an edited value is kept in the local rows until the next load (the
     `liveRecords` state at line 1052 is the single shared record set).
3. `core-front/apps/shell/src/components/TaxSettings.tsx`: add one sentence
   to the explanatory text (the `Typography` at lines 44-48): taxes are
   computed by ascending rank, each rank on the base plus the taxes of the
   previous ranks, same rank = same base. Add the msgid to the shell
   catalogs (`core-front/apps/shell/i18n/shell.pot` and `fr.po`). Add the
   `Rank` msgid to the sale module catalog (`core/modules/sale/i18n/`).

## Documentation

- New `docs/adr/ADR-052-tax-rank-cascade.md`: why (business case), decision
  (cascade by rank, same rank = summed, default 0, legacy rate at the
  default rank), alternatives rejected (single global order, per-tax
  "applies on" flags), consequences (quotes compound percentages and still
  ignore fixed taxes; POS twin must stay in sync via the fixture).
- Update the `core/modules/sale` bullet and the tax-pricing sentence of the
  `internal/settings` bullet in the repo-root `CLAUDE.md`, and the "List
  display modes" / conventions part of `core-front/CLAUDE.md` for
  `inlineEditFields`. If a docs page already explains taxes (`rg -il
  "tax_included|sale_tax" docs`), update it; the only current hits are
  `CLAUDE.md` files, no `docs/*.md` page explains taxes.

## MCP alignment (required by CLAUDE.md)

`sale_tax` is generic CRUD, so `rank` is discovered automatically by
`core/orm/server/catalog.go`. Check with a catalog test that `rank` appears
as a writable integer field of `sale_tax` (add the assertion to
`core/orm/server/catalog_test.go`, which currently has no `sale_tax`
assertion, or to the sale module's own test if one covers the catalog).
`docs/mcp.md` does not list `sale_tax` fields: no doc change. Say so in the
PR.

## Upgrade tool (required by CLAUDE.md)

The new column is created by the boot migration with a default: **no step**
in `tools/eerp-upgrade/internal/steps/steps.go`. Run `make test-upgrade` (or
`make test-upgrade-docker`) before pushing and write "tool needed no step:
new NOT NULL column with DEFAULT 0, created by the boot migration" in the
PR.

## Acceptance criteria

- With all taxes at rank 0, every line total is identical to the pre-change
  behaviour, in both `tax_excluded` and `tax_included` modes.
- The four `tax_excluded` worked examples and the `tax_included` example
  above hold exactly (within the existing 1e-9 tolerance for included-mode
  division), in Go, in the POS TypeScript twin, and in the shared fixture.
- A quote line created with two ranked percentage taxes stores the
  compounded `tax_rate`; an invoice line created from a variant links its
  taxes and stores the cascaded total; reprice keeps working.
- `propertymanagement` billing totals go through `sale.ComputeLineTotal`;
  its existing tests pass unchanged.
- The tax list opens sorted by `rank`, and a user-chosen order overrides
  the default. `rank` can be edited inline in the list, only with the
  `sale_tax:sale_tax:write` permission; an empty or unchanged edit is a
  no-op, and a failed update restores the old value and shows the error.
- Registry validation rejects `inlineEditFields` on non-tree views, for
  unknown fields, and for non-number fields.
- `rank` appears as a writable integer field of `sale_tax` in the MCP
  catalog. `make test-upgrade` passes with no new upgrade step.
- ADR-052 exists; `CLAUDE.md` and `core-front/CLAUDE.md` document the
  cascade and `inlineEditFields`.

## Test plan

- Go `handler_test.go` (sale): table-driven test of `ComputeLineTotal` with
  the worked examples in both modes, same-rank summation, the legacy rate
  at rank 0, no taxes, negative rank, and a **round-trip property**
  (included result then excluded recomputation from the returned subtotal
  equals the base price within 1e-9). Test `effectiveRate` (0, 1 and 2
  levels).
- Go: quote line creation with two ranked percentage taxes stores the
  compounded `tax_rate`; invoice line creation links the taxes and stores
  the cascaded total; `reprice` keeps working.
- `propertymanagement/handler_test.go`: existing cases still green through
  the wrapper.
- POS fixture cases (Go + TS twins).
- Frontend: registry validation errors for `inlineEditFields`; `TreeRenderer`
  inline edit (editable only with write permission, update call payload,
  error path restores the value, empty input ignored); `sale_tax_views`
  descriptor registers.

## Deviations from the issue text

Verified against the worktree at `feat/tax-rank` (based on
`feat/save-feedback`, PR #143):

- **ADR number**: the issue proposed `ADR-051`, but
  `docs/adr/ADR-051-issued-report-retention.md` already exists. The next
  free number is **052**; this spec and the plan use
  `docs/adr/ADR-052-tax-rank-cascade.md`.
- **POS bootstrap queries**: the issue said to select `t.rank` in "the two
  queries that build the bootstrap taxes (~lines 293 and 326)". There is
  only one tax query, at `core/modules/pos/handler.go` line 325. The query
  at line 292 is the product query; `sale_tax` appears there only in a
  freshness subquery (lines 292-296) and needs no change. `bootTax` is at
  line 154, as stated.
- **Stale line numbers** (all minor, call sites themselves confirmed):
  `workflow.go` calls `computeLineTotal` at line 525, not ~511;
  `propertymanagement/handler.go` defines `computeBillingLineTotal` at
  line 443, not ~441; `SaleTax` is declared at `module.go` line 207 (as
  stated) and `computeLineTotal` at `handler.go` line 394. The other
  cited lines (`handler.go` 119/210/324, `reprice.go` 107, `external.go`
  121/176, `quote_handler.go` 208, `descriptor.ts` 1291, `renderers.tsx`
  columns ~1370, `pos_pricing_test.go` 42-43) check out.
- **Devseed formula**: the issue described the seed formula as
  `subtotal * (1 + tax_rate + rate) + fixed`. The actual seed at
  `core/internal/devseed/seed.go` line 268 computes the rate as the
  variant's `tax_rate` plus the sum of percentage `sale_tax` rates only
  (fixed amounts are not in that formula). Rank 0 for every seeded tax
  keeps it exact either way; the plan only adds the explanatory comment.
- **`trackSave` fallback obsolete**: the issue hedged that `trackSave`
  (issue #143) might not be merged yet, in which case the inline edit
  should call the plain update with a TODO. In this worktree #143 is
  merged: `views/index.ts` line 70 re-exports `./save-feedback`, and
  `renderers.tsx` (same directory) can import `trackSave` from
  `./save-feedback` directly. No fallback, no TODO.
- **MCP catalog test location**: `core/orm/server/catalog_test.go` has no
  `sale_tax` assertion today, so the check is a new assertion there (or in
  a sale-module catalog test), not an extension of an existing one.
- **Docs pages**: `rg -il "tax_included|sale_tax" docs` finds no
  `docs/*.md` page; only the two `CLAUDE.md` files mention taxes, so no
  docs page update is needed beyond the CLAUDE.md edits and the new ADR.
