# Accounting Wave 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the accounting backend: payment tolerances and event integration (#158), vendor-bill rules and credit-note polish (#159), sale issuing invoices through accounting with sale's invoice code removed (#157), and the `accounting.invoice` print report with send-by-email deltas (#160).

**Architecture:** Accounting keeps owning every invoice-like document. Wave 1/2 already shipped `RegisterPayment`, `Reverse`, `Send`, `CreateMove`/`Post`/`Cancel` and the legacy migration; this wave aligns their signatures and error codes with the issues, adds the missing `in_*` post rules, then rewires sale/event/POS/propertymanagement/devseed onto `account_move` and deletes sale's invoice tables. The print report is a view descriptor under `core/modules/accounting/reports/`, registered through a minimal accounting `FrontModule` that wave 4 extends.

**Tech Stack:** Go 1.27, `core/orm`, Postgres/PostGIS 18, Echo, TypeScript view descriptors (`core/modules/*/views/*.ts`), `testdb` harness.

**Spec:** GitHub issues #157, #158, #159, #160 (texts in the repo's issue tracker; design in `docs/superpowers/specs/2026-12-23-accounting-design.md`).

## Global Constraints

- Work on branch `feat/accounting-wave1`; commit and push after each reviewed task. PR #184 stays open against `dev`.
- Read `CLAUDE.md` (and `core-front/CLAUDE.md` for frontend tasks) before coding. Use `rg`, never `grep`. Handler errors go through `core/internal/httperr`. Logs through `zap` (`fmt`/`log` are blocked).
- DB tests: `testdb.Open(t)` + `testdb.MigrateModules`, seed under a fresh `uuid.New()` tenant, clean only your own rows. Always run tests with `-timeout`.
- Run `make test` before pushing (coverage floors: core and pdf-service 85%, frontend engine and shell 80%). Never lower a threshold or skip a test.
- Any schema change: state in the PR whether `tools/eerp-upgrade` needs a step and why, and run `make test-upgrade` (or `make test-upgrade-docker`). No task in this plan changes the schema.
- State the MCP impact in the PR (see "Keep MCP aligned with EERP" in `CLAUDE.md`). After code changes run `graphify update .`.
- Local DB testing: ephemeral PostGIS on `127.0.0.1:5435` only (never 5432), `TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc`; run package suites sequentially, `go test ./...` only as the final full check.

## Review Focus

- A `sale_sequence` or `sale_tax` row for a tenant with no company must never brick a boot (already fixed in wave 2; do not regress it when deleting sale code).
- `AcceptQuote` on a quote whose lines have no price-list match must still create a move (base variant price, `PriceLocked: true`).
- Deleting a payment on a cancelled move must be refused; deleting one on a posted move recomputes `payment_state` in the same transaction.
- A posted `in_invoice` without `partner_id`, or with a `vendor_reference` already used by a non-cancelled bill for the same partner, must not post.
- Old archived `sale.invoice` PDFs must still download from the move's chatter after the report rename (alias kept in `core/internal/reports/archive.go` `PersistedReports`).

---

### Task 1: Payment struct, tolerances, and exported `RegisterPayment` (#158 backend)

**Files:**
- Modify: `core/modules/accounting/payment.go`
- Test: `core/modules/accounting/payment_test.go`

**Interfaces:**
- Produces: `type Payment struct { Date time.Time; Amount float64; Method, Reference string; Provider *string }` and `func RegisterPayment(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID, p Payment) (uuid.UUID, error)` returning `ErrNotPosted`, `ErrOverpayment`, `ErrBadMethod` (package-level `var`s). Overpayment tolerance: `p.Amount > amount_residual + 0.005` refused; `recomputePaymentState` rounds `amount_residual` to 2 decimals and treats residual `<= 0.005` as `paid`.
- Consumes: existing `lockMoveRow`, `recomputePaymentState` internals in `payment.go`.

