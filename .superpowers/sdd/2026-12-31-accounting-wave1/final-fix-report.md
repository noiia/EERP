# Accounting wave 1 — final review fix report

Branch: `feat/accounting-wave1`, base HEAD `d2bd788b`. All findings from the
final whole-branch review were fixed; no other changes were made.

## Critical 1 — HTTP move creation produced an unusable record

Changes:

- `core/modules/accounting/module.go` (Register): removed `move_type` and
  `company_id` from `WithReadOnlyFields` for `AccountMove`. The middleware
  owns them: `InitializeOnCreate` sets `company_id` from the active company
  (and now validates `move_type`) and `GuardOnUpdate` restores both from the
  stored row. `ValidateRequest` can now insert them.
- `core/modules/accounting/module.go` (Migrate): added idempotent
  `ALTER TABLE account_move ... SET DEFAULT` statements for the remaining
  read-only fields, same pattern as `account_tax.rank`:
  `state DEFAULT 'draft'`, `payment_state DEFAULT 'not_paid'`,
  `number DEFAULT ''`, `is_sent DEFAULT false`,
  `amount_untaxed`/`amount_tax`/`amount_total`/`amount_paid`/
  `amount_residual DEFAULT 0`.

Tests:

- `core/modules/accounting/guards_test.go`:
  `TestInitializeOnCreateThroughGenericHandler` — POSTs through
  `InitializeOnCreate(generic.Create)` built by `ormserver.BuildHandlers`
  (the real generic handler, so `ValidateRequest` read-only stripping is
  exercised), with hostile server-owned values in the body. Asserts 201 and
  the stored move: submitted `move_type`, active company, `draft`,
  `not_paid`, empty number, `is_sent` false, all amounts non-nil zero.
  `TestGuardOnUpdateRefusesMoveTypeAndRestoresServerFields` — PUT through
  `GuardOnUpdate(generic.Update)`: a `move_type` change gets 409 CONFLICT
  and leaves the row untouched; a PUT with different `company_id`, `state`,
  `number`, `payment_state`, `is_sent` and `amount_total` gets 200 and the
  stored values are restored while `subject` is updated.
- `core/modules/accounting/migration_test.go`:
  `TestMigrateSetsAccountMoveDefaults` asserts the nine defaults above via
  `pg_attrdef`.
- `core/modules/accounting/fixture_test.go`: `serveAccounting` now also
  stamps `access.WithTenant` (as JWTMiddleware does) so generic-handler
  tests can run.

## Critical 2 — Payment race could overpay

Changes:

- `core/modules/accounting/payment.go`: new `lockMoveRow` helper taking
  `SELECT id FROM account_move WHERE id = $1 AND tenant_id = $2 AND
  deleted_at IS NULL FOR UPDATE`. `registerPayment` locks the move row
  first, before `loadMove`/residual read; `DeletePayment` locks the move
  row first inside its transaction, before deleting and recomputing.

Test:

- `core/modules/accounting/payment_test.go`:
  `TestConcurrentPaymentsDoNotOverpay` — two goroutines POST a payment of
  the full 120 residual through `CreatePayment`; exactly one gets 201 and
  the other 422, final state paid/120/0 with exactly one payment row.
  Practical, so the concurrent test was added (not omitted).

## Important — Post numbers under the wrong company

Changes:

- `core/modules/accounting/workflow.go`: `doPost` no longer takes a
  `companyID` parameter; it numbers from `move.CompanyID` loaded inside.
  `(*WorkflowHandler).Post` no longer calls `companies.ResolveActive`.
- `core/modules/accounting/external.go`: exported `Post` simplified to the
  same `doPost` call (its previous `loadMove` was redundant).

Test:

- `core/modules/accounting/guards_test.go`:
  `TestPostNumbersFromStoredCompany` — consumes the active company's
  `INV-2026-0001`, then posts a move belonging to a second company; its
  number must be its own sequence's `INV-2026-0001`, not the active
  company's `INV-2026-0002`.

## Important — UpdateMoveLine ignored tax_ids

Change:

- `core/modules/accounting/handler.go` (`UpdateMoveLine`): replaced
  `c.Bind` with `bindLine`, capturing `chosen` tax_ids. When present,
  taxes are re-resolved via `resolveLineTaxes` (explicit empty list = no
  taxes, unknown id = 422) and links are detached/relinked, regardless of
  variant change; otherwise the previous variant-change/product-tax
  behaviour is unchanged.

Test:

- `core/modules/accounting/handler_test.go`:
  `TestUpdateMoveLineHonoursExplicitTaxIDs` — explicit `tax_ids` replaces
  product taxes (total 100 -> 110), explicit `[]` detaches all (total 100),
  unknown id is 422 VALIDATION_ERROR and leaves links unchanged.

## Important — DeleteMove was non-atomic

Change:

- `core/modules/accounting/handler.go` (`DeleteMove`): the existence/draft
  check and the soft-delete now run in one `orm.Transact`; the delete is a
  guarded `UPDATE ... SET deleted_at = now() WHERE id = $1 AND tenant_id
  = $2 AND state = 'draft' AND deleted_at IS NULL`, and 0 rows affected
  answers 409 NOT_DRAFT.

Tests: existing `TestDeleteMoveOnlyDraft` still covers posted -> 409 and
draft -> 204.

## Important — No move_type validation

Changes:

- `core/modules/accounting/guards.go`: `moveTypes` set of the four valid
  types; `InitializeOnCreate` rejects anything else with 422
  VALIDATION_ERROR before calling `ResolveActive`.
- `core/modules/accounting/external.go`: `CreateMove` returns
  `accounting: invalid move_type %q` for anything outside the four.

Tests: `TestInitializeOnCreateRejectsInvalidMoveType` (bogus and missing)
and `TestCreateMoveRejectsInvalidMoveType` in `guards_test.go`.

## Verification

Commands (run from `core/`):

```sh
docker run --rm -d --name accounting-test-db -e POSTGRES_PASSWORD=testonly \
  -e POSTGRES_DB=poc -p 127.0.0.1:5435:5432 postgis/postgis:18-3.7
# waited for pg_isready: accepting connections
TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc \
  go test ./modules/accounting/... -count=1 -v
# Go test: 50 passed in 1 packages
TEST_DSN=postgres://postgres:testonly@127.0.0.1:5435/poc go test \
  ./modules/accounting/ -run 'TestConcurrentPaymentsDoNotOverpay|TestInitializeOnCreate|TestGuardOnUpdate|TestPostNumbersFromStoredCompany|TestUpdateMoveLineHonours|TestMigrateSets' \
  -count=3 -race -v
# Go test: 21 passed in 1 packages
go vet ./modules/accounting/...   # clean
go build ./...                    # clean
docker rm -f accounting-test-db   # removed
```

First run after the fixes had 2 failures, both test-only: the generic
create requires every non-nullable text field (pre-existing
`ValidateRequest` behaviour; the body now sends empty strings, as the form
does) and the fixture creates moves with a NULL `is_sent` (the guard test
now seeds `is_sent = false` first). No production code was changed for
those.

## Concerns

- `RegisterPayment` called with a bare `*orm.DB` (not a transaction) still
  works, but `FOR UPDATE` outside a transaction releases at statement end;
  callers that need the lock to serialize must pass a transaction, as the
  HTTP handler does.
