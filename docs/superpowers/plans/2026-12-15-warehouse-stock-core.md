# Warehouse stock core (PR 1 of 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Product types and per-company availability, stock locations (owned and shared), quantities and per-company weighted average cost, stock movements with lines and delivery details, and the Go validate/cancel service, with their ERP screens and default Graph view.

**Architecture:** Everything is generic CRUD on new warehouse tables plus a single exported Go service, `ValidateMove`, which is the only writer of `stock_quant` and `stock_cost`. Company visibility is an `orm.WithRowScope` based on the caller's active company (`users.active_company_id`, falling back to the default company). Sale (PR 2), inter-company (PR 3) and POS (PR 4) call `ValidateMove`; they have no plan yet. Each one gets its own plan once the previous PR has landed.

**Tech Stack:** Go (core/orm, Echo v5, pgx), PostgreSQL 18, TypeScript view descriptors (`@eerp/core-front`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-warehouse-stock-design.md`

## Global Constraints

- `warehouse` must not import `sale`, `pos` or `contact`. Partner columns are plain uuids; the descriptors make them many2one to `contact`.
- Quantities are `numeric(14,3)`, money `numeric(14,4)`. Go uses `float64`, as `sale` does.
- Only `ValidateMove` writes `stock_quant` and `stock_cost`. Their generic POST/PUT/DELETE/restore answer 405 `IMMUTABLE` (like `pos.RefuseWrite`).
- Handler errors go through `core/internal/httperr`; validation failures use `WriteFields` (422 `VALIDATION_ERROR`).
- A numeric advisory lock key, if any, lives in `internal/locks`. None is planned: row locks suffice.
- New tables and nullable/defaulted columns only, so no `tools/eerp-upgrade` step is expected. `make test-upgrade-docker` must still pass (Task 7).
- MCP: the new tables are CRUD roots, so `/api/v1/stock_move/:id/validate|cancel` are admitted automatically. Verify this with a test and document it in `docs/mcp.md`.
- All docs are in English, MkDocs-compatible, with Mermaid where useful.
- `make test` must stay green with coverage at or above the floors (core 85 %, frontend 80 %).
- Work on a feature branch off `dev` (for example `feat/warehouse-stock-core`). Each task commits. The PR targets `dev`, and its body carries the CLA section with all four boxes ticked.

## Review Focus

1. **Two validations of the same move at once** must count stock once. The second gets 409 `NOT_PLANNED`. Test: `TestValidateMove_ConcurrentOnce` (Task 5).
2. **A reception when on-hand stock is negative** must not produce a negative or exploding cost. The formula clamps on-hand at 0. Test: `TestValidateMove_ReceptionAfterNegative` (Task 5).
3. **A user switching company** must not see the other company's warehouses, quants or moves, unless the warehouse is shared. Test: `TestScope_SwitchCompany` (Task 2).
4. **Anonymous website reads of products** must keep working after the product row scope is added. With no caller, there is no restriction. Test: `TestProductScope_PublicUnrestricted` (Task 1).
5. **Editing lines of a done move** through the generic `stock_move_line` routes must be refused, not silently change history. Test: `TestMoveGuard_DoneLinesReadOnly` (Task 4).

---

## File map

| File | Responsibility |
|---|---|
| `core/modules/warehouse/module.go` (modify) | `Product.Type`, registration of the new tables, `Migrate` additions |
| `core/modules/warehouse/company.go` (create) | `ActiveCompanySQL`, product and location row scopes |
| `core/modules/warehouse/stock_models.go` (create) | `StockLocation`, `StockLocationCompany`, `ProductCompany`, `StockQuant`, `StockCost`, `StockMove`, `StockMoveLine` |
| `core/modules/warehouse/move_guard.go` (create) | create/update/delete middlewares for moves, lines, locations; numbering |
| `core/modules/warehouse/stock.go` (create) | `ValidateMove`, `CancelMove`, HTTP `MoveHandler` |
| `core/modules/warehouse/presets.go` (create) | `stock_quant` Graph preset + seeding |
| `core/internal/app/app.go` (modify) | mount overrides and the 405 refusals |
| `core/modules/warehouse/views/*.ts` (create/modify) | locations, stock, moves, move lines, product form additions |
| `core/modules/warehouse/i18n/*` (modify) | new msgids |
| `docs/warehouse-stock.md`, `docs/adr/ADR-048-warehouse-stock.md`, `CLAUDE.md`, `docs/mcp.md` | docs |

Every Go test uses `testdb.Open(t)` and `testdb.MigrateModules(t, app, "auth", "company", "warehouse")`, seeds under a fresh `uuid.New()` tenant, and deletes only its own rows.

---

### Task 1: Product type and company availability

**Files:**
- Modify: `core/modules/warehouse/module.go`
- Create: `core/modules/warehouse/company.go`, `core/modules/warehouse/stock_models.go` (`ProductCompany` only for now)
- Modify: `core/modules/warehouse/views/product_views.ts`
- Test: `core/modules/warehouse/company_test.go`, `core/modules/warehouse/views/warehouse_views.test.ts`

**Interfaces:**
- Produces:
  - `Product.Type string` (`db:"type" json:"type"`), values `ProductStocked = "stocked"`, `ProductConsumable = "consumable"`, `ProductService = "service"`.
  - `ProductCompany{ProductID, CompanyID uuid.UUID}`, table `product_company`.
  - `ActiveCompanySQL` (an SQL fragment that yields the caller's active company id, binding `$1` = user and `$2` = tenant):
    `COALESCE((SELECT u.active_company_id FROM users u WHERE u.id = $1), (SELECT c.id FROM company c WHERE c.tenant_id = $2 AND c.is_default AND c.deleted_at IS NULL))`.
  - `companyScope(sql string) orm.RowScopeFunc`: with no identity → `ok=false` (unrestricted, for public reads); otherwise `orm.Cond(sql, id.UserID, id.TenantID)`.
  - `ProductScope = companyScope("(NOT EXISTS (SELECT 1 FROM product_company pc WHERE pc.product_id = product.id AND pc.deleted_at IS NULL) OR EXISTS (SELECT 1 FROM product_company pc WHERE pc.product_id = product.id AND pc.deleted_at IS NULL AND pc.company_id = " + ActiveCompanySQL + "))")`.

- [ ] **Step 1: Write failing tests** in `company_test.go`:
  - `TestProductType_DefaultStocked`: a product created through the generic create with no `type` reads back `"stocked"`. Existing rows are backfilled: insert a row with `type` NULL via SQL, run `Migrate`, and expect `"stocked"`.
  - `TestProductScope`: with two companies A and B, product P1 has no `product_company` row and P2 has a row for A only. A caller whose active company is B lists P1 only. A caller on A lists both.
  - `TestProductScope_PublicUnrestricted`: `ProductScope(ctx with no identity)` returns `ok == false`.
  - `TestProductType_Validation`: a create with `type: "gadget"` gets 422 with `fields: ["type"]`.
- [ ] **Step 2: Run** `make run-back-tests BACKTESTPATH=./modules/warehouse/... ARGS="-run 'TestProduct'"`. Expected: FAIL (undefined `ProductCompany`, `ProductScope`).
- [ ] **Step 3: Implement.**
  - Add the `Type` field.
  - Register `Product` with `orm.WithRowScope(ProductScope)` next to its public fields.
  - Register `ProductCompany` with a hand-written unique live index `(tenant_id, product_id, company_id) WHERE deleted_at IS NULL` in `Migrate`.
  - In `Migrate`: `UPDATE product SET type = 'stocked' WHERE type IS NULL OR type = ''`.
  - In `reference.go`'s `OnCreate`: default an absent `type` to `stocked` and refuse values outside the three (422). Do the same check in `OnUpdate`.
- [ ] **Step 4: Descriptors.** In `product_views.ts`:
  - `type`: a selection field with options Stocked/Consumable/Service, required, default `stocked`.
  - `companies`: a many2many tags field over `product_company` (`relation: { entity: 'company', kind: 'many2many', through: 'product_company', … }`, mirroring sale's `product_tax` extension). Help text: "Empty = every company".

  Add a vitest assertion in `warehouse_views.test.ts` that both fields exist with those shapes.
- [ ] **Step 5: Run** the Go tests above and `cd core-front && npx pnpm --filter @eerp/warehouse test` (or the package's vitest). Expected: PASS.
- [ ] **Step 6: Commit** `feat(warehouse): product type and per-company availability`.

---

### Task 2: Stock locations (owned and shared)

**Files:**
- Modify: `stock_models.go`, `company.go`, `module.go`
- Create: `core/modules/warehouse/move_guard.go` (location guard only)
- Modify: `core/internal/app/app.go`
- Test: `core/modules/warehouse/location_test.go`

**Interfaces:**
- Produces:
  - `StockLocation{Name string; Kind string; CompanyID *uuid.UUID; Active *bool}`, table `stock_location`. `LocationWarehouse = "warehouse"`, `LocationMarket = "market"`.
  - `StockLocationCompany{LocationID, CompanyID uuid.UUID}`, table `stock_location_company`, unique live `(location_id, company_id)`.
  - `visibleLocationsSQL` = `SELECT l.id FROM stock_location l WHERE l.tenant_id = $2 AND l.deleted_at IS NULL AND (COALESCE(l.company_id, <default company>) = <ActiveCompanySQL> OR EXISTS (SELECT 1 FROM stock_location_company s WHERE s.location_id = l.id AND s.deleted_at IS NULL AND s.company_id = <ActiveCompanySQL>))`.
  - `LocationScope = companyScope("stock_location.id IN (" + visibleLocationsSQL + ")")`.
  - `func (g *Guard) OnLocationWrite(next echo.HandlerFunc) echo.HandlerFunc`, where `Guard{db *orm.DB}` is built by `NewGuard(db *orm.DB) *Guard`.
  - `func CreateMarketLocation(ctx context.Context, ex orm.Executor, tenant uuid.UUID, company *uuid.UUID, name string) (uuid.UUID, error)`. This is the only path that creates `kind = market` (used by PR 4).

- [ ] **Step 1: Failing tests:**
  - `TestLocation_CreateWarehouse`: a POST with `kind: "warehouse"` and no `company_id` → 201 with `company_id` = the caller's active company.
  - `TestLocation_RefuseMarket`: a POST with `kind: "market"` → 422 `fields: ["kind"]`. Changing `kind` on a PUT is also 422.
  - `TestScope_SwitchCompany`: warehouse WA belongs to A, WB to B, and WS to B shared with A. An A caller lists WA and WS. Switching `active_company_id` to B lists WB and WS.
  - `TestCreateMarketLocation`: returns an id whose row has `kind = market`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Register both tables. `stock_location` gets `WithRowScope(LocationScope)`; `stock_location_company` gets a scope `location_id IN (visibleLocationsSQL)`.
  - Write the guard (bind the body as `map[string]any`, as `reference.go`'s `readBody` does):
    - `kind` defaults to `warehouse`, and anything other than `warehouse` is a 422;
    - `company_id` defaults to the active company, via `company.Repository.ResolveActive`;
    - `kind` is immutable.
  - Mount the guard on `POST /api/v1/stock_location` and `PUT /api/v1/stock_location/:id` in `app.go`, right after the product reference block, in the same shape (`handlers["stock_location"].Create`, …, `guard.OnLocationWrite`). Pass `companyRepo` to `NewGuard` if it's needed for `ResolveActive` (signature then `NewGuard(db *orm.DB, companies *company.Repository) *Guard`).
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(warehouse): stock locations owned by a company, shareable`.

---

### Task 3: Quants and costs (read-only)

**Files:**
- Modify: `stock_models.go`, `module.go`, `app.go`
- Test: `core/modules/warehouse/quant_test.go`

**Interfaces:**
- Produces:
  - `StockQuant{LocationID, ProductID uuid.UUID; VariantID *uuid.UUID; Quantity float64; Value float64; Negative bool}`, table `stock_quant`.
  - `StockCost{CompanyID, ProductID uuid.UUID; VariantID *uuid.UUID; AverageCost float64}`, table `stock_cost`.
  - Unique live indexes (in `Migrate`; the expression `COALESCE(variant_id, '00000000-0000-0000-0000-000000000000')` is referred to below as `nilVariant`):
    - `uq_stock_quant_key (tenant_id, location_id, product_id, COALESCE(variant_id, nil)) WHERE deleted_at IS NULL`;
    - `uq_stock_cost_key (tenant_id, company_id, product_id, COALESCE(variant_id, nil)) WHERE deleted_at IS NULL`.
  - Column types set in `Migrate` with `ALTER COLUMN … TYPE numeric(14,3)` (quantity) and `numeric(14,4)` (value, average_cost), guarded with `IF` checks on `information_schema` so it runs once.
  - Scopes: `stock_quant` → `location_id IN (visibleLocationsSQL)`. `stock_cost` → `company_id = ActiveCompanySQL` OR the company owning a visible shared location.
  - `stock_cost` is registered `orm.WithExcluded()` if the product form doesn't need it. Decision: **not excluded**, because the product form's Stock page reads it. It is read-only like `stock_quant`.

- [ ] **Step 1: Failing tests:**
  - `TestQuant_RefuseWrites`: POST/PUT/DELETE on `/api/v1/stock_quant` and `/api/v1/stock_cost` → 405 `IMMUTABLE`.
  - `TestQuant_UniqueKey`: inserting two live quants with the same key and a NULL variant via SQL violates `uq_stock_quant_key`.
  - `TestQuant_Scope`: a quant in B's warehouse is invisible to an A caller (GET list total 0, GET by id 404).
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Register the tables, write the indexes and column types in `Migrate`, and mount `refuseWrite` (a copy of `pos.RefuseWrite`'s answer with the message "Stock changes only through validated movements.") on the four write verbs of both tables in `app.go`.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(warehouse): read-only stock quants and per-company costs`.

---

### Task 4: Movements and lines (model, numbering, write rules)

**Files:**
- Modify: `stock_models.go`, `move_guard.go`, `module.go`, `app.go`
- Test: `core/modules/warehouse/move_guard_test.go`

**Interfaces:**
- Produces:
  - `StockMove`, table `stock_move`. Its fields, with the `db`/`json` tag equal to the column name:
    - `reference string`
    - `move_type string`
    - `company_id *uuid`
    - `partner_id *uuid`
    - `source_location_id *uuid`
    - `destination_location_id *uuid`
    - `status string`
    - `planned_date *time`
    - `effective_date *time`
    - `origin_table *string`
    - `origin_id *uuid`
    - `origin_ref *string`
    - `counterpart_move_id *uuid`
    - delivery details:
      - `address_number *int`
      - `address_complement`, `address_street`, `address_zip_code`, `address_city`, `address_state`, `address_country` (all `string`)
      - `carrier *string`
      - `tracking_number *string`
      - `weight *float64`
      - `weight_uom_id *uuid`
      - `shipping_date *time`
      - `incoterm *string`
      - `delivery_note *string`
  - Constants:
    - `MoveReception = "reception"`, `MoveDelivery = "delivery"`, `MoveDiscard = "discard"`, `MoveRestocking = "restocking"`;
    - `MovePlanned = "planned"`, `MoveDone = "done"`, `MoveCancelled = "cancelled"`;
    - `Incoterms = []string{"EXW","FCA","CPT","CIP","DAP","DPU","DDP","FAS","FOB","CFR","CIF"}`.
  - `StockMoveLine`: `move_id uuid`, `product_id uuid`, `variant_id *uuid`, `asked_qty float64`, `done_qty *float64`, `packages *int`, `uom_id *uuid`, `unit_cost *float64`, `pos_ticket_id *uuid` (used by PR 4; unique live partial index `WHERE pos_ticket_id IS NOT NULL`).
  - Scope for `stock_move`: `company_id = ActiveCompanySQL OR source_location_id IN (visible) OR destination_location_id IN (visible)`. Lines follow their move: `move_id IN (SELECT id FROM stock_move WHERE <move scope>)`.
  - `func nextMoveReference(ctx context.Context, ex orm.Executor, tenant, company uuid.UUID, at time.Time) (string, error)`. This is a `warehouse_sequence`-style counter keyed `(tenant_id, kind)` with `kind = "move:<company>:<year>"`, formatted `MV-<year>-<5 digits>`.
  - `func CheckMove(m StockMove, visible func(uuid.UUID) bool) map[string]string`. It returns field → reason, and an empty map means valid. It is pure, so it is table-testable.
  - Guard middlewares: `OnMoveCreate`, `OnMoveUpdate`, `OnMoveDelete`, `OnLineWrite` (POST/PUT/DELETE of lines).

- [ ] **Step 1: Failing tests:**
  - `TestCheckMove` (table-driven, one subtest per row of the spec's location-rules table plus the failures):

    | move | expected |
    |---|---|
    | reception with source set | `source_location_id` |
    | reception with no destination | `destination_location_id` |
    | delivery with no source | `source_location_id` |
    | discard with a destination | `destination_location_id` |
    | restocking with the same source and destination | `destination_location_id` |
    | restocking with an invisible destination | `destination_location_id` |
    | unknown `move_type` | `move_type` |
    | `incoterm: "XYZ"` | `incoterm` |
    | valid moves of all four types | no errors |

  - `TestMoveGuard_Create`: a POST without `reference`/`status` → 201 with `reference` matching `^MV-2026-\d{5}$`, `status = planned`, and `company_id` = the active company. A client-sent `status: "done"` is ignored (stays planned), and a client-sent `reference` is ignored.
  - `TestMoveGuard_DoneImmutable`: a PUT on a done move → 422. A DELETE on a done move → 409 `MOVE_DONE`. A DELETE on a planned move → 200.
  - `TestMoveGuard_DoneLinesReadOnly`: a POST/PUT/DELETE of a line whose move is done or cancelled → 422 `fields: ["move_id"]`.
  - `TestMoveGuard_ServiceLineRefused`: a line on a `service` product → 422 `fields: ["product_id"]`.
  - `TestMoveGuard_DeliveryAddressPrefill`: skip. Prefill happens client-side through `fillFields` from the partner (Task 6).
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the models, scopes, `nextMoveReference`, `CheckMove`, and the guards. The guard loads the stored move for PUT/DELETE in the caller's tenant and checks `CheckMove` on the merged result. `status`, `reference`, `effective_date` and `counterpart_move_id` are server-only: strip them from bodies. Mount the guards in `app.go` on the generic `stock_move` and `stock_move_line` write routes.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(warehouse): stock movements and lines with write rules`.

---

### Task 5: The validate service and its routes

**Files:**
- Create: `core/modules/warehouse/stock.go`
- Modify: `app.go`
- Test: `core/modules/warehouse/stock_test.go`, `core/internal/app/mcp_test.go` (one case)

**Interfaces:**
- Produces (used by PRs 2–4):
  - `func ValidateMove(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID, at time.Time) (ValidateResult, error)`
  - `type ValidateResult struct { Negative []QuantKey }`
  - `type QuantKey struct { LocationID, ProductID uuid.UUID; VariantID *uuid.UUID }`
  - `func CancelMove(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID) error`
  - `var ErrNotPlanned = errors.New("warehouse: move is not planned")` → HTTP 409 `NOT_PLANNED`.
  - `type MoveHandler struct{ db *orm.DB }`, `NewMoveHandler(db *orm.DB) *MoveHandler`. Its methods are `Validate` and `Cancel` (Echo handlers) for `POST /api/v1/stock_move/:id/validate|cancel`. Both check that the move is visible with `orm.CanSeeRecord(ctx, db, "stock_move", id)` first (404 if not). Validate answers `{record, negative: [...]}`; Cancel answers `{record}`.

**Algorithm (`ValidateMove`):**
1. `SELECT … FROM stock_move WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL FOR UPDATE`. If `status != planned` → `ErrNotPlanned`.
2. Load the live lines, and the product `type` for each. Skip `service` lines. `consumable` lines are only stamped (`done_qty`), never quantified.
3. Set `done = COALESCE(done_qty, asked_qty)` and write it back to each line.
4. Collect the stocked keys `(location, product, variant)` touched, sort them by `(location_id, product_id, variant_id)`, then `INSERT … ON CONFLICT DO NOTHING` (a zero quant) and `SELECT … FOR UPDATE` in that order. Do the same for the cost rows, keyed by the owning company of each location (`COALESCE(l.company_id, default company)`).
5. For a reception, per line in the destination owner's company `C`:
   `onhand = max(0, Σ quantity of the key over locations owned by C)`;
   `cost = onhand + done == 0 ? unit_cost : (onhand*cost + done*unit_cost) / (onhand + done)`, where `unit_cost = COALESCE(line.unit_cost, current cost)`.
   Store the cost, stamp the line's `unit_cost`, and add `done` to the destination quant.
6. Otherwise: stamp `unit_cost` = the source owner's current cost. Subtract `done` from the source quant, and for a restocking add it to the destination quant.
7. Revalue: for each `(company, key)` touched, `UPDATE stock_quant q SET value = q.quantity * <cost>, negative = q.quantity < 0 FROM stock_location l WHERE …owner = company AND key matches`. Collect the quants with `negative`.
8. `UPDATE stock_move SET status = 'done', effective_date = COALESCE(effective_date, $at)`.

- [ ] **Step 1: Failing tests** (`stock_test.go`, all through `orm.Transact`):
  - `TestValidateMove_Reception`: receive 10 @ 5 into WA → quant 10, value 50, cost 5. Then receive 10 @ 8 → quant 20, cost 6.5, value 130.
  - `TestValidateMove_Delivery`: after the above, deliver 4 from WA → quant 16, value 104, and the line's `unit_cost` = 6.5.
  - `TestValidateMove_Restocking`: move 6 from WA to WA2 (both owned by A) → 10 and 6, values 65 and 39.
  - `TestValidateMove_SharedLocationValuedAtOwner`: WS is owned by B and shared with A. B's cost is 3, A's is 9. A restocks 2 from WA to WS → WS value = 2 × 3.
  - `TestValidateMove_Discard`: discard 1 from WA → quant −1.
  - `TestValidateMove_ReceptionAfterNegative`: with WA at −5 and cost 4, receive 10 @ 6 → cost 6 (on-hand clamped to 0), quant 5, value 30. `Negative` is empty.
  - `TestValidateMove_NegativeReported`: deliver more than on hand → `ValidateResult.Negative` holds the key, and the quant has `negative = true`.
  - `TestValidateMove_RevaluesOtherLocations`: A owns WA (10 @ 5) and WA2 (10 @ 5). Receive 20 @ 8 into WA → cost 6.5, and WA2's value becomes 65.
  - `TestValidateMove_SkipsServiceAndConsumable`: a consumable line gets `done_qty` stamped, and no quant exists for it.
  - `TestValidateMove_NotPlanned`: validating twice → the second returns `ErrNotPlanned`. `CancelMove` on a done move → `ErrNotPlanned`.
  - `TestValidateMove_ConcurrentOnce`: two goroutines validate the same reception, each in its own transaction → exactly one succeeds, and the quant equals one reception.
  - `TestMoveHandler_Validate`: the HTTP route → 200 with the `negative` array. A move invisible to the caller (B's company) → 404.
  - In `core/internal/app/mcp_test.go`: assert that the operation catalog contains `POST /api/v1/stock_move/{id}/validate`, and that a caller without `stock_move:stock_move:write` is denied.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** `stock.go` following the algorithm above. Mount `MoveHandler` in `app.go` with `jwtMw, permMw, moduleRuntime.ActiveGateMiddleware()`, after the generic routes and before MCP.
- [ ] **Step 4: Run** `make run-back-tests BACKTESTPATH=./modules/warehouse/... ARGS="-race"` and `go test -race ./internal/mcpbridge ./orm/server && go test ./internal/app`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(warehouse): validate and cancel movements with weighted average cost`.

---

### Task 6: Screens, Graph preset, translations

**Files:**
- Create: `core/modules/warehouse/views/stock_location_views.ts`, `stock_quant_views.ts`, `stock_move_views.ts`, `stock_move_line_views.ts`
- Modify: `warehouse_views.ts`, `product_views.ts`, `warehouse_views.test.ts`, `core/modules/warehouse/i18n/*.pot|*.po`
- Create: `core/modules/warehouse/presets.go`
- Test: `core/modules/warehouse/presets_test.go`, `warehouse_views.test.ts`

**Interfaces:**
- Consumes: the routes from Tasks 1–5. The header actions call `ctx.runAction('validate')` and `ctx.runAction('cancel')`, which post to `/api/v1/stock_move/:id/<action>`, the same shape as sale's buttons.
- Produces:
  - `stockQuantGraphPreset`, seeded under `settings.ViewGraphKey("stock_quant")` per company where absent, and registered with `settings.RegisterGraphPreset("stock_quant", …)` in `Register`. Tiles use event's config keys:
    - `stk-value`: a stat tile, `field: "value"`, `aggregate: "sum"`, title "Total stock value".
    - `stk-by-loc`: a bar tile, `xField: "location_id"`, `yField: "value"`, `aggregate: "sum"`, title "Stock value by location".
    - `stk-qty-product`: a bar tile, `xField: "product_id"`, `yField: "quantity"`, `aggregate: "sum"`, title "Quantity by product".

- [ ] **Step 1: Failing tests.**
  - `presets_test.go`: after `Migrate`, each company has a `views.stock_quant.graph` setting with the three tile ids, and an existing layout is left untouched.
  - `warehouse_views.test.ts`:
    - the routes `/warehouse/stock`, `/warehouse/moves`, `/warehouse/moves/:id`, `/warehouse/move_lines/:id`, `/warehouse/locations` exist;
    - the move form has header buttons `warehouse.validateMove` (visible when `status eq planned`) and `warehouse.cancelMove` (same), plus `statusBar: { field: 'status' }`;
    - `lines` is `{ entity: 'stock_move_line', kind: 'one2many', inverseField: 'move_id' }`, in a notebook page "Lines" placed first, with the columns `product_id`, `variant_id`, `asked_qty`, `done_qty`, `packages`, `uom_id`;
    - a notebook page "Delivery details" holds the `address` composite, `carrier`, `tracking_number`, `weight`, `weight_uom_id` (filter `type: weight`), `shipping_date`, `incoterm` (a selection of the 11 codes) and `delivery_note`;
    - `partner_id` is a many2one to `contact`, with `widgetOptions.fillFields` copying its `address_*` into the move;
    - the line list's row click opens `/warehouse/move_lines/:id` (`formPath`);
    - the stock list's default view mode is `graph`;
    - the product form has a "Stock" notebook page with a `stock_quant` one2many (`inverseField: 'product_id'`, read-only, columns `location_id`, `variant_id`, `quantity`, `value`, `negative`) and a `stock_cost` one2many (read-only: `variant_id`, `average_cost`).
- [ ] **Step 2: Run** `make test-front` filtered to the warehouse package, and the Go preset test. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Write the descriptors, following `sale/views/invoice_views.ts` (header buttons + `registerHeaderButtonAction`, notebook `addNode` operations) and `event`/`project` for the presets.
  - Add the menu entries to the warehouse dashboard: Stock, Movements, Locations.
  - Add the msgids to `i18n/warehouse.pot` and the `fr.po` translations.
  - Note on "On hand" (spec deviation): the read-only On hand and Average cost appear as the product form's Stock page. Those rows are already limited to the active company's visible warehouses by the row scope, and the Graph/aggregate gives the sums. No per-company stored column is added. Record this in the ADR.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(warehouse): stock, movement and location screens with default graph`.

---

### Task 7: Docs, seed, full verification

**Files:**
- Create: `docs/warehouse-stock.md` (why it exists, the model, a Mermaid lifecycle `planned → done | cancelled`, the cost formula with a worked example, company visibility, pitfalls)
- Create: `docs/adr/ADR-048-warehouse-stock.md` (the chosen approach A vs B/C, per-company cost, the On hand rendering decision)
- Modify:
  - `CLAUDE.md`: the `core/modules/warehouse` paragraph, covering the tables, the validate service, read-only tables, scope and pitfalls;
  - `docs/mcp.md`: the two new operations;
  - `core-front/apps/shell/src/lib/dev-seed.ts` (the light seed): two warehouses, a reception of 3 products, a planned delivery.

- [ ] **Step 1:** Write the docs and the seed. Pitfalls to cover:
  - Typed `Repository[T]` reads bypass the scope.
  - Quants change only through `ValidateMove`.
  - A shared warehouse is valued at its owner's cost.
  - Units aren't converted.
- [ ] **Step 2: Run** `make test`. Expected: all three chains green, with coverage at or above the floors.
- [ ] **Step 3: Run** `make test-upgrade-docker`. Expected: PASS with no new step (new tables only, plus `product.type` backfilled by `Migrate`). If it fails, add a step in `tools/eerp-upgrade/internal/steps/steps.go`; never loosen the verification.
- [ ] **Step 4: Run** `graphify update .`.
- [ ] **Step 5: Commit** `docs(warehouse): stock guide, ADR-048, MCP and CLAUDE.md`. Then open the PR to `dev` with the CLA section, a note on the upgrade tool ("new tables and a defaulted column backfilled at boot: no step"), and the MCP impact (two admitted operations, tested).

---

## Next plans

- **PR 2, Sale:** `invoice`/`quote.company_id`, `price_list.company_id` and the pricing filter, default warehouses per company, delivery on confirm, the cancel hook, the sale-line availability check.
- **PR 3, Inter-company:** `company.contact_id`, `intercompany_rule`, rule pricing at confirm, the twin reception on delivery validation.
- **PR 4, POS:** market locations, bootstrap stock, sync deductions (`pos_ticket_id`), restock and return routes, till cache and warning, the return screen at close.

Each one is written after the previous PR merges, against its real interfaces.