- [ ] **Step 1: Write the failing tests** — table-driven `TestRegisterPayment` (partial then full, overpayment by more than 0.005, overpayment within 0.005 accepted, draft move, cancelled move, bad method, provider stored on the row) in `payment_test.go`; update `TestRegisterPaymentExported` to the new signature.
- [ ] **Step 2: Run to verify failure** — `TEST_DSN=... go test ./modules/accounting/ -run TestRegisterPayment -count=1 -timeout 120s` (Expected: FAIL, new signature/struct missing).
- [ ] **Step 3: Implement** — keep the HTTP `CreatePayment` handler delegating to the new exported function inside `orm.Transact`; set `provider` from `p.Provider`; keep `company_id` from the move and default date to today when `p.Date` is zero.
- [ ] **Step 4: Run tests** — `TEST_DSN=... go test ./modules/accounting/ -count=1 -timeout 300s` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "feat(accounting): struct-based RegisterPayment with tolerance and provider"`

### Task 2: Payment route deltas and event integration (#158)

**Files:**
- Modify: `core/internal/app/app.go` (accounting payment route block)
- Modify: `core/modules/accounting/payment.go` (PUT code, DELETE cancelled guard)
- Modify: `core/modules/event/payment.go`, `core/modules/event/billing.go`
- Test: `core/modules/accounting/payment_test.go`, `core/modules/event/*_test.go`

**Interfaces:**
- Consumes: Task 1 `RegisterPayment`/`Payment`.
- Produces: `DELETE /api/v1/account_payment/:id` refuses 409 `NOT_POSTED` when the move is cancelled; `PUT` returns 405 `IMMUTABLE`; a `POST /api/v1/account_payment/:id/restore` route returns 405 (same `RefuseWrite` pattern as event/pos/warehouse). Event `ConfirmPayment` registers an `online` payment of the residual with provider = provider module name; `MarkPaid` registers a `cash` payment of the residual and keeps `paid_at` on the booking. No `// A5` TODO: event billing already moves to accounting in Task 5, so do the payment switch here on top of `accounting.CreateMove`/`Post` if Task 5 has landed, otherwise keep `sale.SetInvoiceStatus` only for the paid flag and add the `RegisterPayment` call — decide by reading `billing.go` first and state the choice in the task report.

- [ ] **Step 1: Write the failing tests** — `TestDeletePayment_OnCancelledMove` (409), `TestPaymentRestore_Refused` (405), event `TestConfirmPayment_RegistersOnlinePayment` and `TestMarkPaid_RegistersCash`.
- [ ] **Step 2: Run to verify failure** — `TEST_DSN=... go test ./modules/accounting/ ./modules/event/ -run 'Payment|MarkPaid|ConfirmPayment' -count=1 -timeout 300s`.
- [ ] **Step 3: Implement** — route/handler guards; event switches `sale.SetInvoiceStatus(..., "paid")` to `RegisterPayment` of `amount_residual` (read the residual from the move, not from the booking).
- [ ] **Step 4: Run tests** — `TEST_DSN=... go test ./modules/accounting/ ./modules/event/ -count=1 -timeout 600s` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "feat(event): payments through accounting.RegisterPayment"`

### Task 3: Vendor-bill post rules and credit-note error codes (#159)

**Files:**
- Modify: `core/modules/accounting/workflow.go` (`doPost`, `reverseMove`)
- Test: `core/modules/accounting/workflow_test.go`

**Interfaces:**
- Consumes: existing `reverseMove`, `Post` handler.
- Produces: `Post` on `in_*` moves requires `partner_id` (`ErrNoPartner` -> 422 `VALIDATION_ERROR` fields `["partner_id"]`); `vendor_reference` unique per (tenant, partner, `in_invoice`) among non-cancelled moves (`409 DUPLICATE_VENDOR_REFERENCE`); `due_date` defaults to `issue_date` when null at post. `Reverse` refusal code becomes `409 NOT_REVERSIBLE` (replacing `NOT_DRAFT`).

- [ ] **Step 1: Write the failing tests** — `TestReverse_Bill`, `TestReverse_RefusesDraftAndRefund`, `TestPostBill_RequiresPartner`, `TestPostBill_DuplicateVendorReference`, `TestPostBill_DefaultsDueDateToIssueDate`.
- [ ] **Step 2: Run to verify failure** — `TEST_DSN=... go test ./modules/accounting/ -run 'Reverse|PostBill' -count=1 -timeout 120s`.
- [ ] **Step 3: Implement** — rules inside `doPost` (single transaction, after the existing guards); reverse error code only.
- [ ] **Step 4: Run tests** — `TEST_DSN=... go test ./modules/accounting/ -count=1 -timeout 300s` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "feat(accounting): vendor-bill post rules and credit-note error codes"`

### Task 4: `LinePricer` interface and sale pricer exposure (#157 step 1, prerequisite)

**Files:**
- Modify: `core/modules/accounting/hooks.go` (or `external.go` if hooks live there)
- Modify: `core/modules/sale/` (new pricer file, e.g. `pricer.go`)
- Modify: `core/internal/app/app.go` (wire the pricer)
- Test: `core/modules/accounting/*_test.go` (reprice with pricer), `core/modules/sale/*_test.go`

**Interfaces:**
- Produces: `type LinePricer interface { PriceLine(ctx context.Context, ex orm.Executor, tenant, productID uuid.UUID, date time.Time) (unitPrice float64, ok bool) }` in accounting; `sale` exposes a pricer implementing it from price lists; `app.go` registers it via the existing hook-registration mechanism used for `OnLinesChanged`. `repriceMove` consults the pricer before falling back to the variant base price.

- [ ] **Step 1: Write the failing test** — reprice a draft out-move whose variant has a price-list entry dated before the move date: unit price comes from the price list, not the base price.
- [ ] **Step 2: Run to verify failure** — `TEST_DSN=... go test ./modules/accounting/ -run Reprice -count=1 -timeout 120s`.
- [ ] **Step 3: Implement** — interface, sale pricer, wiring, reprice fallback chain.
- [ ] **Step 4: Run tests** — `TEST_DSN=... go test ./modules/accounting/ ./modules/sale/ -count=1 -timeout 600s` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "feat(accounting): LinePricer hook, priced from sale price lists"`

### Task 5: Sale issues invoices through accounting, invoice code removed (#157 core)

**Files:**
- Modify: `core/modules/sale/module.go`, `handler.go`, `workflow.go`, `external.go`, `module.json`, `legacy_tax.go`, `product_tax.go`
- Modify: `core/internal/app/app.go` (delete `sale_line`/`sale_line_tax`/`/api/v1/invoice…` route blocks)
- Modify: `core/modules/event/billing.go`, `payment.go`, `booking.go`, `models.go`
- Test: `core/modules/sale/workflow_test.go`, `core/modules/event/billing_test.go`

**Interfaces:**
- Consumes: `accounting.CreateMove` (wave 1), `accounting.Post`, `accounting.Cancel`, Task 4 pricer.
- Produces: `AcceptQuote`/`convertQuote` create an `out_invoice` move (`OriginTable: "quote"`, `OriginID: &quote.ID`, `OriginRef: quote.Number`, lines `PriceLocked: true`), then copy `quote_recipient` rows into `account_move_recipient`. Quote lines fold percentage taxes from `account_product_tax` + `account_tax` instead of `product_tax`/`sale_tax`. `migrateProductTaxRates` stays in `sale.Migrate` but is guarded by existence of `sale_tax` and `product_tax` (already converted on any pre-accounting boot; residual unconverted `product.tax_rate` values on databases migrated by accounting first are dropped with the legacy tables — state this in the task report).

- [ ] **Step 1: Write the failing tests** — `TestAcceptQuote_CreatesAccountMove` (origin fields, locked prices, recipients copied); event: paid booking creates posted `out_invoice`, cancelling an unpaid booking cancels the move.
- [ ] **Step 2: Run to verify failure** — `TEST_DSN=... go test ./modules/sale/ ./modules/event/ -run 'AcceptQuote|Booking' -count=1 -timeout 300s`.
- [ ] **Step 3: Implement** — remove `Invoice`, `SaleLine`, `SaleTax`, `SaleLineTax`, `ProductTax`, `InvoiceRecipient` types and `orm.Register` calls; `module.json` depends `["warehouse", "accounting"]`; drop `"invoice"` from the `issuerColumns` loop and the `idx_invoice_recipient_unique`/`idx_product_tax_unique` DDL; delete invoice paths from `handler.go`/`workflow.go`/`external.go` (`docKind` quotes only); event switches `sale.CreateInvoice` -> `CreateMove` then `Post`, `releaseInvoice` -> `Cancel` (unpaid only), SQL joins `invoice` -> `account_move`; delete `reports.RegisterTarget("sale.invoice", …)` (keep `sale.quote`).
- [ ] **Step 4: Run tests** — `TEST_DSN=... go test ./modules/sale/ ./modules/event/ -count=1 -timeout 600s` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "refactor(sale): issue invoices through accounting, drop sale invoice code"`

### Task 6: POS, propertymanagement, warehouse tax joins (#157 steps 4, 5, 7)

**Files:**
- Modify: `core/modules/pos/handler.go` (+ tests), `core/modules/propertymanagement/` (Go + `views/*.ts`, `module.json`), `core/modules/warehouse/module.go`, `core/modules/warehouse/views/product_views.ts`
- Test: `core/modules/pos/handler_test.go`

**Interfaces:**
- Consumes: `account_product_tax`/`account_tax` tables (wave 1).
- Produces: POS bootstrap carries product taxes via `account_product_tax` (join on `tax_id`); propertymanagement reads `account_tax` (depends adds `"accounting"`); warehouse product views reference `account_product_tax`.

- [ ] **Step 1: Write the failing test** — POS bootstrap still carries product taxes (extend existing bootstrap test to assert the tax rows come from `account_product_tax`).
- [ ] **Step 2: Run to verify failure** — `TEST_DSN=... go test ./modules/pos/ -run Bootstrap -count=1 -timeout 300s`.
- [ ] **Step 3: Implement** — join/entity renames only; no behavior change.
- [ ] **Step 4: Run tests** — `TEST_DSN=... go test ./modules/pos/ ./modules/propertymanagement/ ./modules/warehouse/ -count=1 -timeout 600s` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "refactor: POS, propertymanagement and warehouse read accounting taxes"`

### Task 7: Devseed, frontend dev-seed, and test sweep (#157 steps 6, 8, 9)

**Files:**
- Modify: `core/internal/devseed/seed.go`, `groups.go`, `graphs.go`, `pictures.go`
- Modify: `core-front/apps/shell/src/lib/dev-seed.ts` (+ its test)
- Fix: every test referencing old tables found by `rg -l "sale_tax|sale_line|product_tax|\binvoice\b" core core-front` (includes `core/internal/app/app_flows_test.go`, `website_test.go`, `mcp_test.go`, `core/orm/qcache/qcache_test.go`, `core/internal/searchindex/policy_test.go`)

**Interfaces:**
- Produces: devseed inserts accounting tables/columns (seeded invoices `state = 'posted'`, numbered `INV-…`, `move_type = 'out_invoice'`, `company_id` set); group key stays `invoices`. Frontend dev-seed creates `account_tax`/`account_product_tax`/`account_move` and posts via `POST /api/v1/account_move/:id/post`.

- [ ] **Step 1: Inventory** — run the `rg` above and record the file list in the task report; fix tests first (they are the acceptance net).
- [ ] **Step 2: Implement** — devseed + frontend dev-seed renames; run the affected package suites as each area lands.
- [ ] **Step 3: Acceptance check** — `rg -n "\bsale_line\b|\bsale_tax\b|\bproduct_tax\b|FROM invoice|JOIN invoice" core --type go` only hits `legacy.go` and tests of it; `make test` and `make test-upgrade` green (with `make test-upgrade-docker` if the docker variant is required by the Makefile).
- [ ] **Step 4: Commit** — `git commit -m "refactor(devseed): seed accounting tables, drop legacy invoice seeding"`

### Task 8: `accounting.invoice` print report and send deltas (#160)

**Files:**
- Create: `core/modules/accounting/reports/invoice_report.ts`, `core/modules/accounting/reports/document_parts.ts` (port of `core/modules/sale/reports/`)
- Create: `core/modules/accounting/views/accounting_views.ts` (minimal `FrontModule` named `accounting` with `reports: [invoiceReport]`, extended by wave 4)
- Modify: `core/modules/sale/views/sale_views.ts` (remove sale invoice report registration), `core/modules/accounting/workflow.go` (send code `NOT_SENDABLE`, partner-contact email fallback)
- Test: `core/modules/accounting/reports/invoice_report.test.ts` (four titles), `core/modules/accounting/workflow_test.go`

**Interfaces:**
- Produces: report descriptor `name: 'accounting.invoice'`, entity `account_move`, lines from `account_move_line` (`name`), totals `amount_untaxed`/`amount_tax`/`amount_total`, partner block from `partner_*`; title by `move_type`: Invoice / Credit note / Bill / Refund. `Send` refuses non-posted/non-`out_*` with 409 `NOT_SENDABLE`; recipients fall back to the partner contact's email when `partner_email` is empty.

- [ ] **Step 1: Write the failing tests** — report descriptor test asserting the four titles and entity/line fields; Go `TestSend_PostedInvoice` (mails queued, `is_sent`, archive row present) and `TestSend_RefusesDraftAndBill` (409 `NOT_SENDABLE`).
- [ ] **Step 2: Run to verify failure** — front test via the shell package test command from `core-front/CLAUDE.md`; `TEST_DSN=... go test ./modules/accounting/ -run TestSend -count=1 -timeout 300s`.
- [ ] **Step 3: Implement** — port the report, wire the minimal `FrontModule`, remove the sale invoice report registration, send deltas. Keep `PersistedReports` alias for `sale.invoice` (old PDFs).
- [ ] **Step 4: Run tests** — `make test` (Expected: PASS).
- [ ] **Step 5: Commit** — `git commit -m "feat(accounting): accounting.invoice print report and send deltas"`

### Task 9: Wave 3 verification

- [ ] **Step 1:** `TEST_DSN=... go test ./... -count=1 -timeout 1200s` on a fresh `poc` database (Expected: all PASS).
- [ ] **Step 2:** `make test` and `make test-upgrade` green; `graphify update .`.
- [ ] **Step 3:** Push; watch PR #184 CI (`gh pr checks 184`) to green and fix red jobs before reporting.
