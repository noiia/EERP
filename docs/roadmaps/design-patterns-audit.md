# Design patterns audit

Audit of the backend (`core/`), frontend (`core-front/`) and tools, looking for recurring
problems that a known pattern would remove. A pattern is only proposed where it deletes
duplication or closes a class of bugs: none is proposed for its own sake. Tracked by
[#110](https://github.com/noiia/EERP/issues/110). Figures are from `dev` on 2026-12-11.

## Summary

| # | Candidate | Where | Recommendation |
|---|---|---|---|
| 1 | One shared HTTP error envelope | 21 copies of `errorJSON` | **Adopt** (small) |
| 2 | Typed setting definitions + one generic handler | 33 settings GET/PUT handlers | **Adopt** (medium) |
| 3 | A background job runner | ~12 hand-rolled loops in `App.Run` and services | **Adopt** (medium) |
| 4 | Advisory lock key registry | lock keys spread over 4 packages | **Adopt** within #3 |
| 5 | Table-driven state machines | sale, event bookings, cron, POS | **Defer** |
| 6 | Shared server-action result helper (frontend) | 10 copies of `failure()`, 18 of `SaveResult` | **Adopt** (small) |
| 7 | Plugin registries (`Register*` at `init()`) | payment, terminal, mail, notify, cron, form targets, graph presets, Go modules | **Keep** (document) |
| 8 | Generic single-column setters | ~30 `UpdateQuery().Set(...)` methods | **Reject** |

```mermaid
flowchart LR
    subgraph Today
      H1[handler A] --> E1[errorJSON copy]
      H2[handler B] --> E2[errorJSON copy]
      S1[GET/PUT settings X] --> ST[(app_settings)]
      S2[GET/PUT settings Y] --> ST
      L1[ticker loop 1]
      L2[ticker loop 2]
    end
    subgraph Proposed
      HA[handlers] --> HE[httperr.Write]
      SD["settings.Def[T]"] --> SH[generic handler] --> ST2[(app_settings)]
      J["jobs.Job{Name, Every, Lock}"] --> R[jobs.Runner]
    end
```

## 1. One shared HTTP error envelope — adopt

**Problem.** 21 packages define their own `errorJSON(c, status, code, msg)`. 18 of them are
byte-identical; the other three differ slightly. Every
change to the envelope (`request_id`, a new field the frontend reads) has to be made 21
times, and the three variants already drift.

**Pattern.** A single helper package (e.g. `core/internal/httperr`) with
`Write(c, status, code, msg)` and `WriteFields(c, status, code, msg, fields)`. Packages
delete their copy and import it. The envelope's shape stays exactly the same.

**Cost.** Mechanical, behavior-neutral; tests that assert on the body keep passing.

**Status: done** (#119). `core/internal/httperr` holds `Write` and `WriteFields`; no package
keeps a copy. The three variants were reconciled: `devseed` and `backup` now carry
`request_id` like everyone else (an added key), and `graphfield` answers the shared codes
(`VALIDATION_ERROR`, `NOT_FOUND`, `CONFLICT`) instead of HTTP status texts (`"Bad Request"`…),
which no client read. `mcpoauth`'s `authErrorJSON` stays: it answers the consent page a 200
with `{ok: false, error, error_description}` on purpose (its doc comment says why), so it is not
this envelope. Inline envelopes in the JWT/permission middlewares and the ORM's generic handler
are left as they are: `core/orm` must not import `core/internal`, and the middlewares answer
before a handler runs.

## 2. Typed setting definitions + one generic handler — adopt

**Problem.** 33 hand-written `Get…Settings`/`Put…Settings` handlers each decode JSON,
validate, read or write one `app_settings` key and answer. They disagree on things a
caller can see:

- **Scope**: some keys are tenant-wide (`uuid.Nil`, e.g. `warehouse.settings`), others
  per active company (e.g. `tax.price_mode`): decided ad hoc in each handler.
- **Answer**: some PUTs answer `204`, others `200` with the stored value.
- **Defaults and corrupt values**: each handler re-implements "absent reads as default"
  and "unparsable degrades to default".

**Pattern.** A declarative definition per setting, served by one generic handler:

```go
var Warehouse = settings.Def[WarehouseSettings]{
    Key:      "warehouse.settings",
    Scope:    settings.Tenant,           // or settings.ActiveCompany
    Default:  WarehouseSettings{AutoReference: true},
    Validate: func(s WarehouseSettings) error { ... },
}
settings.Mount(g, "/settings/warehouse", Warehouse) // GET + PUT, permissions from the route
```

`Def[T].Load(ctx, …)` replaces the `Resolve…`/`Load…` helpers other modules call
(`ResolveTaxIncluded`, `LoadSettings`). Settings with real side effects (auth providers'
secret encryption, website routing's host check) keep a hand-written handler around the same
`Def`.

**Cost.** Medium. Migrate one module at a time; the wire format of each route is kept, so
the frontend doesn't change. Settle once whether PUT answers `204` or the stored value
(recommended: the stored value, which lets the UI drop a re-read).

**Status: started** (#120). `internal/settings/def.go`: `Def[T]{Key, Scope, Default, Validate}`,
`Def.Load`, `Def.Get`/`Put`, `settings.Mount`. Decisions, taken once: a PUT answers **200 with
the stored value**; a body is decoded onto `Default()`, so an omitted key keeps its default;
a malformed body or a `Validate` error is a 400 `VALIDATION_ERROR` in the shared envelope; a
corrupt or invalid stored value reads as the default. A setting stored as a bare string
before `Def` existed sets `Encode`/`Decode`, so its rows keep their format and need no
eerp-upgrade step. Migrated: warehouse, property management, events, cron limits
(tenant-wide), and per active company the OSM connector, the reports letterhead, the
username format (`accounts`), tax pricing and units (each PUT went from 204 to 200). Left:
i18n, number/date format and picture size (their stored value or route shape differs from
their body), the per-entity view settings (a key built from a path
parameter), and those with side effects (auth methods, website routing, payment keys).

## 3. A background job runner — adopt

**Problem.** About 12 periodic loops are each built by hand: quote expiry, presence sweep,
event reminders, POS closures, search index, live rates, notify retention, module purges,
backups, mail sender, cron scheduler. Each one picks its own ticker, its own logging, and
whether it runs at start. Each also decides whether it recovers from a panic and whether it
takes a lock. Nothing lists them, and one panicking loop can take the process down.

**Pattern.** A small runner:

```go
jobs.Register(jobs.Job{
    Name:     "sale.quote_expiry",
    Every:    time.Hour,
    RunAtStart: true,
    Lock:     jobs.LockQuoteExpiry, // optional: one replica at a time
    Run:      sale.ExpireOverdueQuotes,
})
```

The runner adds panic recovery, the same log fields, an optional session advisory lock
(so a job runs once across `core-back` replicas), and one place to list jobs (a future
Settings → Developer view). The cron scheduler and the mail sender keep their own inner
logic and are simply registered.

**Cost.** Medium. Keep each job's timing; move loops one at a time.

**Status: done** (#121). `internal/jobs` (`Job{Name, Every, RunAtStart, Run}`, `Start`) and
the list in `internal/app/jobs.go`: quote expiry, module purges, notification retention,
presence, search index, POS closures, event sweep, mail sender — each with its former timing.
Departures from the sketch: no `Lock` field — every job that needs one-replica-at-a-time
already takes its lock inside its pass (`RunDue`, `Ensure`, `SKIP LOCKED` claims), and those
passes are also called outside the runner (dev seeding calls `Ensure`), so the lock must stay
there; and the cron scheduler, automated backups and live rates keep their own loops
(per-cron concurrency, a cancel-and-await on shutdown, a retry interval set by the last result).

## 4. Advisory lock key registry — adopt within #3

**Problem.** Lock keys are numeric literals spread over `internal/module`, `internal/backup`,
`internal/searchindex` and the purge runner (`7311990001`…`7311990004`, plus
`hashtext(...)` keys). A new lock picks its number by reading the others' comments, so a
collision is a silent bug.

**Pattern.** One file of named constants (`core/internal/locks`) with a test that fails on a
duplicate value. The job runner (#3) takes these constants.

**Status: done** (#121): `internal/locks` (`Schema`, `SearchIndex`, `Backup`, `ModulePurge`);
the test parses the file, so a new constant can't be missed.

## 5. Table-driven state machines — defer

Sale documents already use a compact, safe pattern: `move(from, to)`, a conditional
`UPDATE … WHERE status = $from`, inside the workflow transaction (`modules/sale/workflow.go`).
Event bookings, cron and POS sessions each have a few transitions, guarded where they
happen. A generic state-machine library would add an abstraction without removing much code.
**Revisit** when a document gets a user-configurable workflow. Meanwhile, new documents should
copy sale's `move` pattern.

## 6. Shared server-action result helper — adopt

**Problem.** 10 shell `src/lib/*.ts` server-action files define the same
`failure(e, fallback)` helper and 18 declare their own `SaveResult` type (needed because Next masks errors thrown in
server actions).

**Pattern.** One `src/lib/save-result.ts` exporting `SaveResult` and
`toFailure(e, fallback)`, plus `attempt(fn, fallback)` that wraps the `try/catch`.

**Status: done** (#122). `apps/shell/src/lib/save-result.ts`; the 18 action files import it,
and their inline `{ok: false, message: e instanceof ApiError ? …}` answers became `toFailure`.
`toFailure` returns only the failure half (`SaveFailure`), so actions whose success carries data
(`{ok: true, path}`, `{ok: true, policy}`) use it too.

## 7. Plugin registries — keep

Payment providers, terminals, mail templates, notify categories, cron actions, website form
targets, graph presets and Go modules all use the same shape: a package-level registry filled
by `Register…` from `init()` or `Register()`, read at request time and gated by module
activation. It works and is consistent; it should be named in the architecture docs as **the**
extension point, so new features copy it rather than invent one.

## 8. Generic single-column setters — reject

`UserRepository.SetPreferredLocale`, `SetActiveCompany`, `SetMenuOrder` and ~30 similar
methods look repetitive, but each is a 10-line `UpdateQuery` with its own error message and
column, and the ORM's `UpdateQuery` already is the abstraction. A generic
`SetColumn(name, value)` would move the column name to a string at the call site and lose the
compile-time method list.

## Follow-up

One issue per adopted item (1, 2, 3 with 4, 6); each lands as its own behavior-neutral PR.
