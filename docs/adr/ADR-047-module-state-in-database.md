# ADR-047: Module state in the database and deferred module data purge

Status: Accepted · 2026-12-06 · supersedes part of [ADR-009](ADR-009-live-module-lifecycle.md)
("`module.json` is the persisted state") · design:
[2026-12-06 module state in the database](../superpowers/specs/2026-12-06-module-state-in-database-design.md)

## Context

[ADR-008](ADR-008-module-lifecycle-via-api.md) and ADR-009 persist a module's `active` flag by
rewriting its `module.json`. That file is shared by **every database one server serves**
([ADR-021](ADR-021-database-management.md) switches databases live, and backups cover several):
activating Sales in database A silently activated it in database B, a release replacing the file
reset every choice, and a read-only image could not store the choice at all.

Deactivating a module also never freed anything: its tables and files stay forever. Deleting them
at once is irreversible, so removal needs a delay and a way back.

## Decision

**The database owns a module's state; `module.json` is only the default for a database that has
no state yet.**

- One `module_state` row per module and database: `active`, the last human/release-authored
  manifest and its hash, and `data_purged_at`. It is created at boot, outside the generic CRUD
  surface.
- A **deferred purge** (`module_purge`) deletes a deactivated app's data after a delay, with a
  rollback until then.

### Boot reconcile

```mermaid
flowchart TD
    A[module.json read] --> B{row in module_state?}
    B -- no --> C[seed row from the file]
    B -- yes --> D{file hash = stored hash?}
    D -- yes --> E[nothing to do]
    D -- no --> F{file hash = sidecar module.json.eerp?}
    F -- yes: EERP wrote it --> G[database wins, file is ignored]
    F -- no: a human or a release --> H[field by field vs stored manifest]
    H --> I[changed fields apply, untouched ones keep the database value]
    I --> J[store new manifest and hash]
```

The sidecar `module.json.eerp` (gitignored) holds the hash of the bytes EERP last wrote.
Why it exists: the file is shared, so without it database A's write looks like a release edit
when database B boots. A file matching the sidecar is EERP-written and never overrides a
database; anything else is compared field by field against the stored manifest, so a release that
bumps `version` keeps a deactivated module deactivated.

### Lifecycle rules

- `SetActive` writes the database first, then the file; a read-only file only logs a warning.
- Activation is refused while a purge is pending (409 `PURGE_PENDING`), for the module itself or
  for any module it depends on, directly or not (same code), checked for all of them before
  anything changes. Activating a purged module recreates its tables, empty, first. Activation holds
  the module locks of the module and its whole dependency closure, taken in name order.
- **Activation cascades**: activating a module first activates every inactive module it depends
  on, directly or not, each before the modules depending on it (a purged dependency gets its
  tables back, empty), since a module running over an inactive dependency fails on its gated
  routes. The `PUT` answer lists them in `activated`, and `GET /api/v1/modules[/:id]` reports
  `inactive_dependencies`, which the App Store shows in a confirm dialog before activating.
- **Deactivation cascades**: deactivating a module also deactivates every active module depending
  on it, directly or not (event → sale → warehouse: deactivating warehouse turns sale and event
  off), since a dependent left running fails on its parent's gated routes. Dependents go first,
  leaves before what they depend on, so a failure part way never leaves a module active over an
  inactive parent; the locks of the module and of all its dependents are held throughout. The
  `PUT` answer lists them in `deactivated`, and `GET /api/v1/modules[/:id]` reports each module's
  `active_dependents` (`[{name, display_name}]`), which the App Store shows in a confirm dialog
  before deactivating. Refused (400) when the appstore module would be among them. Deactivating
  drops a WASM module's store, and the module background loops (sale, event, POS closures) pause while
  their module is inactive.
- **Purgeable** = `app_mode` and not `contact`, `website`, `appstore` (shared by other apps).
  Scheduling checks, in order: 404 unknown, 422 `NOT_PURGEABLE`, 409 `MODULE_ACTIVE`,
  409 `DEPENDENT_ACTIVE` (any active module depending on it, directly or through others: with
  event → sale → warehouse, an active event keeps warehouse unpurgeable while sale is inactive),
  409 `PURGE_PENDING`.
