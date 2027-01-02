# Accounting Wave 1 (Backend Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `accounting` Go module backend core (moves, lines, taxes, sequences, post/cancel/send/reprice/reverse, payments, exported hooks) with all four move types, without frontend, legacy migration, or rewiring of sale/event/propertymanagement.

**Architecture:** A new Go module `core/modules/accounting` following the `sale`/`warehouse` patterns: Go struct entities registered with `orm.Register`, custom handlers mounted in `core/internal/app/app.go`, workflow actions in the same transaction as the state change, and package-level exported hooks (`CreateMove`, `Post`, `Cancel`, `RegisterPayment`, `NextNumber`, `ResolveTaxes`, `OnLinesChanged`) for later modules. Numbering happens at post, not at create. Lines snapshot the variant and inherit product taxes by direction (`out_*` customer taxes, `in_*` vendor taxes).

**Tech Stack:** Go, Postgres, `core/orm`, Echo, `testdb` integration harness (`core/internal/testdb`).

**Spec:** `docs/superpowers/specs/2026-12-23-accounting-design.md` (module, data model, behavior, hooks sections only; the data-migration, frontend, and report-aliasing sections are explicitly out of scope for this wave).

## Global Constraints

- Wave 1 is backend only: no `views/`, no `package.json`, no `vitest.config.ts`, no i18n files. `module.json` uses `"static_files": {}`.
- `module.json`: `name: "accounting"`, `type: "go"`, `app_mode: true`, `depends: ["company", "contact", "warehouse"]`, `menu_icon: "scale-balanced"`, `auto_install: true`.
- Move types: `out_invoice`, `out_refund`, `in_invoice`, `in_refund`. Sequence prefixes: `out_invoice` → `INV`, `out_refund` → `RINV`, `in_invoice` → `BILL`, `in_refund` → `RBILL`. Format `PREFIX-YYYY-NNNN` (at least 4 digits), one sequence per `(tenant_id, company_id, kind, year)`.
- States: `draft` → `posted` → `cancelled` (cancelled is final, no reset). `payment_state`: `not_paid` | `partial` | `paid`.
- Server-owned, client-immutable on `account_move`: `move_type`, `company_id`, `number`, `state`, `is_sent`, `payment_state`, `amount_untaxed`, `amount_tax`, `amount_total`, `amount_paid`, `amount_residual`. `company_id` comes from the caller's active company (`company.Repository.ResolveActive`), never from the body.
- Error codes (all through a `refuse`/`reply` helper ported from `sale/workflow.go`, using `core/internal/httperr`): `NOT_DRAFT` 409 (line/move write or action on a non-draft), `NO_LINES` 422 (post with no live lines), `NOT_POSTED` 409 (payment on a non-posted move), `HAS_PAYMENTS` 409 (cancel a posted move with a live payment), `OVERPAYMENT` 422 (payment amount > `amount_residual`), `NOT_FOUND` 404, `NOT_OUT_MOVE` 409 (reprice on an `in_*` move). Cross-tenant access is a 404.
- Lines of a non-draft move are read-only (409 `NOT_DRAFT`). Delete of a move is draft-only (409 `NOT_DRAFT`).
- `account_sequence` is `WithExcluded()` (no HTTP surface). `account_payment` PUT answers 405; DELETE soft-deletes and recomputes the move in the same transaction.
- `OnLinesChanged` callbacks run in the same transaction after any line write, post, cancel, or reverse.
- Ruling: price-list pricing is deferred. `account_move_line.price_list_id` and `price_locked` exist as read-only columns, but wave 1 prices from the variant base price only (no `sale` dependency: `sale` will depend on `accounting` later). `price_locked` lines are skipped by reprice. Recorded here so implementers do not invent a `sale` import.
- Ruling: `Send` uses the `PDFSource` interface ported from `sale/workflow.go`; when `pdfs` is nil, email is sent without the PDF attachment (same as sale).
- Tests: pure unit tests need no DB (`cd core && go test ./modules/accounting/...`). DB tests use `testdb.Open` + `testdb.MigrateModules(t, app, "auth", "company", "settings", "contact", "mail", "chatter", "warehouse", "accounting")` and are skipped without `TEST_DSN`/`CONFIG`. To run DB tests locally: `POSTGRES_PASSWORD=<local-only> docker compose up -d --wait db` then `TEST_DSN=postgres://postgres:<same>@127.0.0.1:5432/poc go test ./modules/accounting/...` from `core/` (never commit the password or a `.env`).
- Commit after each task with the task's message; push `feat/accounting-wave1` after each reviewed task.

