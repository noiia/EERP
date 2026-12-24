# User-written cron code, compiled to WASM

## Intent and why

Today a cron (`core/internal/cron`, [ADR-016](../../adr/ADR-016-cron-scheduler.md)) can
only run a Go `Action` compiled into the core binary by a module's `cron.go`; a user picks
one by `action_id`. Users who are not core developers cannot automate anything the
modules didn't anticipate, and shipping a new action means a release.

The goal is to let a user **write and release their own crons** from the Developer
section: Go code typed in the cron form, compiled into an **independent WASM executable
per cron**, run by the core in a **sandbox** (no access to the host, the database or the
network) and able to act on EERP **only through its API, with the rights of the cron's
run-as user**.

## Goals

- Two kinds of cron in the same table: `action` (the existing compiled-in Go actions,
  unchanged) and `code` (user Go source → one `.wasm` per cron).
- In the cron form, for code crons: a code editor and the buttons **Lint**, **Build**,
  **Execute now** and **Delete**, with the reason the code doesn't work shown under the
  editor (compiler/vet/lint errors with line numbers, or the run's error).
- A cron whose code is missing, malformed or not built is **`stopped`**; only a passing
  build lets it be `active`.
- **Recurring schedules** for every cron (both kinds), in addition to today's one-shot date.
- Writing cron code requires a **new role**.
- Sandbox limits (time, memory, API calls per run) editable in Settings; API access
  limited to what MCP exposes.

## Non-goals

- Other languages (TypeScript, …), third-party Go modules, npm-style dependencies.
- Network, filesystem or database access from user code other than the EERP API.
- A debugger or step-by-step execution.
- Changing how existing `action` crons run.

## Anti-goals (failure even if it "works")

- User code reaching data its run-as user can't reach through the API (another tenant,
  a gated field, a row outside its row scope, a deactivated module).
- A cron able to freeze or exhaust the core (infinite loop, memory blow-up, flood of calls).
- The Go toolchain shipped inside the core image.

## Constraints

- Core already embeds Wasmtime (`internal/module`), WASI preview 1, Go `GOOS=wasip1`.
- Every schema change must keep `tools/eerp-upgrade` working (`make test-upgrade`).
- MCP must stay aligned (CLAUDE.md "Keep MCP aligned with EERP").
- Coverage floors (core 85 %, frontend 80 %) hold.
- Several `core-back` replicas must not double-run a cron.

## Approaches considered

| | Go → WASM + built-in Go actions (**picked**) | TypeScript → WASM (Javy) | TypeScript + own `node_modules` |
|---|---|---|---|
| Language | Go, same as the core | TS | TS + npm |
| Build | Go toolchain in a builder service, 1–5 s | esbuild in core + Javy, < 1 s | npm install + bundle, 5–60 s, network |
| Artifact | 2–10 MB per cron | 1–20 KB per cron | grows with deps |
| Isolation | Wasmtime, strong | Wasmtime, strong | Wasmtime if bundled, weak if real Node |

Picked by the user: **keep the compiled-in Go actions and add Go → WASM user crons** —
one language across the platform, compiled speed, real sandbox. The TS options were
lighter in resources but would add a second language and a JS engine to maintain.

## Design

### Data model (`core/internal/cron`, `core/modules/cron`)

`cron` gains:

| Column | Type | Notes |
|---|---|---|
| `kind` | text | `action` (default, existing rows) or `code` |
| `code` | text | Go source of a code cron |
| `schedule` | text, nullable | 5-field cron expression (`0 6 * * 1-5`); empty = one-shot |
| `timezone` | text, nullable | IANA name the schedule is read in; empty = UTC |
| `build_status` | text, read-only | `none` / `ok` / `failed` / `stale` |
| `build_output` | text, read-only | last lint/build output (errors with `line:col`) |
| `built_at` | timestamptz, read-only | |

`status` gains the value **`stopped`** (selection order: deactivated, active, stopped, archived).

New table `cron_build` (`orm.WithExcluded()` — never on the generic surface, so lists
don't carry megabytes): `tenant_id`, `cron_id` (unique live), `source_hash` (sha256 of
the source it was built from), `wasm` (bytea), `size`. Stored in the database so
extracts/backups carry it and every replica reads the same artifact.

Schema change is additive (new columns/table, a new selection value): no
`eerp-upgrade` step needed, but `make test-upgrade` must pass.

### Status rules (the "stopped" behavior)

- A **code** cron with an empty source, a failed lint/build, or source changed since its
  last good build (`build_status` ≠ `ok`) is forced to `stopped` on every write — a write
  asking for `active` is saved as `stopped`, not refused, so the form still saves.
