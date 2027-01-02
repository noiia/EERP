# Accounting Wave 4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Accounting app frontend (moves, lines, payments, taxes, menus, i18n, graph presets) and the accounting documentation (#161, #162).

**Architecture:** View descriptors only, following `core/modules/sale/views/*.ts` patterns and the engine's `runAction` dialog mechanism. Wave 3 created the minimal accounting `FrontModule` with the print report; this wave extends it with the full UI. Docs are a new ADR (056, next free number), a guide, and the `CLAUDE.md`/`docs/mcp.md` updates.

**Tech Stack:** TypeScript view descriptors, Vitest, Go presets (`core/modules/warehouse/presets.go` pattern), Markdown (MkDocs-compatible).

**Spec:** GitHub issues #161 and #162; design in `docs/superpowers/specs/2026-12-23-accounting-design.md`.

## Global Constraints

- Work on branch `feat/accounting-wave1`; commit and push after each reviewed task. PR #184 stays open against `dev`.
- Read `CLAUDE.md` and `core-front/CLAUDE.md` before coding. Use `rg`, never `grep`. Handler errors go through `core/internal/httperr`. Logs through `zap` (`fmt`/`log` are blocked).
- Run `make test` before pushing (coverage floors: core and pdf-service 85%, frontend engine and shell 80%). Never lower a threshold or skip a test.
- No schema changes in this wave: no `tools/eerp-upgrade` step needed; state this in the PR. No MCP change (presentation only).
- After code changes run `graphify update .`.
- Local DB testing: ephemeral PostGIS on `127.0.0.1:5435` only (never 5432), `TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc`; run package suites sequentially.

## Review Focus

- A draft `out_*` move's Post button must not appear on posted/cancelled moves, and Register payment must hide once `payment_state = paid` (state/type-driven visibility, tested).
- The Bills list create must default `move_type = in_invoice` (form context default), while Invoices defaults to `out_invoice`.
- Register payment dialog defaults amount to `amount_residual`, date to today, and POSTs to `/api/v1/account_payment`.
- Removing sale's invoice views must not leave the sale menu's Invoices entry dead: it links to `/accounting/invoices/list`, and the quote Accept button opens the created move.
- i18n: every new msgid exists in `accounting.pot` and `fr.po` (no untranslated-only strings shipped).

---

### Task 1: Accounting move views, lines, payments, taxes (#161 steps 1)

**Files:**
- Create: `core/modules/accounting/views/move_views.ts`, `move_line_views.ts`, `payment_views.ts`, `tax_views.ts`
- Modify: `core/modules/accounting/views/accounting_views.ts` (extend the minimal FrontModule from wave 3: `dashboardRoute` first, menus Customers/Vendors/Payments/Configuration)
- Test: `core/modules/accounting/views/accounting_views.test.ts` (pattern `core/modules/sale/views/sale_views.test.ts`)

**Interfaces:**
- Consumes: wave 3 `FrontModule` (name `accounting`, reports `[invoiceReport]`), engine view-descriptor API, `runAction` dialog pattern (`rg "runAction" core/modules/*/views`).
- Produces: routes `/accounting/invoices/list` (filter `in[move_type]=out_invoice,out_refund`), `/accounting/bills/list` (`in_invoice,in_refund`), `/accounting/invoices/:id`, `/accounting/bills/:id` (permission `account_move:account_move:read`), `/accounting/payments`, `/accounting/taxes`. Form header buttons: Post (draft), Send by email (posted `out_*`), Register payment (posted, `payment_state != paid`), Add credit note (posted `out_invoice`/`in_invoice`, opens the created move), Cancel, Update prices (draft `out_*`), Print. Partner field labelled Customer or Vendor by `move_type`; `vendor_reference` visible on `in_*`; status bar on `state`; read-only badge for `payment_state`.

