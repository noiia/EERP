# Accounting Wave 2 (Legacy Sale Migration) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate existing sale invoice data into the accounting module (`accounting.MigrateLegacySale`, ids preserved, anchors re-keyed, old tables renamed to `legacy_*`), register it as an eerp-upgrade post step, and prove it end-to-end on the v0.108.0 upgrade fixture.

**Architecture:** One idempotent function `accounting.MigrateLegacySale(ctx, db *orm.DB) error` in `core/modules/accounting/legacy_migration.go`, called from `accounting.Migrate()` (no-op when the guard fails) and from an eerp-upgrade Post step. It runs a single transaction of raw `INSERT ... SELECT` copies, status mapping, synthetic payments, anchor re-keying, sequence carry-over and table renames. Tests create minimal legacy tables with raw DDL in the accounting package, so the migration logic is verified without the old release.

**Tech Stack:** Go, Postgres, `core/orm`, `tools/eerp-upgrade`.

**Spec:** `docs/superpowers/specs/2026-12-23-accounting-design.md` (Data migration section, plus Data model / Behavior where they pin the target shapes). Wave 1 (PR #184) is merged into this branch's history; do not rework wave 1 behavior.

## Global Constraints

- Branch: work on `feat/accounting-wave1` (the wave 1 PR is open, not merged; wave 2 stacks on it). Commit after each task and push.
- Guard: `MigrateLegacySale` does nothing unless table `invoice` exists and table `legacy_invoice` does not. Everything runs in one transaction; any error rolls back.
- Mapping (ids preserved): `sale_tax` → `account_tax` (`type_tax_use = 'sale'`), `invoice` → `account_move` (`move_type = 'out_invoice'`, `customer_*` → `partner_*`, `subtotal` → `amount_untaxed`, `tax_amount` → `amount_tax`, `total` → `amount_total`, `quote_id` → `origin_table = 'quote'`, `origin_id`, `origin_ref` = quote number), `sale_line` → `account_move_line` (`variant_name` → `name`, `tax_rate` has no legacy source → `0`), `sale_line_tax` → `account_move_line_tax`, `invoice_recipient` → `account_move_recipient`, `product_tax` → `account_product_tax`, `sale_sequence` rows of kind `invoice` → `account_sequence` (kind `out_invoice`).
- Status mapping: `draft` → draft; `confirmed`, `overdue` → posted; `sent` → posted + `is_sent`; `paid` → posted + `is_sent` + one synthesized `account_payment` of `amount_total` (method `transfer`, date = row's `updated_at`, reference `migrated`, `company_id` copied from the move) + `payment_state = 'paid'`; `cancelled` → cancelled. `amount_paid` / `amount_residual` computed as `amount_paid` / `amount_total - amount_paid` for every row.
- Ruling: legacy `number` is copied verbatim for every row (drafts included — their numbers were minted at creation; a later post renumbers via the sequence, same as a fresh draft). `is_sent` stays false for `confirmed` and `overdue` (the spec only sets it for `sent`/`paid`).
- Ruling: `company_id` is the tenant's default company (`SELECT id FROM company WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY is_default DESC, created_at LIMIT 1`); if a tenant with invoices has no company, the migration errors and rolls back.
- Ruling: `accounting` must NOT gain a `sale` dependency (sale will depend on accounting in wave 3; a cycle). `Migrate()` calling the function is a safety net for databases where sale was already migrated; the eerp-upgrade Post step (after the full `Migrate()`) is the authoritative path.
- Anchor re-keying (ids unchanged): `table_name` in `picture`, `attachment`, `notebook_page`, `chatter_message`; `entity` in `saved_filter`, `graph_field`, `user_view_layout`, `role_view_permission`; `app_settings` keys `views.invoice.*`, `views.sale_line.*`, `views.sale_tax.*`; `permissions` codes `invoice:invoice:*` → `account_move:account_move:*` (and `sale_line`, `sale_line_tax`, `sale_tax`, `invoice_recipient`, `product_tax` analogously); `mail_template` keys `sale.invoice_sent` → `accounting.invoice_sent`. `report_archive` is never touched. `event_booking.invoice_id` and `PropertyManagementBillingLineTax.sale_tax_id` keep their names and values.
- After the copy: rename `invoice` → `legacy_invoice`, `sale_line` → `legacy_sale_line`, `sale_line_tax` → `legacy_sale_line_tax`, `invoice_recipient` → `legacy_invoice_recipient`, `sale_tax` → `legacy_sale_tax`, `product_tax` → `legacy_product_tax`. `sale_sequence` and `variant_tax` are NOT renamed (quote sequences and variant taxes have no accounting target).
- Upgrade step: `{Release: "0.254.0", Pre: false, Name: "accounting: move sale invoices", Run: accounting.MigrateLegacySale}` in `tools/eerp-upgrade/internal/steps/steps.go` (next release after the latest tag `v0.253.0`).
- Report aliasing (Go side only, frontend aliasing is wave 3): register `accounting.invoice` → `account_move` in accounting `Register()`, add `"accounting.invoice"` to `reports.PersistedReports` (keep `"sale.invoice"`), and retarget `sale.invoice`'s `RegisterTarget` table from `invoice` to `account_move`.
- Tests: accounting DB tests use `TEST_DSN` (skip without it). The proven local pattern is an ephemeral PostGIS on port 5435 (`docker run --rm -d --name accounting-test-db -e POSTGRES_PASSWORD=testonly -e POSTGRES_DB=poc -p 127.0.0.1:5435:5432 postgis/postgis:18-3.7`, wait for `pg_isready`, remove afterwards). Never use port 5432 (another project's container).
- Upgrade tests need a generated `eerp-config.json` (gitignored): build it from `eerp-config.example.json` exactly as `.github/workflows/upgrade-tool.yml` does, then run `cd tools/eerp-upgrade && CONFIG=$PWD/../../eerp-config.json EERP_UPGRADE_SLOW=1 go test -run TestUpgradeFrom_v0_108_0 ./... -timeout 30m`. Fixture regeneration: `EERP_MAKE_FIXTURE=1 CONFIG=… go test -run TestMakeFixture -timeout 20m` (needs `git fetch --tags` first).

## Review Focus

1. A second run of `MigrateLegacySale` (or a `Migrate()` after the upgrade) must be a strict no-op — the guard and the rename are what make it so; a duplicate copy would violate the unique recipient/product-tax indexes.
2. A `paid` invoice whose `total` is NULL or whose `updated_at` is the only date must still synthesize exactly one payment and land on `payment_state = 'paid'`, never `partial`.
3. Anchors pointing at `sale_line` / `sale_tax` (not just `invoice`) must be re-keyed too, or chatter/pictures/permission checks silently point at `legacy_*` tables.
4. Renaming tables inside the transaction must not break views or foreign keys that reference them (check for dependent views before `ALTER TABLE ... RENAME`).
5. A tenant with invoices but no company must fail the whole migration (rollback), not produce moves with a null `company_id`.

---

### Task 1: `MigrateLegacySale` — row copy, status mapping, synthetic payments, sequences, rename

**Files:**
- Create: `core/modules/accounting/legacy_migration.go`
- Create: `core/modules/accounting/legacy_migration_test.go`
- Modify: `core/modules/accounting/module.go` (`Migrate()` calls `MigrateLegacySale` after the DDL list)

**Interfaces:**
- Produces: `func MigrateLegacySale(ctx context.Context, db *orm.DB) error`. Exported, signature exactly as the spec and the upgrade step require.
- Consumes: `AccountMove` / `AccountMoveLine` / `AccountMoveLineTax` / `AccountMoveRecipient` / `AccountTax` / `AccountProductTax` / `AccountPayment` / `AccountSequence` (wave 1).

- [ ] **Step 1: Write the failing test**

`legacy_migration_test.go`: helper `createLegacyTables(t, app)` issues raw DDL for minimal `sale_tax`, `invoice`, `sale_line`, `sale_line_tax`, `invoice_recipient`, `product_tax`, `sale_sequence` tables with only the columns the migration reads (use the exact legacy column names/types from `core/modules/sale/module.go`; include `id`, `tenant_id`, `created_at`, `updated_at`, `deleted_at`). Use `testdb.Open` + `MigrateModules(t, app, "company", "accounting")` (no `sale` module — the tables are hand-made), insert a default `company` row, then insert one row per status (`draft`, `confirmed`, `overdue`, `sent`, `paid`, `cancelled`), one line with a tax link, one recipient, one `product_tax`, one `sale_sequence` row of kind `invoice` and one of kind `quote`. Call `MigrateLegacySale` and assert:
- ids preserved in `account_move`, `account_move_line`, `account_tax`, junction tables; `move_type = 'out_invoice'`; `partner_*` copied; amounts mapped; `origin_table/id/ref` set from `quote_id` (join `quote` — insert a minimal `quote` table row, or leave `quote_id` nil for most rows and set it on one row whose quote row exists).
- statuses mapped as specified, `is_sent` true only for `sent`/`paid`, `paid` row has exactly one `account_payment` (amount = total, method `transfer`, reference `migrated`, date = `updated_at`) and `payment_state = 'paid'`, `amount_paid`/`amount_residual` correct for every row.
- `sale_sequence` kind `invoice` → `account_sequence` kind `out_invoice` with same `last`; kind `quote` absent from `account_sequence`.
- `legacy_invoice`, `legacy_sale_line`, `legacy_sale_tax` etc. exist; `invoice` no longer does.
- Second call returns nil and changes nothing (row counts unchanged).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd core && TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc go test ./modules/accounting/ -run TestMigrateLegacySale -count=1`
Expected: FAIL (undefined `MigrateLegacySale`). Start the ephemeral PostGIS container first (Global Constraints).

- [ ] **Step 3: Implement `legacy_migration.go`**

Follow the raw-SQL patterns in `core/modules/sale/legacy_tax.go` (`orm.Transact`, `tx.QueryRow` with `information_schema`, `tx.Exec` with `#nosec G201` where the SQL is built from constants):

- Guard inside the transaction: `SELECT EXISTS` for table `invoice` and for `legacy_invoice`; return nil when the first is false or the second is true.
- Resolve each tenant's default company up front (one query); error when an invoice's tenant has none.
- Copy with `INSERT INTO ... SELECT ... FROM ...` per table, ids and `tenant_id` preserved. `account_move` selects `state`/`payment_state`/`is_sent`/`amount_paid`/`amount_residual` via `CASE status WHEN ...` expressions (paid → paid = total, residual 0; else paid 0, residual = total), `number` verbatim, `company_id` from the resolved default company (join or a lateral lookup — one statement per tenant is fine if the tenant count is small, but prefer a single `INSERT ... SELECT` with a scalar subquery on `company`).
- `sale_line` → `account_move_line`: `variant_name` → `name`, `tax_rate` → `0`, all other columns direct.
- Junctions: `sale_line_tax(sale_line_id, sale_tax_id)` → `account_move_line_tax(move_line_id, tax_id)`; `invoice_recipient` → `account_move_recipient`; `product_tax(product_id, sale_tax_id)` → `account_product_tax(product_id, tax_id)`; `sale_tax` → `account_tax` with `type_tax_use = 'sale'`.
- Sequences: `INSERT INTO account_sequence (tenant_id, company_id, kind, year, last) SELECT ... FROM sale_sequence WHERE kind = 'invoice'` with kind rewritten to `out_invoice` and `company_id` from the tenant's default company; `ON CONFLICT (tenant_id, company_id, kind, year) DO UPDATE SET last = GREATEST(account_sequence.last, EXCLUDED.last)`.
- Synthetic payments: `INSERT INTO account_payment (...) SELECT ... FROM invoice WHERE status = 'paid'` (amount `total`, method `transfer`, reference `migrated`, date `updated_at`, `company_id` = resolved default company).
- Rename the six tables with `ALTER TABLE ... RENAME TO legacy_...` (after checking `pg_depend` for dependent views — if a view depends on one, drop and recreate is out of scope: report it; the expected result in this codebase is no dependent views).

- [ ] **Step 4: Wire into `Migrate()`**

In `accountingModule.Migrate()`, after the DDL loop, call `MigrateLegacySale(ctx, db)` and return its error (wrapped with `accounting: migrate legacy sale: %w`).

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd core && TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc go test ./modules/accounting/... -count=1 && go build ./... && go vet ./modules/accounting/...`
Expected: PASS (existing wave 1 tests still pass — `Migrate()` no-ops when `invoice` does not exist).

- [ ] **Step 6: Commit**

```bash
git add core/modules/accounting/legacy_migration.go core/modules/accounting/legacy_migration_test.go core/modules/accounting/module.go
git commit -m "feat(accounting): migrate legacy sale invoices into account_move"
git push
```

---

### Task 2: Anchor re-keying inside `MigrateLegacySale`

**Files:**
- Modify: `core/modules/accounting/legacy_migration.go` (new `rekeyLegacyAnchors(ctx, tx)` called inside the same transaction, after the copies)
- Modify: `core/modules/accounting/legacy_migration_test.go`

**Interfaces:**
- Consumes: the transaction from Task 1.
- Produces: nothing new externally; the rename mapping `invoice` → `account_move`, `sale_line` → `account_move_line`, `sale_line_tax` → `account_move_line_tax`, `invoice_recipient` → `account_move_recipient`, `sale_tax` → `account_tax`, `product_tax` → `account_product_tax`.

- [ ] **Step 1: Write the failing tests**

Extend the legacy fixture: minimal `picture`, `attachment`, `notebook_page`, `chatter_message` tables (`table_name`), `saved_filter`, `graph_field`, `user_view_layout`, `role_view_permission` tables (`entity`), `app_settings` (`key`, `value`, `tenant_id`, `company_id` as in `core/internal/settings/models.go`), `permissions` (`code`, `module`), `mail_template` (`key`, `locale`), and a `report_archive` row. Insert anchor rows for every renamed table plus one unrelated row (`quote`, `sale.quote`, `sale.invoice_sent` untouched, `invoice:invoice:read` and `sale_line:sale_line:write` to rewrite). Run the migration and assert all renamed, the unrelated rows unchanged, and `report_archive` untouched.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc go test ./modules/accounting/ -run TestMigrateLegacySaleAnchors -count=1`
Expected: FAIL (anchors still carry old names).

- [ ] **Step 3: Implement `rekeyLegacyAnchors`**

In the same transaction, after the copies and before the renames: for each of the six pairs, `UPDATE <anchor table> SET <column> = $new WHERE <column> = $old` (only when the anchor table exists — guard each with an `information_schema` existence check like `legacy_tax.go`, so a fresh database without those tables is a no-op). `app_settings` keys: rewrite the prefix `views.invoice.` → `views.account_move.`, `views.sale_line.` → `views.account_move_line.`, `views.sale_tax.` → `views.account_tax.` (only the three listed prefixes; use `LIKE 'views.invoice.%'` etc.). `permissions`: rewrite codes exactly `invoice:invoice:*`, `sale_line:sale_line:*`, `sale_line_tax:sale_line_tax:*`, `sale_tax:sale_tax:*`, `invoice_recipient:invoice_recipient:*`, `product_tax:product_tax:*` by replacing the table part (both segments). `mail_template`: `key = 'sale.invoice_sent'` → `'accounting.invoice_sent'` (only when the row exists).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc go test ./modules/accounting/... -count=1`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core/modules/accounting/legacy_migration.go core/modules/accounting/legacy_migration_test.go
git commit -m "feat(accounting): re-key anchors when migrating legacy sale data"
git push
```

---

### Task 3: Upgrade step and report aliasing

**Files:**
- Modify: `tools/eerp-upgrade/internal/steps/steps.go`
- Create: `tools/eerp-upgrade/internal/steps/steps_test.go`
- Modify: `core/modules/accounting/module.go` (register `accounting.invoice` target)
- Modify: `core/internal/reports/archive.go` (`PersistedReports`)
- Modify: `core/modules/sale/module.go` (retarget `sale.invoice` to `account_move`)

**Interfaces:**
- Consumes: `accounting.MigrateLegacySale` (Task 1).
- Produces: `steps.All` containing the accounting step; `reports.RegisterTarget("accounting.invoice", reports.Target{Table: "account_move"})` from accounting `Register()`.

- [ ] **Step 1: Write the failing tests**

`steps_test.go`: `TestAccountingStep` asserts `steps.All` contains exactly one step with `Name == "accounting: move sale invoices"`, `Release == "0.254.0"`, `Pre == false`, and `domain.SelectSteps(steps.All, "0.254.0", false)` returns it while `SelectSteps(steps.All, "0.253.0", false)` returns none. (Pure unit test, no DB.)

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/eerp-upgrade && go test ./internal/steps/ -run TestAccountingStep -count=1`
Expected: FAIL (`All` is empty).

- [ ] **Step 3: Implement the step and the aliasing**

`steps.go`: `var All = []domain.Step{{Release: "0.254.0", Name: "accounting: move sale invoices", Run: accounting.MigrateLegacySale}}` (import `core/modules/accounting`). In accounting `Register()`: `reports.RegisterTarget("accounting.invoice", reports.Target{Table: "account_move"})`. In `archive.go`: add `"accounting.invoice": true` to `PersistedReports`, keeping `"sale.invoice"`. In sale `Register()`: change `reports.RegisterTarget("sale.invoice", reports.Target{Table: "invoice"})` to `Table: "account_move"` (ids are preserved by the migration; this is the read alias for the chatter anchor and permission check).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd tools/eerp-upgrade && go test ./internal/steps/ -count=1 && cd ../../core && go test ./internal/reports/... ./modules/accounting/... ./modules/sale/... -count=1 && go build ./...`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/eerp-upgrade/internal/steps core/modules/accounting/module.go core/internal/reports/archive.go core/modules/sale/module.go
git commit -m "feat(accounting): upgrade step and invoice report aliasing"
git push
```

---

### Task 4: Seed extension and end-to-end upgrade proof

**Files:**
- Modify: `tools/eerp-upgrade/testdata/seed-v0.108.0.sql`
- Modify: `tools/eerp-upgrade/testdata/v0.108.0.zip` (regenerated)
- Modify: `tools/eerp-upgrade/e2e_test.go`

**Interfaces:**
- Consumes: the migration and step from Tasks 1-3.
- Produces: an upgrade from the seeded v0.108.0 fixture that leaves `account_move` (posted, paid, with payment, line, tax link, recipient), `legacy_invoice` and re-keyed anchors, asserted by `TestUpgradeFrom_v0_108_0`.

- [ ] **Step 1: Extend the seed**

Append to `testdata/seed-v0.108.0.sql` (tenant `00000000-0000-4000-8000-000000000001`, reusing the existing contact/product/variant rows): one `sale_tax` (percentage 20%, rank 0), one `invoice` with `status = 'paid'`, `number = 'INV-2026-0001'`, `subtotal`/`tax_amount`/`total` consistent with one line, `customer_id` = seeded contact, `quote_id` = seeded quote; one `sale_line` on that invoice; one `sale_line_tax` linking them; one `invoice_recipient`; one `picture` row with `table_name = 'invoice'`; one `chatter_message` row with `table_name = 'invoice'`. Use the real legacy column sets from `core/modules/sale/module.go` and the seeded ids.

- [ ] **Step 2: Regenerate the fixture**

`git fetch --tags`, generate `eerp-config.json` from `eerp-config.example.json` exactly as `.github/workflows/upgrade-tool.yml` does (throwaway secrets, `db_password` = the local test password), start the ephemeral PostGIS on 5435, then run `EERP_MAKE_FIXTURE=1 CONFIG=$PWD/eerp-config.json go test -run TestMakeFixture -timeout 20m` from `tools/eerp-upgrade/`. If regeneration fails, stop and report BLOCKED with the exact error — do not hand-edit the zip.

- [ ] **Step 3: Add e2e assertions**

In `TestUpgradeFrom_v0_108_0`'s assertion map (or a following query block), assert: `account_move` row for the seeded invoice id with `state = 'posted'`, `payment_state = 'paid'`, `number = 'INV-2026-0001'`; one `account_payment` for it; one `account_move_line` and one `account_move_line_tax`; `legacy_invoice` table exists and `invoice` does not; the seeded `picture`/`chatter_message` rows now have `table_name = 'account_move'`.

- [ ] **Step 4: Run the e2e test**

Run: `cd tools/eerp-upgrade && CONFIG=$PWD/../../eerp-config.json EERP_UPGRADE_SLOW=1 go test -run TestUpgradeFrom_v0_108_0 . -timeout 30m -count=1`
Expected: PASS. Then remove the generated `eerp-config.json` (gitignored, but do not leave a real-looking config in the worktree) and stop the ephemeral container.

- [ ] **Step 5: Commit**

```bash
git add tools/eerp-upgrade/testdata/seed-v0.108.0.sql tools/eerp-upgrade/testdata/v0.108.0.zip tools/eerp-upgrade/e2e_test.go
git commit -m "test(upgrade): assert legacy sale migration on the v0.108.0 fixture"
git push
```

---

### Task 5: Verification pass

**Files:** none (verification only; fix failures in the owning task's files).

- [ ] **Step 1: Build and vet**

Run: `cd core && go build ./... && go vet ./modules/accounting/... ./internal/reports/... ./modules/sale/...`
Expected: clean.

- [ ] **Step 2: Accounting + sale + warehouse suites with a real Postgres**

Run: ephemeral PostGIS on 5435, then `TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc go test ./modules/accounting/... ./modules/sale/... ./modules/warehouse/... -timeout 10m -count=1`
Expected: PASS, DB tests actually running (not skipped).

- [ ] **Step 3: Deadcode gate**

Run: `make run-deadcode`
Expected: `dead code gate: ok` (the new `MigrateLegacySale` is reachable from the upgrade step and from `accounting.Migrate`).

- [ ] **Step 4: Final review and push**

Dispatch a whole-branch review against `origin/dev` (spec + quality), fix any Critical/Important findings with a follow-up commit, then push `feat/accounting-wave1`.
