# User Cron Code (Go → WASM) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users write Go crons in the cron form, compile each into its own WASM executable in a separate builder service, and run it sandboxed with access to EERP only through the API as the cron's run-as user; add recurring schedules, a `stopped` status and per-workspace run limits.

**Architecture:** `cron` gains `kind`/`code`/`schedule`/`timezone`/`build_*`; the `.wasm` lives in the excluded `cron_build` table. `tools/cron-builder` (NATS `cron.build` or HTTP) lints and compiles; `internal/cron` runs the module in Wasmtime with a memory limiter, epoch timeout and two host functions that dispatch into the API router through the MCP bridge with a minted token for the run-as user. Built-in Go actions keep working unchanged.

**Tech Stack:** Go, wasmtime-go, Go `GOOS=wasip1`, NATS, `github.com/robfig/cron/v3`, Next.js + CodeMirror 6 (`@uiw/react-codemirror`, `@codemirror/lang-go`).

**Spec:** `docs/superpowers/specs/2026-12-06-cron-wasm-code-design.md`

## Global Constraints

- `kind`: `action` (default) | `code`. `status`: `deactivated` | `active` | `stopped` | `archived` (that order).
- `build_status`: `none` | `ok` | `failed` | `stale`. A code cron with `build_status ≠ ok` is stored `stopped` whatever status the write asked for; never refuse the write for it.
- A successful build moves `stopped` → `active`; `deactivated`/`archived` unchanged.
- An action cron whose `action_id` is unregistered is stored `stopped`.
- Permission `cron:code:write`; role technical name `cron_developer` (holds `cron:code:write`, `cron:cron:read`, `cron:cron:write`).
- Limits key `cron.limits`, route `GET|PUT /api/v1/settings/cron` (`settings:cron:read|write`): `memory_mb` 64 (16–512), `timeout_seconds` 60 (5–900), `max_api_calls` 1000 (1–100000); out of range → 400.
- Config: `cron_builder_url` (HTTP fallback), `cron_max_concurrent` (default 4); NATS wins when `nats_url` is set (subject `cron.build`, queue group `cron-builders`, version subject `eerp.version.cron-builder`).
- Builder: Go toolchain pinned to the core's Go version, `GOPROXY=off`, `GOFLAGS=-mod=vendor`, 60 s build timeout, unprivileged user, temp dir per request. Imports: standard library + `eerp` only; `unsafe`, `syscall`, `os/exec`, `net`, `net/*`, `plugin` refused.
- User code entry point: `func Run(ctx *eerp.Context) error` in `package main`; the builder injects `main`.
- API surface reachable from WASM = the MCP operation catalog; 4 MiB per response.
- Schedule: 5-field expression or `@daily`-style descriptor; `timezone` IANA, empty = UTC; invalid → 422.
- Every schema change: additive only; run `make test-upgrade`.
- Coverage: core ≥ 85 %, frontend ≥ 80 %. `make test` green before every push. MCP docs and tests updated (CLAUDE.md "Keep MCP aligned").

## Review Focus

- **Two replicas, one due cron** → exactly one run (claim with `FOR UPDATE SKIP LOCKED`, `execution_date` advanced before the run). Test in Task 7.
- **Code edited after a good build, then saved as active** → stored `stopped`, `build_status = stale`, the old `.wasm` is never run. Test in Task 3.
- **Infinite loop / memory blow-up in user code** → run killed at the tenant's limit, history row failed with "timeout"/"memory limit" in the log, scheduler keeps going. Test in Task 6.
- **User code calling a route its run-as user lacks, another tenant's id, or a non-MCP route (`/api/v1/database-management/…`)** → 403/404 returned to the code as an error, nothing written. Test in Task 6.
- **Builder down or not configured** → Lint/Build answer 503 `BUILDER_UNAVAILABLE`, cron stays `stopped`, no partial `cron_build` row. Test in Task 5.

---

### Task 1: Schema, statuses, schedule parsing, config

**Files:**
- Modify: `core/internal/cron/models.go` (new `Cron` fields; `CronBuild` type)
- Create: `core/internal/cron/schedule.go`, `schedule_test.go`
- Modify: `core/modules/cron/module.go` (register `CronBuild` with `orm.WithExcluded()`, mark `build_status`/`build_output`/`built_at` read-only the way other read-only columns are; `Migrate`: unique live index `cron_build(tenant_id, cron_id) WHERE deleted_at IS NULL`; backfill `kind = 'action'`, `build_status = 'none'` where NULL)
- Modify: `core/internal/types/config.go` (`CronBuilderURL string json:"cron_builder_url" needed:"false"`, `CronMaxConcurrent int json:"cron_max_concurrent" needed:"false"`, default 4), `config_test.go`, `eerp-config.example.json`, `eerp-config.docker.example.json`
- Modify: `core/go.mod` (`github.com/robfig/cron/v3`)

