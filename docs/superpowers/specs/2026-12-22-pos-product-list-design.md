# POS product list: paginated, searchable, bulk-selectable (issue #146)

Date: 2026-12-22. Branch: `feat/pos-product-list`, stacked on `feat/save-feedback`
(PR #143, already merged into the base: `trackSave` / `SaveFeedbackHost` are present
in this worktree). Issue: noiia/EERP#146.

## Intent

In the POS till Settings, the **Products on the till** section currently loads at
most 1000 products in one go, has no search, and only allows one switch at a time.
Rework it with server-side pagination, a search bar, and bulk selection (hide/show
many products at once, for the current page or for everything matching the search).
No schema change, no upgrade step.

## Current state (verified against this worktree, 2026-12-22)

- UI: `core-front/apps/shell/src/pos/ui/Settings.tsx`. `READ_CAP = 1000` at line 25,
  `allProducts()` at lines 28-37 pages `listRecords('product', { order: 'name',
  page, pageSize: 200 })` until a short page or the cap. The section is at
  lines 213-221, rendering one `FormControlLabel` + `Switch` per product plus a
  "First 1000 shown" caption when capped. `toggle(p, onTill)` at lines 134-143
  calls `client.setVisibility(p.id, !onTill)`, then `refreshCatalog()`, and already
  wraps the call in `trackSave(...)` (line 137). The `SettingsProps.client` `Pick`
  is at lines 61-62: `pairReader | setVisibility | bootstrap | sync`.
  `Settings.test.tsx` mocks `@/lib/relation-actions` with only `listRecords`
  (line 8) and its client fixture (line 27) has no `setVisibilityBulk`; the
  "visibility switch" test is at lines 38-49, the capped-list test at lines 51-60.
- Client: `core-front/apps/shell/src/pos/client.ts` line 37,
  `setVisibility: (productId, hidden) => call<void>('PUT', '/products/:id/visibility', { hidden })`.
- BFF: `core-front/apps/shell/app/api/pos/[[...path]]/route.ts` is a catch-all:
  every verb forwards to `proxyPos` (`core-front/packages/core-front/src/api/ApiClient.ts`
  lines 733-735, which forwards to `/api/v1/pos<path>`). There is **no path
  whitelist**, so the new route needs no BFF change (only a test assertion, if
  wanted, that PUT `/products/visibility` forwards like any other PUT).
- Go: `core/modules/pos/handler.go` mounts `PUT /products/:id/visibility` at
  line 43; `SetVisibility` is at lines 133-151 (single `UPDATE ... WHERE id=$1 AND
  tenant_id=$2 AND deleted_at IS NULL`, 204, 404 when no row). Permissions derive
  from the route as `pos:<resource>:<action>` (CLAUDE.md line 156), so a static
  `PUT /products/visibility` derives the same `pos:products:write` as
  `/products/:id/visibility` (resource is the segment after `pos`).
  `product.pos_hidden` is a nullable boolean added via `ExtendSchema`
  (`core/modules/pos/module.go` line 194); `NULL` means shown on the till.
  Neighbouring handlers in `handler.go` answer with `echo.NewHTTPError`
  (e.g. line 142); `core/internal/httperr` is the project-wide error-envelope
  helper and is already used in this package by `sync.go` line 278.
- Generic list API: `listRecordsPage` in
  `core-front/apps/shell/src/lib/relation-actions.ts` lines 27-31 returns
  `{ records, total, totalEstimated? }` via `ApiClient.listWithTotal`
  (`core-front/packages/core-front/src/api/ApiClient.ts` lines 353, 385-...).
  `EntityListOptions` (`core-front/packages/core-front/src/api/list-options.ts`
  lines 17-56) supports `order`, `page`, `pageSize`, `search: { name: q }`.
  Totals are exact up to 10 000, then estimated (`total_estimated`, ADR-032);
  `formatTotal(total, estimated?)` (`core-front/packages/core-front/src/views/total-format.ts`
  lines 6-8) renders estimates with the `≈` prefix. It is not yet exported from
  the package barrel (`core-front/packages/core-front/src/views/index.ts` has no
  `total-format` line, and `package.json` only exports `.` and `./server`), so
  the implementation must add `export * from './total-format'` there before
  importing it from `@eerp/core-front`.
