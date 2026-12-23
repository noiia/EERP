# POS Product List (Paginated, Searchable, Bulk-Selectable) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 1000-row, one-at-a-time "Products on the till" list in POS Settings with a server-paginated, searchable, bulk-selectable list backed by a new bulk visibility endpoint.

**Architecture:** One new Go handler `SetVisibilityBulk` (single tenant-scoped `UPDATE`, `ids` or `all` + escaped `ILIKE`) behind `PUT /api/v1/pos/products/visibility`; a thin `posClient.setVisibilityBulk`; a new `ProductsSection` component using `listRecordsPage` + `TablePagination` + a cross-page `Set` selection with an `allMatching` mode; `Settings.tsx` keeps only the section shell and its permission/offline gates. No schema change, no BFF change (catch-all), no MCP change (`pos` root is not admitted in `mcpbridge.New`).

**Tech Stack:** Go (Echo v5, pgx, `core/internal/httperr`), Next.js App Router + MUI + `@eerp/core-front` (Vitest), PostgreSQL.

**Spec:** `docs/superpowers/specs/2026-12-22-pos-product-list-design.md` (issue noiia/EERP#146). Branch `feat/pos-product-list`, stacked on `feat/save-feedback` (PR #143): `trackSave` / `SaveFeedbackHost` are already present, so writes use `trackSave` directly.

## Global Constraints

- Run shell commands with the `rtk` prefix; search with `rg`, never `grep`.
- Commits: `<type>(scope): <description>`. Do not commit unrelated files.
- Go tests are DB-backed: reuse `setup(t)`, `call(t, app, tenant, ...)`, `seedProduct` in `core/modules/pos/handler_test.go` (they clean up only their own rows). Run targeted Go tests via the repo's DB-backed harness (see Makefile `run-back-tests` / `test-back`); plain `go test` without a database will fail for these packages.
- Frontend tests run with vitest in `core-front` (e.g. `pnpm --filter shell vitest run <path>` or the repo's `make test-front` / `run-front-tests`).
- All user-facing strings through `useT()` / `<T text=... />`; new msgids in `core/modules/pos/i18n/pos.pot` and French translations in `core/modules/pos/i18n/fr.po`.
- Touch targets use `TOUCH` (`./Collection`) min height, as in `Settings.tsx`.
- Backend validation errors: 400 via `httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", ...)` (project-wide helper; already used in this package by `sync.go:278`). Success: 200 `{"updated": <int>}`.
- Bulk bounds: `ids` length 1-500; exactly one of `ids` / `all: true`; malformed UUID is 400. `all` mode escapes `%`, `_`, `\` and uses `ESCAPE '\'`; empty/missing `search` matches every live product of the tenant.
- Every write path: `UPDATE product SET pos_hidden=$hidden, updated_at=now() WHERE tenant_id=$tenant AND deleted_at IS NULL` (plus `id = ANY(...)` or the `ILIKE` predicate). One statement per request.
- Frontend: debounce 300 ms; page sizes 10/25/50, default 25; `totalEstimated` => `TablePagination count={-1}` and display via `formatTotal`. Search or page-size change resets to page 1. Selection is a `Set<string>` kept across pages. Bulk success calls `refreshCatalog()` exactly once, reloads the current page, clears selection, shows `updated`. Bulk failure keeps the selection. `allMatching` requires the confirmation `Dialog`.
- Do not touch `core/internal/mcpbridge/*`, `core/internal/app/mcp_test.go`, or `docs/mcp.md` (verified: `pos` root is not admitted; see spec "MCP").
- Do not touch the upgrade tool (no schema change).

## Review Focus

1. **Selector exclusivity and bounds** — `ids` + `all`, neither, empty `ids`, 501 ids, malformed UUID all answer 400 before any SQL runs (Task 1).
2. **`ILIKE` escaping parity** — `%`, `_`, `\` in the search text must not act as wildcards, and the predicate must match `search[name]=` results (Task 1 tests with `100%`, `a_b`, backslash names).
3. **Tenant / soft-delete scoping** — foreign-tenant and soft-deleted products never change; `updated` counts only in-scope rows (Task 1).
4. **Estimated totals never become loop bounds** — `count={-1}` when `totalEstimated`; the "select all matching" count uses `total`, and `allMatching` is reset on search change (Tasks 4-5).
5. **`refreshCatalog` exactly once** — per-row and bulk paths each call it once on success; error paths keep selection (Tasks 4-5 tests).

## File Structure

| File | Responsibility |
|---|---|
| `core/modules/pos/handler.go` | Mount `PUT /products/visibility`; implement `SetVisibilityBulk` |
| `core/modules/pos/handler_test.go` | Bulk visibility tests next to `TestVisibility` |
| `core-front/apps/shell/src/pos/client.ts` | Add `setVisibilityBulk` |
| `core-front/apps/shell/src/pos/ui/ProductsSection.tsx` (new) | Search, pagination, table, selection, bulk actions |
| `core-front/apps/shell/src/pos/ui/ProductsSection.test.tsx` (new) | Component tests |
| `core-front/apps/shell/src/pos/ui/Settings.tsx` | Render `ProductsSection`; delete `allProducts`/`READ_CAP` |
| `core-front/apps/shell/src/pos/ui/Settings.test.tsx` | Update mocks; keep visibility-switch test green; drop capped-list test |
| `core/modules/pos/i18n/pos.pot`, `core/modules/pos/i18n/fr.po` | New msgids + French translations |
| `docs/pos.md`, `core-front/CLAUDE.md` | Document new behaviour |

---

### Task 1: `SetVisibilityBulk` handler + tests

**Files:**
- Modify: `core/modules/pos/handler.go` (mount at line 43 area; handler next to `SetVisibility` at lines 133-151)
- Modify: `core/modules/pos/handler_test.go` (next to `TestVisibility`, line 203)

**Interfaces:**
- Produces: `func (h *Handler) SetVisibilityBulk(c *echo.Context) error` and route `PUT /api/v1/pos/products/visibility` deriving `pos:products:write`.
- Consumes: `tenantOf(c)`, `h.db.Exec`, `core/internal/httperr.Write`. Request struct: `Hidden bool \`json:"hidden"\``, `IDs []string \`json:"ids"\``, `All *bool \`json:"all"\`` (pointer distinguishes absent vs `false`), `Search string \`json:"search"\``.

- [ ] **Step 1: Write failing tests first (TDD).** Add to `handler_test.go`:
  - `TestSetVisibilityBulk_Ids`: seed two products (one `NULL`, one `false`); hide both by `ids`, assert 200 `{"updated":2}` and both `pos_hidden=true`; show one, assert `updated:1`. Foreign-tenant id in the list: `updated` counts only the caller's rows (assert `updated:1` when one id belongs to another tenant seeded via a second `uuid.New()` tenant — use a direct `INSERT` for the foreign row, mirroring `seedProduct`).
  - `TestSetVisibilityBulk_All`: seed `Apple`, `Apricot`, `Banana`; `all:true` with `search:"ap"` updates 2; with `search:""` updates all 3; `search:"AP"` is case-insensitive. Escape cases: seed `100% Juice` and `1000 Juice`, `search:"100%"` updates only `100% Juice`; seed `a_b` and `axb`, `search:"a_b"` updates only `a_b`; seed `back\slash` and `backslash`, `search:"back\\slash"` updates only the former.
  - `TestSetVisibilityBulk_SoftDeletedUntouched`: seed a product, `UPDATE product SET deleted_at=now()` (as `TestBootstrap_Since` does), bulk by `ids` and by `all` both leave `pos_hidden` unchanged and exclude it from `updated`.
  - `TestSetVisibilityBulk_Validation`: table-driven 400s — `ids: []`, `ids` with 501 entries (generate programmatically), `{"all":true,"ids":[...]}`, `{}`, `{"hidden":true}` (neither selector), malformed UUID `"not-a-uuid"`, malformed JSON body.
  - Assert response bodies decode to `struct{ Updated int \`json:"updated"\` }` and status is 200 for the success cases.
- [ ] **Step 2: Run the tests, confirm they fail** (route 404 / handler missing).
- [ ] **Step 3: Implement.** Mount `g.PUT("/products/visibility", h.SetVisibilityBulk)` immediately after line 43. Handler: `c.Bind` (400 on malformed body); reject both/neither selector, empty or >500 `ids`, unparseable UUIDs — all via `httperr.Write(..., http.StatusBadRequest, "VALIDATION_ERROR", ...)`. `ids` mode: parse to `[]uuid.UUID`, one `UPDATE ... WHERE id = ANY($ids) AND tenant_id=$tenant AND deleted_at IS NULL`. `all` mode: escape `\` first, then `%` and `_`, build `LIKE` pattern `"%"+escaped+"%"` and use `name ILIKE $pattern ESCAPE '\'`; empty search skips the name predicate entirely (or uses `''` pattern guarded by `($search='' OR ...)`). Answer `c.JSON(http.StatusOK, map[string]any{"updated": tag.RowsAffected()})`.
- [ ] **Step 4: Run targeted Go tests** for `./core/modules/pos/...` (`TestSetVisibilityBulk*`, plus existing `TestVisibility`) and confirm pass.
- [ ] **Step 5: Commit** `feat(pos): bulk product visibility endpoint`.

### Task 2: `posClient.setVisibilityBulk` (and BFF check)

**Files:**
- Modify: `core-front/apps/shell/src/pos/client.ts` (next to `setVisibility`, line 37)
- Verify only: `core-front/apps/shell/app/api/pos/[[...path]]/route.ts` (no change expected)

**Interfaces:**
- Produces: `posClient.setVisibilityBulk(body: { hidden: boolean; ids?: string[]; all?: boolean; search?: string }): Promise<{ updated: number }>`.

- [ ] **Step 1:** Add the method using `call<{ updated: number }>('PUT', '/products/visibility', body)`.
- [ ] **Step 2:** Verify the BFF: confirm by reading `route.ts` that `forward` handles `PUT` with a JSON body and no path whitelist, and `proxyPos` (`ApiClient.ts` lines 733-735) forwards any path. Add a route test case only if the existing `route.test.ts` pattern makes it trivial (a `PUT /products/visibility` forwarding assertion); otherwise record "no BFF change needed" and do not edit.
- [ ] **Step 3: Typecheck** the shell package (`tsc --noEmit` via the repo's usual script, or `pnpm --filter shell exec tsc --noEmit` if available); confirm no new errors.
- [ ] **Step 4: Commit** `feat(pos): add setVisibilityBulk to the POS client`.

### Task 3: `ProductsSection` component (TDD)

**Files:**
- Create: `core-front/apps/shell/src/pos/ui/ProductsSection.tsx`
- Create: `core-front/apps/shell/src/pos/ui/ProductsSection.test.tsx`
- Modify: `core-front/packages/core-front/src/views/index.ts` (export `total-format` so the shell can use `formatTotal` through the package — verified not currently exported: the barrel has no `total-format` line and `package.json` only exports `.` and `./server`)
- Test mock: `@/lib/relation-actions` providing `listRecordsPage` (returning `{ records, total, totalEstimated? }`); mock `client` prop with `setVisibility` / `setVisibilityBulk` `vi.fn()`s and a `refreshCatalog` `vi.fn()`.

**Interfaces:**
- Consumes: `listRecordsPage` (`@/lib/relation-actions`), `unwrapActionResult`, `trackSave`, `useT`, `T`, `ErrorAlert`, `formatTotal` (`@eerp/core-front`, after the barrel export above); `TOUCH` (`./Collection`); `PosClient` (`../client`).
- Produces: `export function ProductsSection({ client, refreshCatalog }: { client: Pick<PosClient, 'setVisibility' | 'setVisibilityBulk'>; refreshCatalog: () => Promise<void> })`. Owns `page`, `pageSize` (default 25), raw search input, debounced `q` (300 ms), rows, `total`, `totalEstimated`, `selected: Set<string>`, `allMatching: boolean`, `pending` flag, local `error` + `notice` state.

- [ ] **Step 1: Write failing tests first.** Cover, per spec test plan:
  - Calls `listRecordsPage('product', { order: 'name', page: 1, pageSize: 25 })` on mount; typing in the search field debounces 300 ms, then calls with `search: { name: q }` and `page: 1`; changing page size also resets to page 1.
  - Renders name, reference (when present), and a checked switch for `pos_hidden: null` / unchecked for `true`; per-row toggle calls `client.setVisibility(id, !onTill)`, updates the row optimistically, calls `refreshCatalog` once.
  - Selection persists across page changes; header checkbox checked / indeterminate / unchecked states; clicking header toggles only the current page.
  - Whole page selected and `total > pageSize` shows "All {n} products on this page are selected" + "Select all {total} products matching the search"; clicking it enters `allMatching`; "Clear selection" exits it and empties the set; changing search clears both.
  - Bulk in `ids` mode sends exactly `{ hidden, ids: [...] }`; >500 selected disables buttons and shows the hint; bulk in `allMatching` mode opens the confirmation Dialog ("This changes {total} products") and, on confirm, sends `{ hidden, all: true, search: q }`.
  - Success: `refreshCatalog` called once, page reloaded, selection cleared, notice shows `updated`. Failure: error shown, selection and `allMatching` preserved.
  - `totalEstimated: true` renders `formatTotal` output (`≈ ...`) and `TablePagination` receives `count={-1}` (assert via rendered pagination / accessible label or a DOM probe of the component's behaviour).
- [ ] **Step 2: Run vitest, confirm failures.**
- [ ] **Step 3: Implement** following the spec's frontend design: `TextField` (placeholder `Search by name`, clear button), `Table` with checkbox/name/reference/"On the till" switch columns, `TablePagination` (10/25/50), bulk bar, `allMatching` bar, confirmation `Dialog`. Wrap both writes in `trackSave`. Use `useT()` / `<T text=... />` for every string.
- [ ] **Step 4: Run `ProductsSection.test.tsx`** until green.
- [ ] **Step 5: Commit** `feat(pos): paginated, searchable, bulk-selectable ProductsSection`.

### Task 4: Integrate into `Settings.tsx`, remove the old loader

**Files:**
- Modify: `core-front/apps/shell/src/pos/ui/Settings.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Settings.test.tsx`

**Interfaces:**
- `SettingsProps.client` `Pick` becomes `Pick<PosClient, 'pairReader' | 'setVisibility' | 'setVisibilityBulk' | 'bootstrap' | 'sync'>`. `Settings` keeps a local `refreshCatalog` (existing `fetchCatalog` + `store.saveCatalog` + `onBoot`) and passes `{ client, refreshCatalog }` to `ProductsSection`.

- [ ] **Step 1:** Update `Settings.test.tsx` first: mock `@/lib/relation-actions` with `listRecordsPage` (instead of `listRecords`), add `setVisibilityBulk: vi.fn()` to the client fixture, keep "the visibility switch calls the API and refreshes the catalog" green (it now goes through `ProductsSection`); delete the capped-list half of the 403 test and keep the 403 permission-message half, driven by `listRecordsPage` rejecting with `ApiError` status 403. Confirm tests fail against the current `Settings`.
- [ ] **Step 2:** In `Settings.tsx`: delete `READ_CAP`, `allProducts()`, `ProductRow`, the `products`/`capped` state, the `allProducts` `useEffect` (lines 110-121), the inline `toggle`, and the old list rendering. Render `<ProductsSection client={client} refreshCatalog={refreshCatalog} />` in the online + `canHide` branch of the existing `<Section title={t('Products on the till')}>`; keep the `!canHide` and `!online` messages verbatim. Remove now-unused imports (`listRecords`, `unwrapActionResult` if unused, `FormControlLabel`, `Switch` if unused — check remaining usage before removing).
- [ ] **Step 3:** Run `Settings.test.tsx` + `ProductsSection.test.tsx`; confirm green.
- [ ] **Step 4: Commit** `refactor(pos): render ProductsSection in Settings, drop 1000-row loader`.

### Task 5: i18n catalogs + docs

**Files:**
- Modify: `core/modules/pos/i18n/pos.pot`, `core/modules/pos/i18n/fr.po`
- Modify: `docs/pos.md`
- Modify: `core-front/CLAUDE.md` (POS row, line 106)

- [ ] **Step 1:** Add every new msgid from `ProductsSection` to `pos.pot` and a French translation to `fr.po` (placeholders `{total}`, `{n}`, `{updated}` preserved; follow neighbouring entries' style). Use the repo's i18n extraction/regeneration flow if one exists (`rg "pos\.pot"` / `rg "msgmerge|extract"` in the Makefile and `core/modules/pos`); otherwise edit both files manually and verify with a diff review.
- [ ] **Step 2:** Update `docs/pos.md`: describe the paginated/searchable/bulk Settings product list; keep the `pos:products:write` permission row accurate. Do not touch `docs/mcp.md`.
- [ ] **Step 3:** Update the `core-front/CLAUDE.md` POS row: replace the `listRecords` sentence with `ProductsSection` (`listRecordsPage`, server pagination/search, bulk `PUT /products/visibility`).
- [ ] **Step 4:** Run the i18n / lint checks available in the repo (e.g. `msgfmt --check` on the `.po` if available, or the project's i18n test) and confirm no missing msgids.
- [ ] **Step 5: Commit** `docs(pos): document bulk product list, add i18n strings`.

### Task 6: Final verification

- [ ] **Step 1:** Targeted Go: `TestSetVisibilityBulk*` + `TestVisibility` in `core/modules/pos/...` (DB-backed harness).
- [ ] **Step 2:** Targeted vitest: `ProductsSection.test.tsx`, `Settings.test.tsx` (and `app/api/pos/[[...path]]/route.test.ts` if Task 2 added a case).
- [ ] **Step 3:** Full suites as the environment allows: `make test` (Go back + pdf + front + cron-builder, coverage gates) and/or `make test-front`. Record explicitly any suite that could not run (e.g. no Docker/PostgreSQL) instead of claiming it passed.
- [ ] **Step 4:** `rg` self-checks: no `READ_CAP`, `allProducts`, or "First 1000 shown" remains in `core-front/apps/shell/src/pos/`; `rg "setVisibilityBulk"` shows client + `Settings` Pick + `ProductsSection`; no diff in `core/internal/mcpbridge/`, `core/internal/app/mcp_test.go`, `docs/mcp.md`, or `tools/eerp-upgrade/`.
- [ ] **Step 5:** Open the PR against `feat/save-feedback` (stacked, per issue) with the checklist ticked, noting: MCP checked and not admitted (no impact), no schema/upgrade change, `httperr` used for bulk validation.