**Interfaces:**
- Produces: `Cron.Kind, Code, BuildStatus, BuildOutput string; Schedule, Timezone *string; BuiltAt *time.Time`; `CronBuild{BaseModel; CronID uuid.UUID; SourceHash string; Wasm []byte; Size int}`; constants `KindAction, KindCode`, `StatusDeactivated, StatusActive, StatusStopped, StatusArchived`, `BuildNone, BuildOK, BuildFailed, BuildStale`; `func NextRun(schedule, timezone string, after time.Time) (time.Time, error)`; `func ValidateSchedule(schedule, timezone string) error`.

- [ ] **Step 1: Write failing tests** in `schedule_test.go` (table-driven): `NextRun("0 6 * * 1-5", "Europe/Paris", Fri 2026-12-04 07:00 Paris)` → Mon 2026-12-07 06:00 Paris; `"@daily"`, `""` timezone → next UTC midnight; `ValidateSchedule("61 * * * *", "")` and `ValidateSchedule("@daily", "Mars/Olympus")` → error. A DB test (`testdb.MigrateModules(t, app, "auth", "cron")`) asserts `cron_build` exists, the unique index rejects a second live row for one cron, and an existing row reads `kind = 'action'`.
- [ ] **Step 2: Run** `rtk go test ./internal/cron/... ./modules/cron/...` from `core/`. Expected: FAIL.
- [ ] **Step 3: Implement** the fields, `CronBuild`, migration and `schedule.go` (`cron.NewParser(Minute|Hour|Dom|Month|Dow|Descriptor)`, `time.LoadLocation`).
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Run** `make test-upgrade` (from repo root). Expected: PASS.
- [ ] **Step 6: Commit** `feat(cron): code cron schema, schedules and stopped status`

### Task 2: Run limits setting

**Files:**
- Create: `core/internal/cron/limits.go`, `limits_test.go`
- Modify: `core/internal/app/app.go` (mount `GET|PUT /api/v1/settings/cron` in the settings group with `jwtMw, permMw`)

**Interfaces:**
- Produces: `type Limits struct{ MemoryMB, TimeoutSeconds, MaxAPICalls int }` (JSON `memory_mb`, `timeout_seconds`, `max_api_calls`); `func DefaultLimits() Limits`; `func LoadLimits(ctx, store *settings.Repository, tenant uuid.UUID) (Limits, error)`; `func (l Limits) Validate() error`; handler `LimitsHandler{GetLimits, PutLimits}`.

- [ ] **Step 1: Write failing tests:** absent key → `{64, 60, 1000}`; PUT `{memory_mb: 600}` → 400; PUT `{128, 300, 5000}` → 200 and GET returns it; another tenant still reads defaults; unreadable stored JSON → defaults.
- [ ] **Step 2: Run** `rtk go test ./internal/cron/ -run Limits`. Expected: FAIL.
- [ ] **Step 3: Implement**, same shape as `core/modules/warehouse/reference.go`'s `LoadSettings`/`GetSettings`/`PutSettings` (tenant-wide slot `company_id = uuid.Nil`). Ranges: memory 16–512, timeout 5–900, calls 1–100000.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cron): per-workspace run limits setting`

### Task 3: Write rules, permission and the cron_developer role

**Files:**
- Modify: `core/modules/cron/handler.go` (Create/Update), `handler_test.go`
- Create: `core/modules/cron/rules.go`, `rules_test.go`, `core/modules/cron/seed.go`
- Modify: `core/internal/app/app.go` (call `cronmodule.SeedDeveloperRole` next to `auth.SeedWebsiteRoles`, ~line 1043, and in the dev-admin seed path)

**Interfaces:**
- Produces: `func applyStatusRules(c *cron.Cron, actionExists func(string) bool)` (pure: forces `stopped` per the Global Constraints); `func SeedDeveloperRole(ctx, db *orm.DB, tenant uuid.UUID) error` (deterministic ids like `auth.SeedDefaultRoles`, `UpsertPartial` on permission `code`).
- Consumes: `cron.ValidateSchedule`, `cron.NextRun` (Task 1); `auth.PermissionRepository.Has`.