- Saving changed `code` sets `build_status = stale` → `stopped`.
- A successful **Build** moves a `stopped` cron to `active`; a `deactivated` or
  `archived` cron keeps its status (the user deliberately turned it off).
- An **action** cron whose `action_id` names no registered action is also forced to
  `stopped` (on write and when the scheduler meets it); fixing the action id lets it be
  `active` again.
- The scheduler only runs `active` crons, as today.

### Recurrence (both kinds)

- `schedule` empty → today's one-shot behavior, unchanged.
- `schedule` set → on save, `execution_date` is set to the next occurrence (in
  `timezone`) when empty; after each run (success or failure) it is set to the next
  occurrence instead of cleared. Missed occurrences while the server was down collapse
  into one run.
- Expression parsed with `github.com/robfig/cron/v3`'s standard parser (5 fields + the
  `@daily`-style descriptors); an invalid expression or timezone is a 422 on save.
- **Claiming**: `dueCrons` becomes a `SELECT … FOR UPDATE SKIP LOCKED` in a transaction
  that advances/clears `execution_date` before the run starts, so two replicas never
  run the same occurrence (also fixes the existing one-shot double-run risk).

### Permission and role

- New permission **`cron:code:write`**, required for: writing `code`, setting
  `kind = code`, changing `run_as_user_id` of a code cron, and the Lint/Build routes.
  (Whoever can write code and pick the run-as user can act as that user; hence the
  separate grant.)
- New seeded role per tenant, technical name **`cron_developer`**, holding
  `cron:code:write` plus `cron:cron:read|write`. `*:*:*` admins hold it implicitly.
- Execute now requires `cron:cron:write` (it only does what setting the date to now
  would do); on a code cron it also requires `cron:code:write`.

### Routes (`core/modules/cron/handler.go`)

| Route | Does | Answer |
|---|---|---|
| `POST /api/v1/cron/:id/lint` | gofmt + go vet + import check, no artifact | `{ok, output}`; stores `build_output` |
| `POST /api/v1/cron/:id/build` | lint, then compile; on success store `cron_build` | `{ok, output, record}`; status rules applied |
| `POST /api/v1/cron/:id/execute` | run now (last good build, or the action) | `202 {history_id}`; result in history, chatter and the `cron` notification activity |
| `DELETE /api/v1/cron/:id` | override: soft delete + hard delete of its `cron_build` | generic shape |

Lint/build of a code cron with no builder configured → `503 BUILDER_UNAVAILABLE`, the
cron stays `stopped`. Build is one at a time per cron (`409 BUILD_RUNNING`).
Execute now on a cron already running → `409 RUN_RUNNING`.

### The builder service (`tools/cron-builder/`)

A separate Go service and image, modeled on `tools/pdf-service`:

- Holds a pinned Go toolchain (same major as the core) and the vendored `eerp` SDK
  module; `GOPROXY=off`, `GOFLAGS=-mod=vendor`, no network needed.
- Reached over NATS request-reply (subject `cron.build`, queue group `cron-builders`,
  the default in Docker Compose) or HTTP (`cron_builder_url`) when `nats_url` is unset —
  the same split as `pdf-service` ([ADR-010](../../adr/ADR-010-pdf-report-generation.md)).
- Request `{op: "lint"|"build", source}` → `{ok, output, wasm?}`. Stateless: a fresh temp
  dir per request, an unprivileged user, a 60 s build timeout, a concurrency cap.