## Review Focus

1. Posting twice or posting a concurrent edit must not mint two numbers: the state transition and the sequence upsert run in one transaction guarded by `state = 'draft'`.
2. A payment exceeding `amount_residual` by rounding, or a second payment racing the first, must not drive `amount_residual` negative: validate `0 < amount <= amount_residual` inside the transaction that recomputes.
3. Cancelling a posted move with a payment that was soft-deleted must succeed (only live payments block), and cancelling must not reset `amount_paid`.
4. A line write on a posted move must be refused before any tax/link side effects, not after.
5. `ResolveTaxes` with duplicate ids must keep both occurrences (a tax linked twice counts twice), and dangling ids are ignored, matching sale behavior.

---

### Task 1: Module skeleton and data model

**Files:**
- Create: `core/modules/accounting/module.json`
- Create: `core/modules/accounting/module.go`
- Modify: `core/modules/all/all.go`
- Test: `core/modules/accounting/module_test.go`

**Interfaces:**
- Produces: structs `AccountMove`, `AccountMoveLine`, `AccountMoveLineTax`, `AccountMoveRecipient`, `AccountTax`, `AccountProductTax`, `AccountProductSupplierTax`, `AccountPayment`, `AccountSequence` (table names derive from the struct names). `(*accountingModule).Register() error`, `(*accountingModule).Migrate(ctx, db) error`, `Name() string` returning `"accounting"`.

- [ ] **Step 1: Write the failing test**