- [ ] **Step 1: Write the failing tests** — `accounting_views.test.ts`: routes and filters, button visibility per state/type, Bills create defaults `move_type = in_invoice`, Register payment dialog posts `{move_id, date, amount, method, reference}` to `/api/v1/account_payment` with amount defaulting to `amount_residual`.
- [ ] **Step 2: Run to verify failure** — the accounting views test command from `core-front/CLAUDE.md` (Expected: FAIL, modules missing).
- [ ] **Step 3: Implement** — port the invoice form from `core/modules/sale/views/invoice_views.ts` with the deltas above; `move_line_views.ts` one2many page "Lines" with taxes tags filtered on `type_tax_use` by move direction; `payment_views.ts` list + one2many "Payments" (read-only rows with delete); `tax_views.ts` port of `sale_tax_views.ts` with field `type_tax_use`.
- [ ] **Step 4: Run tests** — accounting views tests + `core-front` typecheck (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "feat(accounting): Accounting app screens (moves, lines, payments, taxes)"`

### Task 2: Product form extension and sale/event view cleanup (#161 step 2)

**Files:**
- Modify: warehouse product form extension (`/warehouse/products/:id`) — add "Customer taxes" (`account_product_tax`, filter `type_tax_use=sale`) and "Vendor taxes" (`account_product_supplier_tax`, filter `type_tax_use=purchase`); remove sale's `productTaxesOperations`
- Modify: `core/modules/sale/views/` — remove `invoice_views.ts`, `sale_line_views.ts`, `sale_tax_views.ts`, `product_tax_views.ts` and their routes; sale menu Invoices entry links to `/accounting/invoices/list`; quote Accept button opens `/accounting/invoices/:id` of the created move
- Modify: `core/modules/event/views/` — booking invoice links point to `/accounting/invoices/:id`
- Test: `core/modules/sale/views/sale_views.test.ts` (update), event view tests

**Interfaces:**
- Consumes: Task 1 routes.
- Produces: no sale invoice UI remains; `sale/reports/invoice_report.ts` and its print action (left by wave 3) are removed with the invoice views.

- [ ] **Step 1: Write the failing tests** — sale view test asserting no invoice routes remain and the menu entry targets `/accounting/invoices/list`; quote Accept navigation assertion.
- [ ] **Step 2: Run to verify failure** — sale views test command (Expected: FAIL).
- [ ] **Step 3: Implement** — deletions and link updates; warehouse product form extension.
- [ ] **Step 4: Run tests** — sale + event view tests, `core-front` typecheck (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "refactor(frontend): drop sale invoice views, product tax fields on accounting tables"`

### Task 3: Accounting i18n and graph presets (#161 steps 3-4)

**Files:**
- Create: `core/modules/accounting/i18n/accounting.pot`, `core/modules/accounting/i18n/fr.po`
- Create: `core/modules/accounting/presets.go` (pattern `core/modules/warehouse/presets.go`)
- Test: none new (presets covered by existing preset registration tests pattern; add a Go test only if the pattern has one)

**Interfaces:**
- Produces: graph presets "amount invoiced by month" and "bills by vendor", registered from the accounting module; every msgid used by Tasks 1-2 views present in `.pot` and translated in `fr.po`.

- [ ] **Step 1: Implement** — extract msgids from the new views into the `.pot`, translate into `fr.po` (match the tone of neighbouring `fr.po` files); write `presets.go`.
- [ ] **Step 2: Verify** — `make test` frontend + `go vet ./modules/accounting/` (Expected: PASS).
- [ ] **Step 3: Commit** — `git commit -m "feat(accounting): i18n and graph presets"`

### Task 4: Accounting documentation (#162)

**Files:**
- Create: `docs/adr/ADR-056-accounting-moves.md`, `docs/accounting.md`
- Modify: `CLAUDE.md`, `docs/mcp.md`
- Create: GitHub follow-up issue (via `gh issue create`) to drop the `legacy_*` tables one release later with an upgrade step

**Interfaces:**
- Produces: ADR-056 (context, approaches A/B/C, why B, immutable archive alias, consequences: direct-start floor, legacy tables dropped one release later); guide with move types, lifecycle Mermaid state diagram, numbering, payments, credit notes, `CreateMove`/`OnLinesChanged` example, pitfalls (drafts have no number; overdue is a filter, not a state); `CLAUDE.md` sale paragraph invoice parts replaced + new `core/modules/accounting` paragraph + `internal/reports`/`dbmanage` `sale.invoice` mentions updated; `docs/mcp.md` invoice examples -> `account_move`.

- [ ] **Step 1: Implement** — write ADR + guide from the design spec and the shipped code (verify signatures against `core/modules/accounting/external.go` and `hooks.go`); update `CLAUDE.md`/`docs/mcp.md`.
- [ ] **Step 2: Verify** — Markdown links resolve (spot-check ADR/guide cross-links and MkDocs-compatible syntax); `rg "sale.invoice" docs/ CLAUDE.md` only where the alias is intentional.
- [ ] **Step 3: Create the follow-up issue** — `gh issue create` for dropping `legacy_*` tables one release later, labelled accounting.
- [ ] **Step 4: Commit** — `git commit -m "docs(accounting): ADR-056, guide, CLAUDE.md and MCP docs"`

### Task 5: Wave 4 verification

- [ ] **Step 1:** `make test` green (core, pdf, ocr, front, cron-builder).
- [ ] **Step 2:** `graphify update .`; push; watch PR #184 CI (`gh pr checks 184`) to green and fix red jobs before reporting.
- [ ] **Step 3:** Manual smoke (record in final report): create a bill, add a line, post, register a partial payment, add a credit note — via the running app if a dev server can be started locally, otherwise state that it was not exercised and why.