- i18n: existing strings live in `core/modules/pos/i18n/pos.pot` and
  `core/modules/pos/i18n/fr.po` ("Products on the till" at pot:352 / fr.po:353).
- Docs: `docs/pos.md` mentions the Settings product list only in the permissions
  table (line 58, `product:product:read`); the POS row of
  `core-front/CLAUDE.md` (line 106) describes Settings as listing `product`
  through `listRecords` then refreshing the bootstrap.
- MCP (verified, not assumed): `core/internal/mcpbridge/bridge.go` `New`
  (lines 76-106) admits only routes whose first `/api/v1/` segment is a CRUD
  model route or in the explicit allow-list (lines 84-90). **`pos` is in
  neither**, so no `/api/v1/pos/*` route is an MCP operation, including the
  existing `PUT /api/v1/pos/products/:id/visibility` (no test covers it:
  `rg` finds no `visibility` in `core/internal/mcpbridge` or
  `core/internal/app`). `docs/mcp.md` lines 270-271 already state the dedicated
  `/api/v1/pos/*` routes are not MCP operations. **Conclusion: no MCP impact,
  no MCP test, no `docs/mcp.md` change.** The issue's "if admitted" branch does
  not apply.
- `trackSave` is already used by the POS toggle (`Settings.tsx` line 137) and is
  exported from `@eerp/core-front` (`core-front/packages/core-front/src/views/save-feedback.tsx`
  line 37). The new component therefore uses it directly for both writes; no
  `TODO` fallback is needed.

## Backend contract

New route, mounted next to `handler.go` line 43:

```go
g.PUT("/products/visibility", h.SetVisibilityBulk)
```

Static segment, so no clash with `/products/:id/visibility`. Same permission
(`pos:products:write`, derived).

Request body: exactly one selector, plus `hidden`:

```json
{ "hidden": true, "ids": ["<uuid>", "..."] }
{ "hidden": false, "all": true, "search": "optional text" }
```