- The delay is workspace-wide, 1..365 days, default 30. Routes: `GET|POST /api/v1/module_purges`,
  `DELETE /api/v1/module_purges/:id` (rollback), `GET|PUT /api/v1/module_purges/settings`.
  Permissions `module_purges:module_purges:*` and `module_purges:settings:*` are held by `*:*:*`
  only. Admitted to MCP like backups ([mcp.md](../mcp.md)).

### Sweeper

An hourly sweeper, under the session advisory lock `7311990004`, runs each due purge under the
per-module transaction lock `hashtext('eerp.module:'||name)` (also taken by scheduling and by
`SetActive(true)`), then the schema lock; the order is always module(s), then schema, and never a
module lock while holding the schema lock. It re-checks that the module is inactive with no active
dependent (transitively), then in **one transaction** drops the tables captured at scheduling that
the module still owns (others are kept and logged; no `CASCADE`), its `picture`/`attachment` rows,
its `module_migrations` records (so a WASM module's migrations run again on reactivation), and its
`app_settings` keys `<module>.*` and `views.<table>.*`. S3 objects (including Teams `chat_attachment` and
`team_file`) are deleted after COMMIT, never the shared sample keys. A failure rolls back, marks
the purge `failed` and notifies (category `modules`). Table ownership is kept, so a purged
module's routes stay 403 rather than 500.

### Restoring a backup

A database restored from an extract or backup zip (`/database/management`, [ADR-021](ADR-021-database-management.md))
may carry a purge that was pending when it was saved and whose date has passed since. Right after
`pg_restore`, every `module_purge` row still `pending` with `purge_at <= now()` is marked
`rolled_back`, so the sweeper never deletes, on its first pass, the data the restore just brought
back; a purge still in the future stays pending. A database from before this feature has no
`module_purge` table and is left as is. The zip format is unchanged.

## Alternatives rejected

- **Move tables aside** (rename into a graveyard schema): keeps foreign keys and indexes alive,
  doubles the schema to migrate and still needs a second delete step.
- **Soft-delete rows, vacuum later**: tables have no common soft-delete, and the data would still
  be reachable through any query that forgets the filter.
- Chosen: state in a table plus a delayed hard delete; the delay is the safety net, and a plain
  reactivation recreates what the module needs.

## Pitfalls

- Re-editing `active` in a file EERP rewrote, back to the image's value, is indistinguishable from
  an image reset and is ignored: reactivate from the App Store.
- A purge spans **every tenant** of the database.
- The next restart recreates a purged module's tables, empty.
- `events.settings` (event) is not removed.
- POS tables hold French fiscal records (NF525): purging `pos` destroys them.
- With several `core-back` replicas, the others learn the state at their next boot.
- Never write `module_state` by hand; use the App Store or the API.
- A database created from `/database/management` seeds its `module_state` from the shared
  `module.json`, which may carry another database's EERP-written `active: false`: check the new
  database's App Store.
- Upgrade note: the first boot on this version after a container recreation seeds `module_state`
  from the image's `module.json`, already reset, so modules deactivated before the upgrade come
  back active once. Deactivate them again after upgrading.
- Activation and deactivation take several pooled connections at once (the lock transaction,
  then the reload and state writes): a pool of a single connection would deadlock.
- Reactivating a parent does not bring back the dependents deactivated with it: reactivate them
  one by one (activating the deepest one brings its whole chain back).
- A boot from `module.json` files can still leave a module active over an inactive dependency
  (files edited by hand): the cascades apply only to changes made through the App Store or the
  API. Purges re-check active dependents for that reason. The boot's dependency check only
  requires each dependency's module to exist, never to be active: an EERP-written
  `active: false` (shared by every database dbmanage serves) must not stop a restore, create
  or switch from provisioning.