- [ ] **Step 1: Write failing tests** (`rules_test.go` table + handler DB tests under a fresh tenant):
  - code cron, `build_status ok`, asked `active` → `active`; `stale`/`failed`/`none`/empty code → `stopped`.
  - action cron with unknown `action_id` asked `active` → `stopped`; known → `active`.
  - Update changing `code` of an `ok` cron → `build_status stale`, `stopped`.
  - Caller without `cron:code:write`: POST with `kind: code` → 403; PUT changing `code` or `run_as_user_id` of a code cron → 403; PUT changing only `name` → 200.
  - `schedule: "bad"` → 422; valid schedule with empty `execution_date` → `execution_date` = `NextRun(...)`.
  - `build_status`/`build_output`/`built_at` in a request body are ignored.
  - `SeedDeveloperRole` twice → one role `cron_developer` with exactly the three permissions.
- [ ] **Step 2: Run** `rtk go test ./modules/cron/...`. Expected: FAIL.
- [ ] **Step 3: Implement** rules, permission checks in Create/Update (resolve the caller's roles from the identity, `perms.Has(ctx, roles, "cron:code:write")`), schedule handling, role seed.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cron): status rules, code permission and cron_developer role`

### Task 4: cron-builder service and the eerp SDK

**Files:**
- Create: `tools/cron-builder/` — `go.mod`, `main.go` (HTTP `POST /build`, `GET /version`, `-healthcheck`), `natsworker.go` (queue subscribe `cron.build` / `cron-builders`, version subject), `build.go` (lint + build), `build_test.go`, `natsworker_test.go`, `Dockerfile` (`ARG EERP_VERSION`, golang base pinned to the core's Go version, non-root user), `sdk/eerp/eerp.go` (+ `go.mod`, the module vendored into the build template), `template/main.go.tmpl`, `README.md`
- Modify: `.github/services.json` (entry `cron-builder`), `.github/.testcoverage-cron-builder.yml`, `compose.yml` + `compose.prod.yml` (service `cron-builder`, same posture as `pdf-service`), `infra/bootstrap-prod.sh` if it lists images, `Makefile` (`test-cron-builder` in `test`)

**Interfaces:**
- Produces (wire contract, duplicated by hand in core like pdf-service's): request `{"op":"lint"|"build","source":"..."}`; reply `{"ok":bool,"output":"...","wasm":"<base64>"}` (`wasm` only on a successful build).
- SDK: `type Context struct{}`; `func (c *Context) List(entity string, q Query) (Page, error)`, `Get(entity, id string) (map[string]any, error)`, `Create(entity string, body map[string]any) (map[string]any, error)`, `Update(entity, id string, body map[string]any) (map[string]any, error)`, `Delete(entity, id string) error`, `Call(method, path string, q Query, body any) (Response, error)`, `Log(format string, args ...any)`; `type Query map[string]string`; `type Page struct{ Data []map[string]any; Total int }`; host imports `//go:wasmimport eerp call` `(reqPtr, reqLen uint32) uint32` (returns response length, 0 = none) and `//go:wasmimport eerp result` `(dstPtr uint32)` (copies the pending response). Response envelope JSON `{"status":int,"data":any,"error":string}`; a status ≥ 400 or `error` becomes a Go `error`.

- [ ] **Step 1: Write failing tests** in `build_test.go`: valid `Run` source → `ok`, non-empty wasm starting with `\x00asm`; syntax error on line 5 → `ok:false`, output contains `cron.go:5:`; `import "os/exec"` → `ok:false`, output names the import; unformatted code → lint output names `gofmt`; `op: lint` never returns wasm; a source with a `for {}` compile succeeds (runtime limits are core's job); build over the timeout (inject a short timeout) → `ok:false`, "timed out".
- [ ] **Step 2: Run** `cd tools/cron-builder && rtk go test ./...`. Expected: FAIL.
- [ ] **Step 3: Implement.** Temp dir per request with `go.mod` + `vendor/` + `cron.go` (user) + generated `main.go` (`func main(){ if err := Run(&eerp.Context{}); err != nil { fmt.Fprintln(os.Stderr, err); os.Exit(1) } }`); lint = parse imports against the allowlist, `gofmt -l`, `go vet`; build = `GOOS=wasip1 GOARCH=wasm go build -o cron.wasm`; rewrite temp paths to `cron.go:`; concurrency cap via a semaphore (env `BUILD_CONCURRENCY`, default 2).
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Run** `docker compose build cron-builder`. Expected: image builds.
- [ ] **Step 6: Commit** `feat(cron-builder): lint and compile user cron code to WASM`

### Task 5: Core builder client, Lint and Build routes

**Files:**
- Create: `core/internal/cron/builder.go` (interface + HTTP and NATS clients), `builder_test.go`
- Modify: `core/modules/cron/handler.go` (`Lint`, `Build`), `handler_test.go`
- Modify: `core/internal/app/app.go` (pick NATS when `nats_url`, else HTTP when `cron_builder_url`, else nil; mount `POST /api/v1/cron/:id/lint|build` after the generic block, `jwtMw, permMw, ActiveGate`; register `versions.Register(version.Service{Name: "cron-builder", ...})`)
- Modify: `core-front/apps/shell/i18n/*` (the "Cron builder" service label msgid)

**Interfaces:**
- Produces: `type Builder interface{ Run(ctx context.Context, op, source string) (BuildResult, error) }`; `type BuildResult struct{ OK bool; Output string; Wasm []byte }`; `func NewHTTPBuilder(baseURL string) Builder`; `func NewNATSBuilder(nc *nats.Conn) Builder`; `var ErrBuilderUnavailable`.
- Consumes: `applyStatusRules` (Task 3).

- [ ] **Step 1: Write failing tests** with a fake `Builder`:
  - Lint OK → 200 `{ok:true}`, `build_output` stored, `build_status` unchanged, no `cron_build` row.
  - Build OK on a `stopped` cron → `{ok:true, record}`, `build_status ok`, `built_at` set, status `active`, one live `cron_build` with `source_hash = sha256(code)`; on a `deactivated` cron status stays `deactivated`.
  - Build fails → `build_status failed`, status `stopped`, output stored, previous `cron_build` removed.
  - Builder nil or returning `ErrBuilderUnavailable` → 503 `BUILDER_UNAVAILABLE`, nothing written.
  - Concurrent Build on one cron → second answers 409 `BUILD_RUNNING` (per-cron in-process lock + advisory lock on the cron id).
  - Caller without `cron:code:write` → 403; an action cron → 422.
  - HTTP and NATS clients round-trip the wire contract against an `httptest.Server` / in-process NATS test server (same as `internal/reports` tests).
- [ ] **Step 2: Run** `rtk go test ./internal/cron/ ./modules/cron/`. Expected: FAIL.
- [ ] **Step 3: Implement.** Build writes `cron_build` (hard delete the old row, insert new) and the cron fields in one transaction.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cron): lint and build routes through the cron builder`

### Task 6: WASM runner and the API host functions

**Files:**
- Create: `core/internal/cron/wasm.go` (Runner), `wasm_test.go` (WAT fixtures via `wasmtime.Wat2Wasm`, like `internal/module/wasm_test.go`)
- Modify: `core/internal/mcpbridge/bridge.go` (exported `CallAs`), `server_test.go`
- Modify: `core/internal/app/app.go` (build the `APICaller`: resolve roles/groups/permissions of the run-as user like `auth.Handler` login, mint `TokenService.IssueAccessWithTTL(user, roles, groups, perms, timeout+1m)`, call `bridge.CallAs`)

**Interfaces:**
- Produces: `type APICaller interface{ Call(ctx context.Context, tenant, user uuid.UUID, req APIRequest) (APIResponse, error) }` (defined in `internal/cron`); `type APIRequest struct{ Method, Path string; Query map[string]string; Body json.RawMessage }`; `type APIResponse struct{ Status int; Data any; Error string }`; `func NewRunner(engine *wasmtime.Engine, api APICaller) *Runner`; `func (r *Runner) Run(ctx context.Context, c Cron, wasm []byte, sourceHash string, lim Limits, logf func(string, ...any)) error`; in mcpbridge `func (b *Bridge) CallAs(ctx context.Context, authorization string, identity auth.Identity, method, path string, query map[string]string, body []byte) (Response, error)` — the existing `execute` path (operation lookup by method+path, catalog admission, `boundedResponse`, router path check), minus the MCP slot semaphore.

- [ ] **Step 1: Write failing tests** (WAT modules exporting `_start`, importing `eerp.call`/`eerp.result` and WASI `fd_write`):
  - stdout write lands in `logf`.
  - `loop br 0 end` with `timeout_seconds: 1` (engine with epoch interruption, ticker) → error containing `timeout` within ~2 s.
  - `memory.grow` past `memory_mb` → error containing `memory limit`.
  - `eerp.call` with `{"method":"GET","path":"/api/v1/crm"}` reaches a fake `APICaller` with the cron's tenant/run-as user; the module reads the response through `eerp.result`.
  - The 1001st call with `max_api_calls: 1000` → the host returns an error envelope, run fails "API call limit".
  - Same `sourceHash` twice → the module is compiled once (counter on the cache).
  - mcpbridge: `CallAs` to `/api/v1/database-management/databases` → error "unknown operation"; a run-as user without `crm:crm:read` → status 403 in the response; another tenant's record id → 404.
- [ ] **Step 2: Run** `rtk go test ./internal/cron/ -run Wasm` and `rtk go test -race ./internal/mcpbridge`. Expected: FAIL.
- [ ] **Step 3: Implement.** Engine config with `SetEpochInterruption(true)`; one ticker goroutine calling `engine.IncrementEpoch()` every 100 ms; per run `store.SetEpochDeadline(timeout/100ms)`, `store.Limiter(memoryMB<<20, -1, -1, -1, -1)`; `WasiConfig` with stdout/stderr to temp files read back into `logf`, no preopens/env/args; exit code ≠ 0 or trap → error. Compiled-module cache keyed by `sourceHash`, bounded to 32 entries (LRU). Host `call` stores the pending response per store.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cron): sandboxed WASM runner with API access as the run-as user`

### Task 7: Scheduler — claiming, recurrence, concurrency, code crons, Execute now, Delete

**Files:**
- Modify: `core/internal/cron/scheduler.go`, `scheduler_db_test.go`, `scheduler_test.go`
- Modify: `core/modules/cron/handler.go` (`Execute`, `Delete`), `handler_test.go`
- Modify: `core/internal/app/app.go` (`NewScheduler(..., runner, settingsRepo, cfg.CronMaxConcurrent)`; mount `POST /api/v1/cron/:id/execute`, `DELETE /api/v1/cron/:id` after the generic block)

**Interfaces:**
- Consumes: `Runner.Run`, `LoadLimits`, `NextRun`, `applyStatusRules`.
- Produces: `func (s *Scheduler) claimDue(ctx context.Context) ([]Cron, error)`; `func (s *Scheduler) RunNow(ctx context.Context, c Cron) (historyID uuid.UUID, err error)` (asynchronous: creates the history row first, returns its id, runs in a goroutine bounded by the same semaphore).

- [ ] **Step 1: Write failing tests:**
  - Two `claimDue` calls in parallel transactions on one due cron → the cron is returned once.
  - A recurring cron after a run (success and failure) → `execution_date = NextRun(schedule, tz, now)`; a one-shot → `nil`; a cron 3 occurrences late → one run.
  - A code cron with `build_status ok` runs its `cron_build.wasm` through the runner, with the tenant's limits; with no `cron_build` row → history failed, status `stopped`.
  - An action cron whose action vanished → history failed, status `stopped`.
  - With `cron_max_concurrent: 2` and 3 slow due crons → at most 2 run at once.
  - `POST /cron/:id/execute` → 202 `{history_id}`; on a code cron without `cron:code:write` → 403; while that cron runs → 409 `RUN_RUNNING`; result recorded in history, the `cron` activity and (on failure) a chatter `log` message with the error.
  - `DELETE /cron/:id` → cron soft-deleted, its `cron_build` hard-deleted; restoring it leaves it `stopped`/`build_status none`.
- [ ] **Step 2: Run** `rtk go test ./internal/cron/... ./modules/cron/...`. Expected: FAIL.
- [ ] **Step 3: Implement.** `claimDue`: in `orm.Transact`, `SelectForUpdate().SkipLocked()` on due active crons, then set each `execution_date` to its next occurrence (or `nil`) before commit; run outside the transaction. `attempt` dispatches on `Kind`; failure messages go through the existing `postChatterError`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cron): recurring schedules, claimed runs, code crons and execute now`

### Task 8: Frontend — form, code editor, buttons, schedule, limits page

**Files:**
- Modify: `core/modules/cron/views/cron_views.ts`, `cron_views.test.ts`, `core/modules/cron/i18n/*`
- Create: `core-front/packages/core-front/src/views/widgets/CodeWidget.tsx` (+ test), registered as `widget: 'code'` where widgets are registered; `core-front/packages/core-front/src/views/schedule-preview.ts` (+ test)
- Create: `core-front/apps/shell/app/app/settings/developer/crons/page.tsx` (+ test) for the limits, linked from Settings → Developer
- Modify: `core-front/packages/core-front/package.json` (`@uiw/react-codemirror`, `@codemirror/lang-go`)

**Interfaces:**
- Consumes: routes from Tasks 2, 5, 7. `CodeWidget` props are the standard field-widget props plus `language: 'go'` and `markers: {line: number, message: string}[]` parsed from `build_output` (`cron.go:<line>:<col>: <msg>`).
- Produces: `function parseBuildOutput(output: string): {line: number, col: number, message: string}[]`; `function describeSchedule(expr: string, t: (s: string) => string): string`.

- [ ] **Step 1: Write failing tests:**
  - `cron_views.test.ts`: form has `kind` (radio Built-in action/Code), `code` (`widget: 'code'`, visible when `kind = code`), `action_id`/`action_code` visible when `kind = action`, read-only `build_status`/`build_output`/`built_at`, `schedule`, `timezone`; status options `['deactivated','active','stopped','archived']`; header buttons `cron.lint`, `cron.build` (visible on code crons for `cron:code:write`), `cron.execute`; a new code cron's `code` default is the SDK template from the spec.
  - `parseBuildOutput("cron.go:5:2: undefined: foo")` → `[{line:5,col:2,message:'undefined: foo'}]`.
  - `describeSchedule('0 6 * * 1-5')` → `'Every weekday at 06:00'`; `''` → `'Runs once'`; invalid → `'Invalid schedule'`.
  - `CodeWidget` renders the value, calls `onChange`, shows a marker on line 5; read-only when the field is.
  - Limits page: loads `GET /api/v1/settings/cron`, saves PUT, shows the 400 message.
- [ ] **Step 2: Run** `rtk vitest run` for those files. Expected: FAIL.
- [ ] **Step 3: Implement.** Buttons use `ctx.runAction?.('lint' | 'build' | 'execute')` like `project.saveBaseline`; after Lint/Build the form reloads the record so `build_output`/status refresh. Add every new string to the cron module's `.pot`/`fr.po`.
- [ ] **Step 4: Run** `make test-front`. Expected: PASS, coverage ≥ 80 %.
- [ ] **Step 5: Commit** `feat(cron): code editor, build buttons, schedules and limits in the UI`

### Task 9: MCP, docs, ADR, final checks

**Files:**
- Modify: `core/internal/app/mcp_test.go`, `core/orm/server/catalog_test.go`, `core/internal/mcpbridge/server.go` (cron guidance in usage text), `docs/mcp.md`
- Create: `docs/adr/ADR-046-user-cron-code-wasm.md`
- Modify: `docs/adr/ADR-016-cron-scheduler.md` (superseded-in-part note), `CLAUDE.md` (`internal/cron` paragraph, config keys, deployment topology diagram with `cron-builder`), the wiki developer guide page for writing a code cron, `tools/eerp-upgrade/README.md` only if `make test-upgrade` shows a needed step

- [ ] **Step 1: Write failing tests:** the MCP catalog lists `POST /api/v1/cron/{id}/lint`, `/build`, `/execute` and `GET|PUT /api/v1/settings/cron`; `cron_build` is absent from the model list; `cron.build_status` is read-only in the cron model schema; an MCP caller without `cron:code:write` gets 403 on build.
- [ ] **Step 2: Run** `go test -race ./internal/mcpbridge ./orm/server && go test ./internal/types ./internal/app` from `core/`. Expected: FAIL, then implement admission/docs until PASS.
- [ ] **Step 3: Write the docs.** ADR-046: context, the three approaches and why Go → WASM, the builder split, sandbox model (WASI without preopens, limits, API-only via MCP catalog), status rules, risks (toolchain size, builder availability). CLAUDE.md: why/how/pitfalls (never run a `stale` build; a new SDK capability must go through the API; the builder is optional and crons stay `stopped` without it).
- [ ] **Step 4: Run** `make test` and `make test-upgrade`. Expected: both PASS with coverage ≥ floors.
- [ ] **Step 5: Run** `graphify update .`
- [ ] **Step 6: Commit** `docs(cron): ADR-046, MCP and developer docs for code crons`