- `ids`: 1 to 500 UUIDs. Empty, missing, over 500, or any malformed UUID is 400.
- `all: true`: every live product of the tenant whose `name` contains `search`
  (case-insensitive `ILIKE`, escaping `%`, `_` and `\` in the user text and
  using `ESCAPE '\'`). Empty or missing `search` means every product. This must
  match what the UI list shows for `search[name]=<text>`.
- Both `ids` and `all`, or neither, is 400. Validation failures answer 400 via
  `httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", ...)`
  (`core/internal/httperr/httperr.go` lines 14-16). This is a deliberate use of
  the project-wide helper (already used in this package by `sync.go:278`), not
  the `echo.NewHTTPError` style of the neighbouring `SetVisibility`.
- One SQL statement, always scoped `tenant_id = $tenant AND deleted_at IS NULL`:
  `UPDATE product SET pos_hidden=$hidden, updated_at=now() WHERE ...`
  (for `ids`: `AND id = ANY($ids)`; for `all`: `AND ($search = '' OR name ILIKE '%' || $escaped || '%' ESCAPE '\')`).
  Other tenants' and soft-deleted products are never touched; `updated` counts
  only rows actually matched in scope (rows already at the target value still
  count: `RowsAffected` semantics, same as the single-row handler).
- Answer **200** `{"updated": <rows affected>}`.
- Keep `updated_at = now()`: the till's incremental bootstrap (`?since=`)
  detects changed products from it (`handler.go` `catalog`, lines 276-...).

## Frontend design

### Client

`core-front/apps/shell/src/pos/client.ts`, next to `setVisibility`:

```ts
setVisibilityBulk: (body: { hidden: boolean; ids?: string[]; all?: boolean; search?: string }) =>
  call<{ updated: number }>('PUT', '/products/visibility', body)
```

Add `'setVisibilityBulk'` to the `Pick<PosClient, ...>` of `SettingsProps.client`
in `Settings.tsx` (lines 61-62).

### New component `ProductsSection.tsx`

`core-front/apps/shell/src/pos/ui/ProductsSection.tsx` (+ `ProductsSection.test.tsx`),
rendered by `Settings.tsx` inside the existing
`<Section title={t('Products on the till')}>` instead of the current list.
`Settings.tsx` keeps the existing `!canHide` ("You can't change the products on
the till") and offline ("Connect to change the products on the till") messages
and renders `ProductsSection` only in the online + permitted branch. Delete
`allProducts()`, `READ_CAP` (line 25), `ProductRow` (if unused), the
`products`/`capped` state, the loading `useEffect` (lines 110-121), and the
"First 1000 shown" caption. `Settings.tsx` keeps a `refreshCatalog()` helper and
passes it (plus `client`) down; `toggle` moves into `ProductsSection` unchanged
in behaviour (optimistic local update, `trackSave`, then `refreshCatalog()`).

Props (exact shape decided in implementation, pinned by tests):

```ts
interface ProductsSectionProps {
  client: Pick<PosClient, 'setVisibility' | 'setVisibilityBulk'>
  refreshCatalog: () => Promise<void>
  onError?: (e: unknown) => void   // or reuse Settings' fail(); see plan
}
```

Decide in the plan: the component owns its `ErrorAlert` via a local `error`
state (simplest, mirrors `Settings`' `fail`) and a local success notice.
`Settings` keeps only the printer/pairing/reset error state.

Behaviour:

- **Data**: `listRecordsPage('product', { order: 'name', page, pageSize,
  search: q ? { name: q } : undefined })`, unwrapped with `unwrapActionResult`
  like today. Rows: `id`, `name`, `reference` (optional), `pos_hidden`
  (`null` or `false` = on the till).
- **Search bar**: `TextField`, placeholder `Search by name`, clear button,
  300 ms debounce. Changing the search or the page size resets to page 1.
- **Pagination**: MUI `TablePagination`, page sizes 10 / 25 / 50, default 25,
  controlled by the server `total`. When `totalEstimated` is true pass
  `count={-1}` (never use an estimate as a loop bound) and render the total
  through `formatTotal(total, totalEstimated)`.
- **Table**: columns checkbox, name, reference (if present on the record),
  "On the till" switch (same per-row `toggle` and optimistic update as today).
  Touch targets use the `TOUCH` min height already imported in `Settings.tsx`
  (imported from `./Collection`); all strings via `useT()` / `<T text=... />`.
- **Selection**: a `Set<string>` of ids kept across pages. Header checkbox
  selects/unselects the rows of the current page; indeterminate when partial.
  When the whole current page is selected **and** `total` is larger than the
  page, show a bar: "All {n} products on this page are selected.
  **Select all {total} products matching the search**". Clicking it switches to
  `allMatching` mode (selection count = `total`); "Clear selection" resets both
  the set and `allMatching`. Any change of search resets `allMatching` and the
  selection. (In `allMatching` mode the effective count shown is `total`, not
  `selected.size`.)
- **Bulk actions bar** (visible when something is selected): **Show on the
  till** and **Hide from the till**.
  - `ids` mode: send `{ hidden, ids: [...] }`. Above 500 selected ids, disable
    the buttons and show the hint "Select at most 500 products one by one, or
    use Select all matching".
  - `allMatching` mode: first open a confirmation `Dialog`
    ("This changes {total} products"), then send `{ hidden, all: true, search: q }`.
  - Both writes wrapped in `trackSave(...)` (already available, see above).
  - After success: `await refreshCatalog()` **once**, reload the current page,
    clear the selection, show a notice with `updated`
    (e.g. "{updated} products updated").
  - After failure: show the error through the existing `ErrorAlert`, keep the
    selection and `allMatching` state unchanged.
- Load errors (initial page / reload): same `ErrorAlert` handling; keep any
  existing rows rather than blanking the table on a failed reload (decide in
  implementation; initial load failure shows the error and an empty table).

## i18n

Add the new msgids to the POS module catalog (`core/modules/pos/i18n/pos.pot`)
and French translations (`core/modules/pos/i18n/fr.po`), following the existing
entries: `Search by name`, `Show on the till`, `Hide from the till`,
`Select all {total} products matching the search`, `Clear selection`,
`This changes {total} products`, plus the supporting strings introduced by the
implementation (page bar "All {n} products on this page are selected", the
>500 hint, the success notice, the "On the till" column header, the search
field label/aria if distinct from the placeholder). Interpolated strings keep
the `{total}` / `{n}` / `{updated}` placeholders exactly as written above.

## Docs / MCP / upgrade tool

- `docs/pos.md`: describe the Settings product list (paginated, searchable,
  bulk hide/show, "select all matching") in the setup/market-day or permissions
  area; the `pos:products:write` row (line 56) stays accurate.
- `core-front/CLAUDE.md` POS row (line 106): replace "lists `product` through
  `listRecords`" with the new behaviour: `ProductsSection` paginates through
  `listRecordsPage`, bulk-writes through `PUT /products/visibility`.
- MCP: **no impact** (see verified current state). Do not add the operation to
  any MCP test; do not touch `docs/mcp.md`.
- Upgrade tool: no schema change, no step needed (state it in the PR).

## Acceptance criteria

1. `PUT /api/v1/pos/products/visibility` exists, derives `pos:products:write`,
   validates exactly-one-selector / 1-500 UUIDs / malformed UUID (400),
   escapes `ILIKE` wildcards, scopes by tenant and `deleted_at IS NULL`, runs
   one `UPDATE` with `updated_at=now()`, answers 200 `{"updated": n}`.
2. `posClient.setVisibilityBulk` exists; the BFF forwards it unchanged.
3. Settings renders `ProductsSection` (no `allProducts` / `READ_CAP` /
   "First 1000 shown" remains); permission and offline messages unchanged.
4. Search debounces 300 ms and resets to page 1; `TablePagination` offers
   10/25/50 (default 25); estimated totals use `count={-1}` + `formatTotal`.
5. Per-row switches keep the old behaviour (`trackSave`, optimistic,
   `refreshCatalog`); selection survives page changes; header checkbox and
   "select all matching" bar work as specified; bulk actions send the exact
   bodies; `allMatching` requires the confirmation dialog; >500 ids disables
   bulk actions with the hint; success calls `refreshCatalog` once, reloads,
   clears selection, shows `updated`; failure keeps the selection.
6. i18n `pos.pot` + `fr.po`, `docs/pos.md`, `core-front/CLAUDE.md` updated.
7. No MCP or upgrade-tool change (documented as checked, not assumed).
8. Tests below pass; coverage floors unchanged (core ≥ 85%, front ≥ 80%).

## Test plan

- Go (`core/modules/pos/handler_test.go`, next to `TestVisibility` at line 203,
  reusing `call`, `seedProduct`, `setup`): bulk by ids (hide then show);
  `all` with and without `search` (including `%` and `_` in the text, and a
  backslash case); foreign-tenant ids untouched (`updated` = 0); soft-deleted
  product untouched; 400 for empty `ids`, >500 ids, `ids` + `all`, neither,
  malformed UUID; `updated` counts only in-scope rows. Permission denial is
  covered by the mount middleware, not by these handler tests (the `call`
  helper bypasses permission middleware, as today); do not claim otherwise.
- `ProductsSection.test.tsx`: request parameters for page / page size / search;
  debounce and reset to page 1; selection kept across pages; header checkbox
  states (checked / indeterminate / unchecked); "select all matching" bar and
  confirmation dialog; exact bodies sent to `setVisibilityBulk`; `refreshCatalog`
  called once on bulk success; error path keeps the selection; estimated total
  renders with `formatTotal` (`count={-1}` behaviour); per-row toggle still
  works.
- `Settings.test.tsx`: keep "the visibility switch calls the API and refreshes
  the catalog" green (update its mocked client to include `setVisibilityBulk`
  and its `@/lib/relation-actions` mock to include `listRecordsPage`); remove
  or replace the capped-list test ("says which permission is missing on a 403,
  and captions a capped list", lines 51-60) since the 1000-row loader is gone
  (keep the 403-permission-message half, driven through `listRecordsPage`).
- Run: targeted Go tests (`go test ./core/modules/pos/...`), targeted vitest
  (`ProductsSection.test.tsx`, `Settings.test.tsx`), then `make test` /
  `make test-front` as the environment allows.