`module_test.go`: `TestRegisterRegistersTenantID` calls `(&accountingModule{}).Register()`, then for each of `account_move`, `account_move_line`, `account_move_line_tax`, `account_move_recipient`, `account_tax`, `account_product_tax`, `account_product_supplier_tax`, `account_payment` asserts `orm.MigrationFieldsForTable(table)` contains `tenant_id` (copy the pattern from `core/modules/sale/module_test.go`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd core && go test ./modules/accounting/...`
Expected: FAIL (package does not exist).

- [ ] **Step 3: Implement `module.json` and `module.go`**

Structs, mirroring `sale/module.go` (embed `model.BaseModel`, `db` tags, `json` tags on every field a handler will `c.Bind()` onto):

- `AccountMove`: `MoveType string` (`move_type`), `CompanyID uuid.UUID` (`company_id,index`), `Number string`, `State string`, `IsSent *bool`, `PaymentState string`, `PartnerID *uuid.UUID`, `PartnerName string`, `PartnerEmail string`, partner address 7 columns (`PartnerAddressNumber *int`, `PartnerAddressComplement string`, `PartnerAddressStreet string`, `PartnerAddressZipCode string`, `PartnerAddressCity string`, `PartnerAddressState string`, `PartnerAddressCountry string`), `IssueDate/DueDate/DeliveryDate *time.Time`, `PricingDate *string`, `Subject string`, `Reference string`, `VendorReference string`, `OriginTable string`, `OriginID *uuid.UUID`, `OriginRef string`, `ReversedMoveID *uuid.UUID`, `AmountUntaxed/AmountTax/AmountTotal/AmountPaid/AmountResidual *float64`, `PaymentMethod string`, `PaymentTerms string`, `LegalNotice string`, `Logo *bool`, `IssuerName *string`, issuer address 7 columns (`*int`/`*string`), `IssuerPhone *string`, `IssuerEmail *string`.
- `AccountMoveLine`: `MoveID uuid.UUID`, `VariantID uuid.UUID`, `Name string`, `Quantity float64`, `UomID *uuid.UUID`, `Unit string`, `UnitPrice float64`, `TaxRate float64`, `Subtotal float64`, `Total float64`, `PriceListID *uuid.UUID`, `PriceLocked *bool`.
- `AccountMoveLineTax`: `MoveLineID uuid.UUID`, `TaxID uuid.UUID`.
- `AccountMoveRecipient`: `MoveID uuid.UUID`, `ContactID uuid.UUID`.
- `AccountTax`: `Name string`, `Kind string`, `Rate float64`, `Amount float64`, `TypeTaxUse string`, `Rank int`.
- `AccountProductTax` / `AccountProductSupplierTax`: `ProductID uuid.UUID`, `TaxID uuid.UUID`.
- `AccountPayment`: `MoveID uuid.UUID`, `CompanyID uuid.UUID`, `Date *time.Time`, `Amount float64`, `Method string`, `Reference string`, `Provider *string`.
- `AccountSequence`: `TenantID uuid.UUID`, `CompanyID uuid.UUID`, `Kind string`, `Year int`, `Last int` (no `BaseModel`; plain struct with `db` tags).

`Register()`: register each entity with `orm.Register[...]`; `AccountMove` with `WithReadOnlyFields("move_type", "company_id", "number", "state", "is_sent", "payment_state", "amount_untaxed", "amount_tax", "amount_total", "amount_paid", "amount_residual")`; `AccountMoveLine` with `WithReadOnlyFields("price_list_id", "price_locked", "subtotal", "total")`; `AccountTax` with `WithDefaultedFields("rank", "type_tax_use")`; `AccountSequence` with `WithExcluded()`.

`Migrate(ctx, db)`: idempotent DDL — `CREATE TABLE IF NOT EXISTS account_sequence (...)` with primary key `(tenant_id, company_id, kind, year)`; partial unique indexes `idx_account_move_recipient_unique` on `account_move_recipient(move_id, contact_id)`, `idx_account_product_tax_unique` on `account_product_tax(product_id, tax_id)`, `idx_account_product_supplier_tax_unique` on `account_product_supplier_tax(product_id, tax_id)` (all `WHERE deleted_at IS NULL`); `ALTER TABLE account_tax ALTER COLUMN rank SET DEFAULT 0` and `ALTER COLUMN type_tax_use SET DEFAULT 'sale'` (auto-migration creates the columns without defaults; the statement is a no-op-safe repeat).

Add `_ "core/modules/accounting"` to `core/modules/all/all.go` (alphabetical position).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd core && go test ./modules/accounting/...`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting core/modules/all/all.go
git commit -m "feat(accounting): module skeleton and data model"
git push -u origin feat/accounting-wave1
```

---

### Task 2: Sequences and exported `NextNumber`

**Files:**
- Create: `core/modules/accounting/sequence.go`
- Test: `core/modules/accounting/sequence_test.go`

**Interfaces:**
- Consumes: `AccountSequence` (Task 1).
- Produces: `func NextNumber(ctx context.Context, ex orm.Executor, tenant, company uuid.UUID, kind string, at time.Time) (string, error)` (exported, any kind; unknown kinds error). `func formatNumber(prefix string, year, n int) string`.

- [ ] **Step 1: Write the failing tests**

- Unit: `TestFormatNumber` asserts `formatNumber("INV", 2026, 1) == "INV-2026-0001"` and `formatNumber("RBILL", 2026, 12345) == "RBILL-2026-12345"`.
- DB: `TestNextNumberIncrementsPerCompanyYearAndKind` uses a local helper `newSequenceFixture` defined in this file (`testdb.Open` + `MigrateModules(t, app, "accounting")`, cleanup `account_sequence` by tenant). Do not name it `newAccountingFixture` — Task 4 defines that shared helper. Assert: first `out_invoice` call returns `INV-2026-0001`, second returns `INV-2026-0002`; a different kind (`in_invoice`) starts at `BILL-2026-0001`; a different company starts at `INV-2026-0001`; unknown kind errors.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./modules/accounting/ -run 'TestFormatNumber|TestNextNumber'`
Expected: FAIL (undefined symbols).

- [ ] **Step 3: Implement `sequence.go`**

Port `core/modules/sale/sequence.go`: same atomic `INSERT ... SELECT ... ON CONFLICT (tenant_id, company_id, kind, year) DO UPDATE SET last = last + 1 RETURNING last`, but without the seed-from-documents-table step (accounting numbers only ever come from this sequence, and `number` is empty while draft). `sequenceKinds` maps the four move kinds to prefixes `INV`/`RINV`/`BILL`/`RBILL`; any other kind is accepted with prefix `strings.ToUpper(kind)` only if the caller passes a kind already in the map — no, keep it strict: unknown kind returns an error, and `NextNumber` documents that other modules register their own kind by adding it to `sequenceKinds` (same map sale uses). The INSERT targets `account_sequence` directly (no document-table `FROM`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && go test ./modules/accounting/ -run 'TestFormatNumber|TestNextNumber'`
Expected: PASS (DB test skips without `TEST_DSN`/`CONFIG`).

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting/sequence.go core/modules/accounting/sequence_test.go
git commit -m "feat(accounting): yearly numbering sequences"
git push
```

---

### Task 3: Tax computation, `ResolveTaxes`, and product-tax selection

**Files:**
- Create: `core/modules/accounting/taxes.go`
- Test: `core/modules/accounting/taxes_test.go`

**Interfaces:**
- Consumes: `AccountTax`, `AccountProductTax`, `AccountProductSupplierTax` (Task 1).
- Produces: `func ComputeLineTotal(base float64, taxes []AccountTax, included bool) (subtotal, total float64)`; `func ResolveTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, ids []uuid.UUID) ([]AccountTax, error)`; `func ProductTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, productID uuid.UUID, moveType string) ([]AccountTax, error)` (returns customer taxes for `out_*`, vendor taxes for `in_*`, in junction-row order).

- [ ] **Step 1: Write the failing tests**

- Unit (port the `ComputeLineTotal` cases from `core/modules/sale/handler_test.go`, adapted to `AccountTax`): percentage tax excluded (`base 100`, 20% → `subtotal 100, total 120`); fixed tax (`base 100`, fixed 5 → `100, 105`); rank cascade (rank 0: 10% then rank 1: 20% on `110` → `subtotal 100, total 132`); same-rank taxes summed on the same base; tax-included back-solve (`base 120`, 20% included → `subtotal 100, total 120`); duplicate tax ids count twice.
- DB: `TestResolveTaxesPreservesOrderAndDuplicates` inserts two taxes, resolves `[t1, t2, t1, dangling]` and asserts order `[t1, t2, t1]` (dangling ignored). `TestProductTaxesByDirection` inserts one customer and one vendor tax for a product and asserts `out_invoice` returns only the customer tax and `in_invoice` only the vendor tax.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./modules/accounting/ -run 'TestComputeLineTotal|TestResolveTaxes|TestProductTaxes'`
Expected: FAIL (undefined symbols).

- [ ] **Step 3: Implement `taxes.go`**

Port `taxLevels`/`ComputeLineTotal` from `sale/handler.go` (rank ascending, same-rank summed, percentage on rank base, fixed added once, included mode back-solves the subtotal). `ResolveTaxes` uses one `id = ANY($1)` query (like sale) and reorders by the input ids, keeping duplicates. `ProductTaxes` joins `account_product_tax` (or `account_product_supplier_tax` for `in_*`) to `account_tax` by tenant, live rows only; unknown move types error.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && go test ./modules/accounting/ -run 'TestComputeLineTotal|TestResolveTaxes|TestProductTaxes'`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting/taxes.go core/modules/accounting/taxes_test.go
git commit -m "feat(accounting): tax cascade and product tax resolution"
git push
```

---

### Task 4: Move/line handlers, create/update guards, recompute, `OnLinesChanged`, mounting

**Files:**
- Create: `core/modules/accounting/handler.go`
- Create: `core/modules/accounting/guards.go`
- Create: `core/modules/accounting/hooks.go`
- Create: `core/modules/accounting/fixture_test.go`
- Create: `core/modules/accounting/handler_test.go`
- Modify: `core/internal/app/app.go` (import + route mounting; leave the `reportsHandler`/`gate` pattern from the sale block)

**Interfaces:**
- Consumes: entities (Task 1), `ComputeLineTotal`/`ResolveTaxes`/`ProductTaxes` (Task 3), `NextNumber` (Task 2, not used here).
- Produces: `type Handler struct`; `func NewHandler(db *orm.DB, settingsStore *settings.Repository, companies *company.Repository) *Handler`; methods `CreateMoveLine`, `UpdateMoveLine`, `DeleteMoveLine`, `CreateMoveLineTax`, `DeleteMoveLineTax`, `DeleteMove`; middlewares `InitializeOnCreate(next echo.HandlerFunc) echo.HandlerFunc`, `GuardOnUpdate(next echo.HandlerFunc) echo.HandlerFunc`; hook registry `func OnLinesChanged(fn func(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error)`, called by `(*Handler).notifyLinesChanged(ctx, ex, tenant, moveID)` after any line write.

- [ ] **Step 1: Write the failing tests**

`fixture_test.go`: shared helper `newAccountingFixture(t)` — `testdb.Open`, `MigrateModules(t, app, "auth", "company", "settings", "contact", "mail", "chatter", "warehouse", "accounting")`, insert a `users` row and a `company` row for a fresh tenant, cleanup of all `account_*`/`product_variant`/`product`/`contact`/`company`/`users` rows for that tenant (copy the sale fixture shape). Handlers built with `orm.MustRepo[...](app.DB)`.

`handler_test.go` (DB, via direct Echo context construction like `sale/handler_test.go`):
- `TestCreateMoveLineSnapshotsVariantAndTaxes`: create a variant with a price and a customer tax on its product; `POST` a line for an `out_invoice` draft; assert snapshot `Name`/`Unit`/`UnitPrice` from the variant, a `account_move_line_tax` link, and line `Subtotal`/`Total` computed by `ComputeLineTotal`.
- `TestCreateMoveLineUsesVendorTaxesForInMoves`: same setup with a vendor tax; an `in_invoice` line links the vendor tax only.
- `TestMoveLineWriteOnPostedMoveRefused`: post the move (direct `UPDATE state='posted'` in the test), then `PUT` a line → 409 `NOT_DRAFT`.
- `TestDeleteMoveOnlyDraft`: delete a posted move → 409 `NOT_DRAFT`; delete a draft → 204 and row soft-deleted.
- `TestOnLinesChangedCalledOnLineWrite`: register a callback, create a line, assert it fired with the move id.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./modules/accounting/ -run 'TestCreateMoveLine|TestMoveLineWrite|TestDeleteMove|TestOnLinesChanged'`
Expected: FAIL (undefined symbols).

- [ ] **Step 3: Implement `handler.go`, `guards.go`, `hooks.go`**

Port from `sale/handler.go` + `sale/line_taxes.go` + `sale/workflow.go` (middleware body rewriting via `readBody`/`writeBody`, `findOwned`, `toColumnMap`, `refuse`/`reply`):

- `CreateMoveLine`/`UpdateMoveLine`: resolve move (404 if absent, 409 `NOT_DRAFT` if not draft), snapshot variant → product (`warehouse.ProductVariant`/`warehouse.Product` via `orm.MustRepo`), resolve unit (`warehouse.ProductUoms`, label = `Symbol` else `Name`), taxes: explicit `tax_ids` if present else `ProductTaxes` for the move's type, `ComputeLineTotal` with the workspace tax-included setting (`settings.ResolveTaxIncluded`), write line + `account_move_line_tax` links, `recomputeTotals` (rollup `AmountUntaxed`/`AmountTax`/`AmountTotal`/`AmountResidual` = total − paid), `notifyLinesChanged`, all in `orm.Transact`. `DeleteMoveLine` removes the line and its tax links then recomputes. `CreateMoveLineTax`/`DeleteMoveLineTax` mount hand-written POST/DELETE: link/unlink then recompute line and move (409 `NOT_DRAFT` when the parent move is not draft).
- `InitializeOnCreate`: rewrites the body before the generic POST — `state: "draft"`, `payment_state: "not_paid"`, `number: ""`, `is_sent: false`, amounts `0`, `company_id` from `companies.ResolveActive`. `GuardOnUpdate`: restores those server-owned fields from the stored row and refuses a `move_type` change (409 `NOT_DRAFT` is not the right code here — use 409 `CONFLICT` via `refuse`).
- `DeleteMove`: 409 `NOT_DRAFT` unless draft, then soft-delete via the repository.
- `hooks.go`: package-level slice of callbacks guarded by a mutex; `OnLinesChanged` appends; `notifyLinesChanged` runs each in the caller's executor.

Mount in `app.go` next to the sale block: import `"core/modules/accounting"`, construct `accountingHandler`, mount `POST /api/v1/account_move` with `InitializeOnCreate`, `PUT /api/v1/account_move/:id` with `GuardOnUpdate`, `DELETE /api/v1/account_move/:id` → `DeleteMove`, groups `/api/v1/account_move_line` (POST/PUT/DELETE) and `/api/v1/account_move_line_tax` (POST/DELETE), all with `jwtMw, permMw, gate`. `account_move_recipient`, `account_tax`, `account_product_tax`, `account_product_supplier_tax` stay generic.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && go test ./modules/accounting/...`
Expected: PASS (DB tests skip without `TEST_DSN`/`CONFIG`).

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting core/internal/app/app.go
git commit -m "feat(accounting): move and line handlers with recompute"
git push
```

---

### Task 5: Workflow actions (post, cancel, send, reprice, reverse) and exported hooks

**Files:**
- Create: `core/modules/accounting/workflow.go`
- Create: `core/modules/accounting/external.go`
- Create: `core/modules/accounting/workflow_test.go`
- Modify: `core/internal/app/app.go` (workflow routes + mail template registration happens in `workflow.go:init()`)

**Interfaces:**
- Consumes: `NextNumber` (Task 2), line/recompute machinery (Task 4), `Handler` (Task 4).
- Produces: `type WorkflowHandler struct`; `func NewWorkflowHandler(db *orm.DB, companies *company.Repository, settingsStore *settings.Repository, pdfs PDFSource) *WorkflowHandler` (same `PDFSource` interface as sale, nil-tolerant); methods `Post`, `Cancel`, `Send`, `Reprice`, `Reverse`; exported `func CreateMove(ctx context.Context, ex orm.Executor, req MoveRequest) (uuid.UUID, error)`, `func Post(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error`, `func Cancel(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error`; `type MoveRequest struct` (fields: `MoveType string`, `CompanyID uuid.UUID`, `PartnerID *uuid.UUID`, `PartnerName string`, `PartnerEmail string`, `Subject string`, `Reference string`, `VendorReference string`, `OriginTable string`, `OriginID *uuid.UUID`, `OriginRef string`, `Lines []MoveRequestLine` where `MoveRequestLine` is `VariantID uuid.UUID`, `Quantity float64`, `UomID *uuid.UUID`, `UnitPrice *float64`).

- [ ] **Step 1: Write the failing tests**

- `TestPostNumbersFromSequenceAndDefaultsIssueDate`: draft `out_invoice` with one line → `POST …/post` returns 200, `state == "posted"`, `number == "INV-2026-0001"`, `issue_date` is today; posting again → 409 `NOT_DRAFT`.
- `TestPostNoLines`: draft with no lines → 422 `NO_LINES`.
- `TestPostRepricesOutMoves`: draft line with stale `unit_price`, variant price changed → post reprices the line from the variant and `price_locked` lines keep their price.
- `TestCancelDraftAndPostedWithoutPayments`: draft cancel → `cancelled`; posted with no payments → `cancelled`; cancel a `cancelled` move → 409 `NOT_DRAFT`.
- `TestSendPostedOutMoveOnly`: send a draft → 409 `NOT_DRAFT`; send a posted `in_invoice` → 409 `NOT_DRAFT`; send a posted `out_invoice` with a recipient (use `pdfs == nil`) → 200 and `is_sent == true`.
- `TestReversePostedInvoice`: reverse a posted `out_invoice` → 201, new draft `out_refund` with `ReversedMoveID` set, lines copied with `PriceLocked == true`, same taxes linked.
- `TestCreateMoveExported`: call `CreateMove` directly with one line; assert a draft move with computed totals exists.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./modules/accounting/ -run 'TestPost|TestCancel|TestSend|TestReverse|TestCreateMove'`
Expected: FAIL (undefined symbols).

- [ ] **Step 3: Implement `workflow.go` and `external.go`**

- `Post`: in one `orm.Transact` — require `state == 'draft'` (409 `NOT_DRAFT`), require ≥1 live line (422 `NO_LINES`), resolve active company, reprice out-moves first (`repriceMove`: reload lines, re-resolve unit price from variant, skip `price_locked`, recompute line totals and rollup), then `NextNumber` for the move's `move_type` and `UPDATE account_move SET state='posted', number=$n, issue_date=COALESCE(issue_date, today) WHERE id AND tenant AND state='draft'` (0 rows → 409 `NOT_DRAFT`). Call `notifyLinesChanged`.
- `Cancel`: draft → `cancelled`; posted → `cancelled` only when no live `account_payment` rows (else 409 `HAS_PAYMENTS`); `cancelled` → 409 `NOT_DRAFT`. Same guarded `UPDATE … WHERE state = $from`.
- `Send`: posted `out_*` only (else 409 `NOT_DRAFT`), recipients from `account_move_recipient` (contact emails) plus `partner_email`; 422 `VALIDATION_ERROR` when none. Port sale's `send`: render PDF through `pdfs` when non-nil, record it, then email each recipient with `eerpmail` template `accounting.invoice_sent` (out_invoice) / `accounting.credit_note_sent` (out_refund), vars `name, number, subject, total, company`; set `is_sent = true`. Register both templates in `init()` with en/fr defaults mirroring sale's invoice template.
- `Reprice`: draft `out_*` only (non-draft → 409 `NOT_DRAFT`, `in_*` → 409 `NOT_OUT_MOVE`), then `repriceMove` in a transaction.
- `Reverse`: posted `out_invoice`/`in_invoice` only (else 409 `NOT_DRAFT`); in one transaction create a draft `out_refund`/`in_refund` copying partner snapshot, dates, subject, `ReversedMoveID`, and each line (variant, quantity, unit, price, `price_locked = true`) with its tax links; answer 201 with the new move.
- `external.go`: `CreateMove` builds the draft through the same snapshot/tax/recompute path as `CreateMoveLine` (one line per `MoveRequestLine`, `company_id` from `req.CompanyID`, `state`/`payment_state`/amounts server-set); `Post`/`Cancel` call the same internal helpers as the HTTP handlers, taking `tenant` explicitly (no HTTP identity).

Mount in `app.go`: `POST /api/v1/account_move/:id/post| cancel|send|reprice|reverse` with `jwtMw, permMw, gate`, `pdfs` from `reportsHandler` when non-nil (same pattern as `saleWorkflow`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && go test ./modules/accounting/...`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting core/internal/app/app.go
git commit -m "feat(accounting): post, cancel, send, reprice and reverse"
git push
```

---

### Task 6: Payments and `RegisterPayment`

**Files:**
- Create: `core/modules/accounting/payment.go`
- Create: `core/modules/accounting/payment_test.go`
- Modify: `core/internal/app/app.go` (payment routes)

**Interfaces:**
- Consumes: `AccountPayment`, `AccountMove` (Task 1), `Handler`/`notifyLinesChanged` (Task 4).
- Produces: `func (h *Handler) CreatePayment(c *echo.Context) error`, `DeletePayment(c *echo.Context) error`, `RejectPaymentUpdate(c *echo.Context) error`; exported `func RegisterPayment(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID, amount float64, method, reference string, date *time.Time) error`; `func recomputePaymentState(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error` (recomputes `amount_paid`, `amount_residual = amount_total − amount_paid`, `payment_state`).

- [ ] **Step 1: Write the failing tests**

- `TestCreatePaymentPartialThenPaid`: posted move total 120 → pay 50 → `payment_state == "partial"`, `amount_residual == 70`; pay 70 → `paid`, residual 0.
- `TestCreatePaymentNotPosted`: payment on a draft → 409 `NOT_POSTED`.
- `TestCreatePaymentOverpaymentAndZero`: amount > residual → 422 `OVERPAYMENT`; amount 0 → 422 `VALIDATION_ERROR`; `company_id` comes from the move, not the body.
- `TestPaymentOnCreditNote`: payment on a posted `out_refund` records a refund and moves `payment_state` the same way.
- `TestDeletePaymentRecomputes`: soft-delete the only payment → `payment_state` back to `not_paid`, `amount_residual == amount_total`.
- `TestPaymentUpdateRejected`: `PUT /api/v1/account_payment/:id` → 405.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./modules/accounting/ -run 'TestCreatePayment|TestDeletePayment|TestPaymentUpdate'`
Expected: FAIL (undefined symbols).

- [ ] **Step 3: Implement `payment.go`**

`CreatePayment`: `POST /api/v1/account_payment` hand-mounted (generic create bypasses the checks). In one transaction: load move (404), require `state == 'posted'` (409 `NOT_POSTED`), require `0 < amount <= amount_residual` (422 `VALIDATION_ERROR` / `OVERPAYMENT`), insert `AccountPayment` with `company_id` copied from the move, then `recomputePaymentState`. `RegisterPayment` is the same core without HTTP (method validated against `cash|card|transfer|cheque|online`, `date` defaults to today). `DeletePayment`: soft-delete then `recomputePaymentState` in the same transaction. `RejectPaymentUpdate` answers 405. `recomputePaymentState` sums live payments only (`deleted_at IS NULL`).

Mount in `app.go`: group `/api/v1/account_payment` — POST `CreatePayment`, PUT `/:id` `RejectPaymentUpdate`, DELETE `/:id` `DeletePayment` (GET stays generic).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && go test ./modules/accounting/...`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting core/internal/app/app.go
git commit -m "feat(accounting): payments with residual recompute"
git push
```

---

### Task 7: Verification pass

**Files:** none (verification only; fix any failures in the owning task's files).

- [ ] **Step 1: Build and vet**

Run: `cd core && go build ./... && go vet ./modules/accounting/...`
Expected: clean.

- [ ] **Step 2: Run the accounting suite with a real Postgres**

Run: `POSTGRES_PASSWORD=<local-only> docker compose up -d --wait db` (from repo root), then `TEST_DSN=postgres://postgres:<same>@127.0.0.1:5432/poc go test ./modules/accounting/... -timeout 10m` (from `core/`). If the `db` container cannot start in this environment, record the blocker in the final report and rely on the unit tests plus CI — do not claim the DB tests passed.
Expected: PASS, with DB tests actually running (not skipped).

- [ ] **Step 3: Regression check on neighbours**

Run: `TEST_DSN=postgres://postgres:<same>@127.0.0.1:5432/poc go test ./modules/sale/... ./modules/warehouse/... -timeout 10m`
Expected: PASS (the only touched shared files are `core/internal/app/app.go` and `core/modules/all/all.go`).

- [ ] **Step 4: Final review and push**

Dispatch a whole-branch review against `origin/dev` (spec + quality), fix any Critical/Important findings with a follow-up commit, then push `feat/accounting-wave1`.
