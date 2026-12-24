# Module state in the database, deferred module data purge — design

Date: 2026-12-06. Status: approach A (mark only), reviewed by a builder check, pending approval.

## Intent

A module's state (active or not, plus its `module.json` content) lives only in
`module.json` today (`internal/module/manager.go`, ADR-008/ADR-009). The Docker
image copies `core/modules/` (`core/Dockerfile`), so recreating the backend
container brings back the image's original files: every module deactivated from
the App Store comes back active. The database outlives containers, so it becomes
the place that remembers the state.

Second, an administrator who removes a module wants to get rid of its data too —
but safely: the data is scheduled for destruction after a delay and can be rolled
back until then.

## Goals

1. `module_state` in Postgres holds each module's state; it survives container
   recreation, image upgrades and backend restarts.
2. At boot, discovery reconciles `module.json` and the database: **the file wins
   only for the fields that changed** since the database last saw it (a release
   bumping `version` leaves `active` alone).
3. Activating/deactivating from the App Store writes the database, then
   `module.json`. Deactivation stops the module's own background work and frees
   its WASM store where it has one.
4. A **Delete data** button on `/appstore/:id` schedules the module's data for
   destruction after a delay (default 30 days).
5. A **Data deletion** screen in Settings → Developer lists scheduled purges with
   a live countdown, allows rollback, and sets the delay.

## Non-goals

- Unloading a Go module's code or memory: Go modules are compiled into the binary
  (every shipped module is `type: go`). Only WASM stores can be freed.
- Uninstalling a module (removing its files). The module stays installed; only
  its data goes.
- Dropping columns a module added to another module's table (`ExtendSchema`,
  e.g. crminheritdemo → crm): dropping them could break the owner.
- Per-tenant module activation or per-tenant purge. Activation is workspace-wide
  today and stays so; a purge removes the data of **every** tenant.
- An "purge now" shortcut. Rollback-ability is the point.

## Anti-goals (failure even if it "works")

- A plain container restart re-activating modules the admin deactivated.
- Data destroyed before its countdown says so, or a rollback that loses rows.
- A failed purge that leaves half the tables dropped with no record of it.
- Purging data an active module still reads (a dependency).

## Constraints

- All schema DDL runs under the boot schema lock (`withSchemaLock`).
- `module.json` may be read-only (container image). A failed file write must not
  undo a state change: the database is the source of truth.
- The tool `tools/eerp-upgrade` must keep upgrading old extracts (CLAUDE.md). The
  new tables are additive and created by boot, so no upgrade step is expected —
  confirm with `make test-upgrade`.
- `dbmanage` switches databases in-process and re-runs `Registry.Boot`: each
  database has its own `module_state`, so the reconciliation simply runs again
  against the new database.
- MCP alignment (CLAUDE.md "Keep MCP aligned with EERP").

## Approaches considered

- **A. Mark only — chosen.** Tables stay in place; a `module_purge` row records
  the schedule. The module is inactive during the wait, so `ActiveGateMiddleware`
  already 403s its routes; activation is refused while a purge is pending. At the
  deadline a sweeper drops the tables and deletes their S3 objects. Rollback
  deletes the mark. Trade-off: code bypassing the gate (raw SQL, another module's
  job, the dev seed) could still write there during the wait; those rows are
  purged too. Chosen because it reuses the existing gate, keeps the fragile boot
  path untouched beyond the reconciliation, and rollback can't fail.
- **B. Move tables to a `pending_purge` schema.** Isolates the data completely,
  but boot would recreate empty tables next to the moved ones and rollback would
  collide; boot, migrations and the search-index maintainer would all have to
  skip pending modules. Rejected: too many moving parts in the boot path.
- **C. Soft-delete rows, real DELETE + autovacuum at the deadline.** Slow on the
  100 000-row demo tables, space comes back whenever autovacuum decides (the
  countdown would lie), empty tables remain. Rejected.

## Design

### Data model (core, off the generic CRUD surface, workspace-wide — no tenant_id)

