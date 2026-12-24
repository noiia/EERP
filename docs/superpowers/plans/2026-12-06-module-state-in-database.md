# Module state in the database + deferred module data purge — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist each module's state in Postgres (reconciled with `module.json` at boot, the file winning only for fields it changed), and let an admin schedule a module's data for deletion after a delay, with a Developer screen to watch and roll back.

**Architecture:** `internal/module` gains two workspace-wide tables (`module_state`, `module_purge`, plus a one-row `module_purge_setting`), a pure field-by-field reconcile run inside the boot schema lock, and a `PurgeService` (schedule / rollback / list / hourly sweeper). The in-memory gate is filled from `module_state`; `module.json` writes become best effort. The frontend adds a *Delete data* button on `/appstore/:id` and a *Data deletion* accordion in Settings → Developer.

**Tech Stack:** Go (Echo v5, core/orm, pgx), Next.js App Router + MUI, vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-module-state-in-database-design.md`

## Global Constraints

- Tables are workspace-wide: no `tenant_id`, off the generic CRUD surface, created with `ensureTable`/`ensureColumns` inside `withSchemaLock` (same as `module_operation_log`).
- File wins only for fields whose value differs from the stored `manifest`; equal hash = nothing to compare.
- A failed `module.json` write never rolls back a state change; it is logged (`opLog` level `warn`).
- Purgeable = `app_mode: true` and name not in `{contact, website, appstore}`.
- Purge refused unless: module inactive (409 `MODULE_ACTIVE`), no active module lists it in `depends` (409 `DEPENDENT_ACTIVE`), no pending purge (409 `PURGE_PENDING`), purgeable (422 `NOT_PURGEABLE`), known (404).
- Delay `delay_days` 1..365, default 30; outside → 400.
- Activation refused while a purge is pending: 409 `PURGE_PENDING`.
- Purge sweeper: hourly, advisory lock key `7311990004`, one transaction per purge, S3 deletes after COMMIT, sample keys (`pictures.IsSampleKey`) never deleted.
- Routes: `/api/v1/module_purges` group with `jwtMw, permMw` (permissions `module_purges:module_purges:*`, held by `*:*:*` only).
- Search with `rg`, prefix shell commands with `rtk`, use `zap` via `common.Logger` (never `fmt`/`log`).
- Every new UI string is a msgid in `core-front/apps/shell/i18n/shell.pot` + `fr.po`.
- `make test` (coverage floors) and `make test-upgrade` pass before push.

## Review Focus

1. **Container recreated with the image's original `module.json`** (hash equal to the stored one, file says `active: true`, row says false) → module stays inactive. Pinned in Task 1 (`TestReconcile/unchanged file keeps db`) and Task 2 (`TestBoot_KeepsDeactivatedAcrossFileReset`).
2. **Release bumps `version` only** → `version` updates, `active` stays as the admin left it. Task 1 (`TestReconcile/version bump keeps active`).
3. **A purge whose `DROP TABLE` fails half-way** (a foreign object depends on the 2nd table) → nothing dropped, row `failed` with the error, requester notified. Task 4 (`TestRunDue_FailureRollsBackEverything`).
4. **Activation of a module whose data was purged** → its tables exist again, empty, and `data_purged_at` is cleared. Task 2 (`TestSetActive_AfterPurgeRecreatesTables`).
5. **Read-only `module.json`** (chmod 0444 dir) → activate/deactivate still succeed, state persisted in DB, a `warn` line in the operation log, `GET /modules/:id` shows the DB value. Task 2 (`TestSetActive_ReadOnlyFileStillPersists`).

---

### Task 1: `module_state` table and pure reconcile

**Files:**
- Create: `core/internal/module/state.go`
- Test: `core/internal/module/state_test.go`

**Interfaces:**
- Produces:
  - `type ModuleState struct { ID uuid.UUID "db:\"id,pk\""; CreatedAt, UpdatedAt time.Time; Name string "db:\"name\""; Active bool "db:\"active\""; Manifest string "db:\"manifest\"" /* JSON text, column JSONB */; ManifestHash string "db:\"manifest_hash\""; DataPurgedAt *time.Time "db:\"data_purged_at\"" }` (no BaseModel, no soft delete — like `ModuleOperationLog`).
  - `const stateTable = "module_state"`; `func bootstrapStateTable(ctx context.Context, db *orm.DB) error` — ensureTable + ensureColumns + `CREATE UNIQUE INDEX IF NOT EXISTS uq_module_state_name ON module_state(name)`.
  - `func hashManifest(b []byte) string` — hex sha256.
  - `func reconcile(stored *ModuleState, fileBytes []byte) (next ModuleState, err error)` — pure. `stored == nil` → row seeded from the file (active = file's `active`). Equal hash → `next = *stored` unchanged. Otherwise decode both JSONs into `map[string]any`; `active` comes from the file only if `file["active"] != storedManifest["active"]` (compare with `reflect.DeepEqual`), else from `stored.Active`; `Manifest` = file JSON, `ManifestHash` = new hash.

- [ ] **Step 1: Write the failing table-driven test `TestReconcile`** with subtests:
  - `new module seeds from file`: `reconcile(nil, {"name":"crm","active":false,"version":"1"})` → `Active=false`, `ManifestHash=hashManifest(bytes)`.
  - `unchanged file keeps db`: stored `{Active:false, Manifest: <file>, ManifestHash: hash(file)}` where file says `active:true` → `Active=false`, hash unchanged.
  - `version bump keeps active`: stored manifest `{"active":true,"version":"1"}`, row `Active=false`; file `{"active":true,"version":"2"}` → `Active=false`, `Manifest` contains `"version":"2"`.
  - `deliberate active edit wins`: stored manifest `{"active":true}`, row `Active=true`; file `{"active":false}` → `Active=false`.
  - `invalid json`: file `{` → non-nil error.
- [ ] **Step 2:** `rtk go test ./internal/module -run TestReconcile` → FAIL (undefined).
- [ ] **Step 3:** Implement the interfaces above in `state.go`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** `rtk git add core/internal/module/state*.go && rtk git commit -m "feat(module): module_state table and field-by-field reconcile"`

### Task 2: Boot sync, DB-backed SetActive, App Store reads the DB

**Files:**
- Modify: `core/internal/module/runtime.go` (`bootLocked`, `SetActive`), `core/internal/module/manager.go` (`List`, `Get` overlay; `Patch` stays the file writer)
- Create: `core/internal/module/state_repo.go`
- Test: `core/internal/module/state_db_test.go`, adjust `runtime_test.go` / `manager_test.go` / `handler_test.go` where they assumed a file-write failure rolls back

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `func (r *Registry) syncStates(ctx context.Context, modules map[string]types.Module) error` — called in `bootLocked` right after `detector`, replaces the `r.active[mod.Name] = mod.Active` loop: for each module, read `module.json` bytes (`mod.Path`), `reconcile`, upsert the row (`Repository.Upsert` on `name`), set `r.active` from the row (forced `false` when a `pending` `module_purge` row exists — the table comes from Task 3; until then the check is a no-op function `hasPendingPurge` returning false, Task 3 fills it), and when the file's `active` differs from the row, rewrite it through `r.manager.Patch` best effort then store the new hash. Must run under the existing schema lock (it does, being inside `bootLocked`).
  - `bootStateTables` call added next to `bootstrapOperationLogTable`.
  - `type stateStore struct{ repo *orm.Repository[ModuleState] }` with `get(ctx, name) (*ModuleState, error)`, `upsert(ctx, ModuleState) error`, `setActive(ctx, name string, active bool) error`, `setHash(ctx, name, hash string) error`, `clearPurged(ctx, name) error`, `all(ctx) (map[string]ModuleState, error)`.
  - `SetActive` new order: appstore self-protection → (activate) refuse 409 `PURGE_PENDING` via `ErrPurgePending` → flip gate → `stateStore.setActive` (on error: restore gate, return error) → if activating and `DataPurgedAt != nil` or a WASM module has no loaded store: `r.Reload(ctx, name)` then `clearPurged` → (deactivating a WASM module) `delete(r.loadedWasm, name)` → `r.manager.Patch` best effort (error → `opLog.Log("backend","warn",…)`, not returned) → on success store the written file's hash → return the record from `r.manager.Get` overlaid with the DB.
  - `var ErrPurgePending = errors.New("module data purge pending")`; handler maps it to 409 `PURGE_PENDING`.
  - `Manager` gets an optional overlay: `func (m *Manager) WithStates(fn func(ctx context.Context) (map[string]ModuleState, error)) *Manager`; `List`/`Get` set `raw["active"]` from the row and add `raw["data_purged_at"]` (RFC3339 or nil), `raw["purgeable"]` (bool, rule from Global Constraints) and `raw["purge"]` (`{id, purge_at}` of the pending purge or nil — wired in Task 3). `app.go` builds the handler's manager with `.WithStates(moduleRuntime.States)`; `func (r *Registry) States(ctx) (map[string]ModuleState, error)`.

- [ ] **Step 1: Write failing DB tests** (`testdb.Open(t)`; module roots in `t.TempDir()` with a fake module.json; registry over that root; clean only the rows named after a `uuid.New()`-suffixed module name):
  - `TestBoot_SeedsStateFromFile`: after `Boot`, row exists with `active` = file's value.
  - `TestBoot_KeepsDeactivatedAcrossFileReset`: Boot, `SetActive(false)`, overwrite the file back to the original bytes (`active:true`), new Registry `Boot` → `IsActive == false`, and the file now says `"active": false`.
  - `TestBoot_FileEditWins`: Boot, then edit file `active:false` (a real change vs stored manifest), Boot → `IsActive == false`, row false.
  - `TestSetActive_ReadOnlyFileStillPersists`: chmod the module dir 0555 and file 0444, `SetActive(false)` → nil error, row false, `Logs` contains a `warn` entry; restore perms in `t.Cleanup`.
  - `TestSetActive_AfterPurgeRecreatesTables`: use a registered test Go module owning a table (pattern of `go_module_test.go`); set `data_purged_at`, `DROP TABLE` it, `SetActive(true)` → table exists (`to_regclass` not null), `data_purged_at` NULL.
  - `TestManagerGet_ReadsActiveFromDB`: row false, file true → `Get` returns `active:false`.
- [ ] **Step 2:** `CONFIG=$PWD/../eerp-config.json rtk go test ./internal/module -run 'TestBoot_|TestSetActive_|TestManagerGet_'` → FAIL.
- [ ] **Step 3:** Implement the interfaces above; wire `.WithStates` in `core/internal/app/app.go:878`.
- [ ] **Step 4:** `CONFIG=$PWD/../eerp-config.json rtk go test ./internal/module ./internal/app` → PASS (fix existing tests that asserted rollback on file-write failure: they now assert success + warn log).
- [ ] **Step 5:** Commit `feat(module): persist module state in the database, file wins only for changed fields`.

### Task 3: Purge scheduling, rollback, list, delay setting + routes

**Files:**
- Create: `core/internal/module/purge.go`, `core/internal/module/purge_handler.go`
- Modify: `core/internal/module/runtime.go` (`hasPendingPurge`), `core/internal/app/app.go` (mount group next to `modulesGroup`)
- Test: `core/internal/module/purge_test.go`, `core/internal/module/purge_handler_test.go`

**Interfaces:**
- Consumes: Task 2 (`stateStore`, `Registry.States`, `r.tableOwner`, `r.active`, module `depends` from `detector`).
- Produces:
  - `type ModulePurge struct { ID, CreatedAt, UpdatedAt; ModuleName string "module_name,index"; Tables string "tables" /* JSON array text */; PurgeAt time.Time "purge_at"; RequestedBy uuid.UUID "requested_by"; RequestedTenant uuid.UUID "requested_tenant"; Status string "status" /* pending|done|failed|rolled_back */; Error string "error" }`; partial unique index `uq_module_purge_pending ON module_purge(module_name) WHERE status = 'pending'`.
  - `module_purge_setting` table: one row, column `delay_days INT`; absent = 30.
  - `func IsPurgeable(manifest map[string]any) bool`.
  - `func (r *Registry) OwnedTables(name string) []string` (sorted).
  - `type PurgeService struct` — `func NewPurgeService(db *orm.DB, reg *Registry, objects ObjectDeleter, notify PurgeNotifier) *PurgeService`; `type ObjectDeleter interface{ Delete(ctx context.Context, key string) error }` (nil allowed = no S3); `type PurgeNotifier func(ctx context.Context, tenant, user uuid.UUID, title, body string)`.
  - `Schedule(ctx, module string, tenant, user uuid.UUID) (ModulePurge, error)` — checks in the Global Constraints order; sentinel errors `ErrModuleActive`, `ErrDependentActive`, `ErrNotPurgeable`, `ErrPurgePending`, `ErrModuleNotFound`; captures `OwnedTables`; `purge_at = now + delay`; op log `"purge"` entry.
  - `Rollback(ctx, id uuid.UUID) (ModulePurge, error)` — only `pending|failed` → `rolled_back`, else 409 `PURGE_NOT_PENDING`; op log entry.
  - `type PurgeView struct { ModulePurge; TableList []string "json:\"tables\"" /* decoded from Tables, shadows it on the wire */; RequestedByEmail string "json:\"requested_by_email\""; Rows int64 "json:\"rows\""; SizeBytes int64 "json:\"size_bytes\"" }` — email from `users`, rows from `pg_class.reltuples` (never `count(*)`, ADR-032), size from `pg_total_relation_size`, missing table = 0.
  - `List(ctx) ([]PurgeView, error)` — pending + failed first, then the newest 50 others, ordered by `purge_at`.
  - `DelayDays(ctx) (int, error)`, `SetDelayDays(ctx, days int) error` (1..365 else `ErrInvalidDelay` → 400).
  - `func (r *Registry) hasPendingPurge(ctx, name) (bool, error)` real implementation; `Manager` overlay's `purge` field filled.
  - Handler `PurgeHandler` routes in `app.go`: group `/api/v1/module_purges` with `jwtMw, permMw`: `GET ""` List → `{data, total}`; `POST ""` `{module}` → 201 record; `DELETE "/:id"` → 200 record; `GET "/settings"` → `{delay_days}`; `PUT "/settings"` → `{delay_days}`. Tenant and user from the JWT identity (same helpers the backup handler uses).

- [ ] **Step 1: Write failing tests**:
  - `TestIsPurgeable` table: `{app_mode:true,name:crm}`→true; `app_mode:false`→false; `contact`/`website`/`appstore` with `app_mode:true`→false.
  - `TestSchedule` subtests: active module → `ErrModuleActive`; inactive module with an active dependent → `ErrDependentActive`; second schedule → `ErrPurgePending`; ok → `PurgeAt` within 1 s of `now+30*24h`, `Status=="pending"`, `Tables` equals `OwnedTables`.
  - `TestRollback`: pending → `rolled_back`; rolled_back again → 409 error.
  - `TestSetActive_RefusedWhilePurgePending` → `ErrPurgePending`.
  - `TestSetDelayDays`: 0 and 366 → `ErrInvalidDelay`; 7 → next `Schedule` purges at `now+7d`.
  - `TestPurgeHandler` (httptest, like `handler_test.go`): status codes 201/409 `MODULE_ACTIVE`/422 `NOT_PURGEABLE`/404/400 for each sentinel; `GET` envelope `{data,total}`.
- [ ] **Step 2:** `CONFIG=$PWD/../eerp-config.json rtk go test ./internal/module -run 'Purge|Schedule|Rollback|DelayDays'` → FAIL.
- [ ] **Step 3:** Implement; mount in `app.go` next to `modulesGroup`.
- [ ] **Step 4:** Same + `./internal/app` → PASS. `rtk go test ./internal/app -run TestRoutes` (route table test) updated with the 5 new routes.
- [ ] **Step 5:** Commit `feat(module): schedule, roll back and list module data purges`.

### Task 4: Purge sweeper + module background loops honor deactivation

**Files:**
- Modify: `core/internal/module/purge.go` (add `RunDue`, `Run`), `core/internal/app/app.go` (`App.Run`: start `purges.Run`; gate sale quote-expiry and event sweep loops with `a.modules.IsActive("sale")` / `IsActive("event")`)
- Test: `core/internal/module/purge_run_test.go`

**Interfaces:**
- Consumes: Task 3.
- Produces:
  - `RunDue(ctx context.Context, now time.Time) error` — `pg_try_advisory_lock(7311990004)` (skip if held, unlock after); for each `pending` row with `purge_at <= now`, one `orm.Transact`: collect S3 keys (`picture`/`attachment` rows with `table_name = ANY(tables)`, plus `object_key` of `chat_attachment`/`team_file` when among `tables`), `DROP TABLE <quoted>` each (no CASCADE), `DELETE FROM picture|attachment WHERE table_name = ANY($1)`, `DELETE FROM app_settings WHERE key LIKE '<module>.%' OR key LIKE ANY(views.<table>.%)`, `UPDATE module_purge SET status='done'`, `UPDATE module_state SET data_purged_at=now()`, delete `r.tableOwner` entries; after COMMIT delete non-sample keys via `ObjectDeleter` (errors only logged). On error: rollback, mark `failed` + `error` in a separate statement, call `PurgeNotifier` (title `"Module data purge failed"`, body = module + error). On success, notify `"Module data deleted"`.
  - `Run(ctx)` — `RunDue` once, then hourly ticker until `ctx.Done()`.
  - In `app.go`: `NewPurgeService(app.DB, moduleRuntime, objectStoreOrNil, func(...){ a.notify.Personal(ctx, tenant, user, notify.Message{Category: "modules", ...}) })`; register notify category `modules` (label "Modules") with its msgid in the shell `.po` files (see notify "Adding a category").

- [ ] **Step 1: Write failing tests** (test Go module with two owned tables, seeded rows, a picture row anchored on one of them, a fake `ObjectDeleter` recording keys, a fake notifier):
  - `TestRunDue_DropsDueOnly`: one purge due, one in the future → first's tables gone, second's intact; due row `done`; `data_purged_at` set; fake deleter got the picture key; sample key `t/_samples/x.png` not deleted.
  - `TestRunDue_FailureRollsBackEverything`: create a view depending on the 2nd table → no table dropped, row `failed`, `error` non-empty, notifier called once.
  - `TestRunDue_SkipsWhenLockHeld`: hold lock 7311990004 on another connection → returns nil, nothing changed.
- [ ] **Step 2:** `CONFIG=$PWD/../eerp-config.json rtk go test ./internal/module -run TestRunDue` → FAIL.
- [ ] **Step 3:** Implement; wire in `App.Run`; add the `IsActive` guards to the sale and event loops.
- [ ] **Step 4:** Same + `rtk go test ./internal/app` → PASS.
- [ ] **Step 5:** Commit `feat(module): hourly sweeper drops due module data`.

### Task 5: MCP admission

**Files:**
- Modify: `core/internal/mcpbridge/bridge.go:83-86` (add `"module_purges"` beside `"backups"`), `core/internal/mcpbridge/server.go` (tool/operation description if it lists module operations), `docs/mcp.md`
- Test: `core/internal/mcpbridge/server_test.go`, `core/internal/app/mcp_test.go`

**Interfaces:**
- Consumes: Task 3 routes.

- [ ] **Step 1: Write failing tests**: operation catalog contains `GET /api/v1/module_purges`, `POST /api/v1/module_purges`, `DELETE /api/v1/module_purges/:id`; a caller without `module_purges:module_purges:write` gets 403 through MCP on the POST.
- [ ] **Step 2:** `rtk go test -race ./internal/mcpbridge ./orm/server && rtk go test ./internal/app -run MCP` → FAIL.
- [ ] **Step 3:** Admit the root; document the three operations and that a purge spans every tenant in `docs/mcp.md`.
- [ ] **Step 4:** Same commands → PASS.
- [ ] **Step 5:** Commit `feat(mcp): expose module data purges`.

### Task 6: App Store — Delete data button and badge

**Files:**
- Create: `core-front/apps/shell/app/app/appstore/[id]/DeleteDataButton.tsx`, `core-front/apps/shell/src/lib/module-purges.ts`
- Modify: `core-front/apps/shell/app/app/appstore/[id]/page.tsx` (render next to `ActivateButton`, line ~94), `ActivateButton.tsx` (disabled with tooltip "Data deletion is scheduled for this module." when `record.purge`), `core/modules/appstore/views/modules_views.ts` (`AppStoreModule` gains `purgeable?: boolean`, `data_purged_at?: string | null`, `purge?: { id: string; purge_at: string } | null`), `core-front/apps/shell/i18n/shell.pot` + `fr.po`
- Test: `DeleteDataButton.test.tsx`, `module-purges.test.ts`

**Interfaces:**
- Consumes: Task 2 record fields, Task 3 routes.
- Produces (`src/lib/module-purges.ts`, `'use server'`, `apiRequest` + `revalidateTag('modules','max')` like `module-actions.ts`):
  - `interface ModulePurge { id: string; module_name: string; tables: string[]; purge_at: string; requested_at: string; requested_by_email?: string; status: 'pending'|'done'|'failed'|'rolled_back'; error: string; rows: number; size_bytes: number }`
  - `schedulePurge(module: string): Promise<ModulePurge>`, `rollbackPurge(id: string): Promise<ModulePurge>`, `listPurges(): Promise<ModulePurge[]>`, `getPurgeDelay(): Promise<number>`, `setPurgeDelay(days: number): Promise<number>`.
- `DeleteDataButton({ name, active, purgeable, purge, dataPurgedAt, tables })`: hidden without `module_purges:module_purges:write` or when `!purgeable`; when `purge` → a warning `Chip` "Data deletion scheduled {date}"; when `dataPurgedAt` → `Chip` "Data deleted"; otherwise an outlined error `Button` "Delete data", disabled while `active` (tooltip "Deactivate the module first."), opening a confirm `Dialog` that lists the tables and the purge date; confirm → `schedulePurge`, `router.refresh()`; error → `ErrorAlert`.

- [ ] **Step 1: Write failing tests**: hidden when not purgeable; disabled while active; confirm calls `schedulePurge('crm')` (mocked) and refreshes; shows the scheduled chip when `purge` set; `ErrorAlert` on 409.
- [ ] **Step 2:** `cd core-front && rtk vitest run apps/shell/app/app/appstore` → FAIL.
- [ ] **Step 3:** Implement; add msgids.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(appstore): delete a deactivated module's data`.

### Task 7: Settings → Developer — Data deletion

**Files:**
- Create: `core-front/apps/shell/src/components/ModulePurgeSettings.tsx`, `core-front/apps/shell/src/lib/countdown.ts`
- Modify: `core-front/apps/shell/src/components/DeveloperSettings.tsx` (new `Accordion` "Data deletion" after "Automated backups", line ~197), `.pot`/`.po`
- Test: `ModulePurgeSettings.test.tsx`, `countdown.test.ts`, `DeveloperSettings.test.tsx` (accordion present)

**Interfaces:**
- Consumes: Task 6 `src/lib/module-purges.ts`.
- Produces: `formatCountdown(ms: number): string` → `"29d 23:59:59"`, `"0d 00:00:00"` for `ms <= 0`.
- `ModulePurgeSettings`: loads `listPurges()` + `getPurgeDelay()`; a 1 s `setInterval` re-renders countdowns; MUI `Table` columns Module, Tables, Rows, Size, Requested by, Requested at, Status, Purge in; *Roll back* button on `pending|failed` rows (`rollbackPurge`, then reload); a number `TextField` "Delay before deletion (days)" + Save (`setPurgeDelay`); errors via `ErrorAlert`; follow `BackupSettings.tsx`'s structure.

- [ ] **Step 1: Write failing tests**: `formatCountdown` cases (`0`, `-5`, `86_400_000 + 3_723_000` → `"1d 01:02:03"`); component renders a pending row with its countdown (fake timers advance 1 s → text changes); Roll back calls `rollbackPurge(id)`; Save with 0 shows the server's 400 `ErrorAlert`.
- [ ] **Step 2:** `cd core-front && rtk vitest run apps/shell/src/components/ModulePurgeSettings apps/shell/src/lib/countdown` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(settings): data deletion screen with countdown and rollback`.

### Task 8: Docs, upgrade tool check, full gate

**Files:**
- Create: `docs/adr/ADR-047-module-state-in-database.md` (supersedes ADR-009's "module.json is the persisted state"; Mermaid of the boot reconcile; why approach A; pitfalls: purge spans every tenant, next restart recreates tables empty, other replicas learn at restart)
- Modify: `CLAUDE.md` (`internal/module/` paragraph: `module_state`, reconcile rule, purge routes/permissions, sweeper lock 7311990004), `docs/roadmaps/app-store.md`, `docs/adr/ADR-009-live-module-lifecycle.md` (status line → superseded in part by ADR-047)

- [ ] **Step 1:** Write the docs above.
- [ ] **Step 2:** `rtk make test-upgrade` → PASS (new tables are additive and created by boot; if schema verification fails, add a step in `tools/eerp-upgrade/internal/steps/steps.go`, never loosen the check).
- [ ] **Step 3:** `rtk make test` → all three chains green, coverage floors met.
- [ ] **Step 4:** `graphify update .`
- [ ] **Step 5:** Commit `docs(module): ADR-047 module state in the database and deferred data purge`.