- Lint: `gofmt -l`, `go vet`, and an import allowlist (standard library + the SDK;
  `unsafe`, `syscall`, `os/exec`, `net/*`, `plugin` refused with a clear message —
  wasip1 can't use most of them anyway, the message is for the user).
- Build: the user file plus an injected `main.go` calling the user's
  `func Run(ctx *eerp.Context) error` and exiting with its result;
  `GOOS=wasip1 GOARCH=wasm go build`. Output paths are rewritten to `cron.go:line:col`.
- Answers `eerp.version.cron-builder` (Settings service versions) and has an entry in
  `.github/services.json`.

### The SDK (`eerp` Go package, shipped with the builder)

```go
func Run(ctx *eerp.Context) error {
    leads, err := ctx.List("crm", eerp.Query{"filter[stage]": "new", "page_size": "100"})
    if err != nil { return err }
    for _, l := range leads.Data {
        ctx.Log("stale lead %v", l["name"])
        _, err := ctx.Update("crm", l["id"].(string), map[string]any{"priority": 1})
        if err != nil { return err }
    }
    return nil
}
```

`List`, `Get`, `Create`, `Update`, `Delete`, `Call(method, path, query, body)` (any
admitted operation), `Log`. `fmt.Println`/stderr also land in the run log. Under the hood
one `//go:wasmimport eerp call` host function takes a JSON request and a second returns
the JSON response.

### Running a code cron (`core/internal/cron`)

- Load `cron_build.wasm`; compile it with Wasmtime once per `source_hash` and keep the
  compiled module in an in-process LRU (bounded by total size).
- A fresh `Store` per run, its own WASI config: no preopened directories, no env, no
  args, stdout/stderr captured into the run log; memory capped by the store limiter and time
  by epoch interruption, both from the cron settings below — over either, the run is
  stopped and marked failed with the reason.
- The host function executes the call **in-process through the API router**, the same
  path MCP uses (`core/internal/mcpbridge`): a short-lived access token is minted for the
  run-as user (its roles, groups, tenant), so permissions, tenant isolation, field
  gating, row scope, active-module gate and read-only mode all apply. Only the
  operations the MCP catalog admits are reachable (auth, public, webhooks, database
  management, dev seed and MCP itself stay out). Caps per run: the settings' API call
  limit, 4 MiB per response.
- The existing `RequiredPermission` check stays for action crons; a code cron's
  security is the per-call API authorization.
- Up to `cron_max_concurrent` crons run concurrently per process (code and action
  alike), so one slow cron can't delay every other one.

### Limits (Settings)

Per-run limits are a workspace setting, `app_settings` key `cron.limits`, edited at
`GET|PUT /api/v1/settings/cron` (`settings:cron:read|write`) and shown in Settings →
Developer → Crons. Read at the start of each run from the cron's tenant; absent reads
as the defaults.

| Setting | Default | Allowed range |
|---|---|---|
| `memory_mb` | 64 | 16 – 512 |
| `timeout_seconds` | 60 | 5 – 900 |
| `max_api_calls` | 1000 | 1 – 100 000 |

The ranges are hard ceilings in code (out of range → 400): a workspace admin must not be
able to let one cron exhaust a server shared by other tenants. The number of crons run
at once is about the server, not a workspace, so it stays in `eerp-config.json`
(`cron_max_concurrent`, default 4), next to the builder's own build timeout and
concurrency in its service config.
- Each run still writes one `cron_history` row + log file; a failure posts the reason as
  a chatter `log` message on the cron, and the run-as user gets the existing personal
  notification.

### Frontend (`core/modules/cron/views`)

- Form: a `kind` radio (Built-in action / Code). For `action`: the existing action
  field and read-only `action_code`. For `code`: a **code editor** field (new
  `widget: 'code'`, CodeMirror 6 with Go highlighting — lighter than Monaco), and below
  it the read-only `build_output` (monospace, errors clickable to jump to their line),
  plus `build_status` / `built_at`.
- Header buttons (via `runAction`, like project's *Save baseline*): **Lint**, **Build**,
  **Execute now**; **Delete** is the form's existing delete. Lint/Build are visible only
  to `cron:code:write` holders and only on code crons.
- New fields `schedule` (with a human-readable preview "Every weekday at 06:00") and
  `timezone`; `stopped` added to the status selection and the Kanban columns.
- A new code cron starts from a template showing the SDK (the example above).

### MCP

Lint, Build and Execute now are new operations under the already-admitted `cron` root;
the new columns are discovered through the catalog (`build_*` read-only, `code` plain
text). `cron_build` is excluded. `docs/mcp.md` lists the operations. Tests in
`core/internal/app/mcp_test.go`.

### Documentation

New **ADR-046 "User cron code in WASM"** (supersedes ADR-016's "no recurrence" cut),
update `CLAUDE.md`'s `internal/cron` paragraph, the deployment topology diagram (the
builder), `docs/mcp.md`, the wiki's developer guide for writing a code cron.

## Calls made by Claude (check these)

- Builder as a separate NATS/HTTP service, never in the core image.
- WASM stored in the database (`cron_build`), not S3/disk.
- SDK access = the MCP-admitted API surface, called in-process with a minted token.
- Per-run limits in Settings with hard ceilings (512 MB, 15 min, 100 000 calls);
  concurrency in `eerp-config.json`, not Settings, since it is server-wide.
- A write asking `active` without a good build is **saved as `stopped`**, not refused;
  a successful build re-activates only a `stopped` cron.
- Execute now is asynchronous (202), its result comes through history/notification.
- Schedule = standard 5-field cron expression + IANA timezone, empty timezone = UTC.
- CodeMirror 6 for the editor (new frontend dependency).
- Claiming due crons with `FOR UPDATE SKIP LOCKED`.

## Left to the builder

Exact host-function ABI, LRU size, the editor's styling, the schedule preview wording,
how `line:col` mapping is done, test fixtures (a tiny prebuilt `.wasm` so core tests
don't need the toolchain).