Created by `Registry.Boot` beside `module_migrations` / `module_operation_log`
(same `ensureTable`/`ensureColumns` pattern).

`module_state` — one row per discovered module:

| column | meaning |
|---|---|
| `name` (unique) | module name |
| `active` | the authoritative active flag |
| `manifest` | the `module.json` content as last reconciled (JSONB) |
| `manifest_hash` | sha256 of the file bytes last seen/written (fast path: equal hash = nothing to compare) |
| `data_purged_at` | set when a purge dropped the module's data, cleared on the next activation |

`module_purge` — one row per scheduled purge:

| column | meaning |
|---|---|
| `module_name` | the module |
| `tables` | owned tables captured at scheduling time |
| `purge_at` | `requested_at + delay` |
| `requested_by` / `requested_at` | who and when |
| `status` | `pending` → `done` \| `failed` \| `rolled_back` |
| `error` | the failure message, when failed |

At most one `pending` row per module (hand-written partial unique index).

### Boot reconciliation (`internal/module`, inside the schema lock)

For each module `detector` finds, hash its `module.json` bytes:

```mermaid
flowchart TD
    F[module.json found] --> R{row in module_state?}
    R -- no --> S[insert row from file]
    R -- yes --> H{file hash = stored hash?}
    H -- no: file edited / new release --> W[field by field vs stored manifest:\nonly fields whose file value changed update the row]
    H -- yes: unchanged --> D[database wins: rewrite file's active from row,\nbest effort; refresh stored hash]
```

Field by field: a key whose value in the file differs from the same key in the
stored `manifest` overrides the row (for `active`, that is a deliberate edit of
the flag); keys equal to the stored manifest keep the row's value. Example: the
admin deactivated `crm` (row `active=false`, stored manifest `active: true`); a
release changes only `version` in crm's `module.json` → `version` updates,
`active` stays false. Then `manifest` and `manifest_hash` are refreshed from the
file, and the file's `active` is rewritten from the row (best effort).

The in-memory gate (`r.active`) is then filled from `module_state`, not from the
file. A row whose `module.json` vanished is kept untouched (the module may come
back). A pending purge forces the in-memory state to inactive whatever the file
says (a file edit setting `active: true` during a pending purge is refused with a
warning log, the row stays inactive).

### Activate / deactivate (`Registry.SetActive`)

Order becomes: refuse if activating with a pending purge (409 `PURGE_PENDING`) →
flip the in-memory gate → update `module_state` (rollback of the gate if this
fails) → write `module.json` atomically and store its new hash. A failed file
write is logged in the operation log as a warning, not rolled back. Activation of
a module whose `data_purged_at` is set re-runs its schema creation (the existing
`Reload` path) so its tables exist again empty, then clears `data_purged_at`.

Deactivation additionally:
- drops the WASM `Store` of a WASM module (as `Reload` already does);
- module-owned background loops in `App.Run` (sale quote expiry, event sweep —
  POS already does it) skip their work while `IsActive(<module>) == false`.

### Which modules can be purged

Only app modules (`app_mode: true`), except `contact`, `website` and
`appstore` — core code reads `contact`/`website` tables without a `depends`
link, and `auth`/`company`/`notify`/`settings` own core tables (`users`,
`roles`…). Today that leaves crm, sale, warehouse, event, project, pos, teams,
propertymanagement. One code-side rule (an exclusion list in `internal/module`),
no new `module.json` flag. Others get 422 `NOT_PURGEABLE` and no button.

### Scheduling a purge

`POST /api/v1/module_purges {module}` — refused (409) unless the module is inactive,
no **active** module lists it in `depends`, and no purge is pending. Captures the
owned tables from `tableOwner`, inserts the `module_purge` row with
`purge_at = now + delay`, logs it in the module's operation log.

### What a purge destroys

- the tables the module owns (`tableOwner`), `DROP TABLE` (no CASCADE);
- `picture` / `attachment` rows whose `table_name` is one of them, and their S3
  objects — except shared sample keys (`pictures.IsSampleKey`), whose objects are
  kept;
- S3 objects referenced by the module's own tables, using dbmanage's
  `manifestSources` (Teams' `chat_attachment` / `team_file`) — read before the
  drop, deleted after COMMIT;
- `app_settings` keys `<module>.*` and `views.<table>.*` for its tables.

Left alone: `ExtendSchema` columns on other modules' tables, chatter / notebook /
saved filter / graph field rows anchored on its records (they become orphans).

### Purge sweeper

An hourly ticker in `App.Run` (same shape as the others) picks pending rows with
`purge_at <= now()`, under an advisory lock so several `core-back` processes
don't race. Per purge, one transaction: drop tables, delete picture/attachment/
settings rows, mark `done`, set `module_state.data_purged_at`. S3 objects are
deleted after COMMIT (an object orphaned by a crash there is acceptable; a row
pointing at a deleted object is not). A failure (e.g. a dependent object blocks
`DROP TABLE`) rolls the transaction back, marks the row `failed` with the error,
and notifies the requester. A failed purge can be rolled back or retried
(retry = reschedule from the screen).

### After a purge (builder's call, accepted)

Boot loads every Go module, active or not, and `loadGoModule` runs
`ensureTable` + `Migrate()` unconditionally, so the next restart recreates the
module's tables **empty** (with whatever `Migrate` seeds). "Data deleted" means
emptied. The boot path is left alone for that.

### Rollback

`DELETE /api/v1/module_purges/:id` on a `pending` (or `failed`) row → status
`rolled_back`. Data untouched; the module can be activated again.

### Delay setting

`GET|PUT /api/v1/module_purges/settings` → `{delay_days}` (1..365, default 30),
workspace-wide (purges span every tenant), stored next to the purge rows rather
than in tenant-scoped `app_settings`.

### App Store API reads the database

`GET /api/v1/modules[/:id]` keeps its raw `module.json` shape but takes `active`
(and `data_purged_at`, plus the pending purge if any) from `module_state`, so it
never disagrees with the gate when the file is read-only (builder's call).

### Several backend processes (known limit, builder's call)

The gate stays in memory per process; another `core-back` replica learns a state
change at its next boot. Production runs one replica (same limit as the presence
hub, ADR-019). The purge sweeper is safe across processes (advisory lock).

### Routes and permissions

| route | permission |
|---|---|
| `POST /api/v1/module_purges` `{module}` | `module_purges:module_purges:write` |
| `GET /api/v1/module_purges` (pending + recent history, with live row counts / table sizes) | `module_purges:module_purges:read` |
| `DELETE /api/v1/module_purges/:id` | `module_purges:module_purges:delete` |
| `GET|PUT /api/v1/module_purges/settings` | `module_purges:module_purges:read`/`write` |

Like `backups:backups:*`, these are held by `*:*:*` only by default: a purge
spans every tenant.

### Frontend

- `/appstore/:id`: a **Delete data** header action, visible while the module is
  inactive with no pending purge and data not yet purged; a confirmation dialog
  lists tables and the purge date. A badge shows "Data deletion scheduled
  <date>" or "Data deleted". Activate is disabled while a purge is pending.
- Settings → Developer: a **Data deletion** section — table (module, tables,
  rows, size, requested by, requested at, status, live countdown to `purge_at`),
  a **Roll back** button per pending/failed row, the delay field.

### MCP

`modules` and a new `module_purges` root are admitted in `mcpbridge.New`, like
`backups`. Router permissions stay the boundary. Update `docs/mcp.md` and
`server_test.go` (access denial for a non-super-admin).

### Docs

New ADR (supersedes ADR-009's "module.json is the persisted state"), CLAUDE.md's
`internal/module/` paragraph, the App Store roadmap.

## Left to the builder

- Exact file split inside `internal/module`, handler names, the sweeper's
  advisory-lock key (pick the next free one).
- Whether the countdown also shows on the App Store badge.
- Test layout (table-driven, `testdb`), within the coverage floors.
