# Raw upserts onto Repository.Upsert Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move every single-row raw `INSERT … ON CONFLICT` on a modelled table onto `Repository.Upsert`/`UpsertPartial`; comment why each remaining one stays raw.

**Architecture:** Pure refactor in callers; no ORM API change. Each conversion keeps the same conflict target, the same SET fragment (or DO NOTHING) and the same columns written.

**Tech Stack:** Go, `core/orm`.

**Spec:** `docs/superpowers/specs/2026-12-11-orm-upsert-refactor-design.md`

## Global Constraints

- No behavior change: same conflict target (partial predicate verbatim in `UpsertPartial`), same SET fragment, same columns.
- `Upsert(…, "")` re-reads the existing row by the conflict columns: only where they identify the row.
- Every remaining raw `ON CONFLICT` statement carries a one-line `// raw upsert: <reason>` comment.
- Commits with `git -c user.name=noiia -c user.email=edwin.lecomte31@gmail.com`, ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- A converted DO NOTHING on an existing row → the caller still gets/ignores the row as before (no new error).
- A converted SET fragment that also bumps `updated_at` / clears `deleted_at` → kept verbatim.
- A model whose struct lacks a column the raw SQL wrote → conversion must not drop it.
- Timestamps the raw SQL set to `NOW()` → DB defaults give the same values.
- Partial-index targets → `UpsertPartial` with the exact index predicate, else 42P10 at runtime.

---

### Task 1: Demo and auth seeds
**Files:** `core/modules/propertymanagement/seed.go`, `core/internal/auth/seed.go`, `core/internal/auth/handler.go` or `core/modules/auth/handler.go` (role_permissions), `core/modules/cron/rules.go` (role VALUES).
- [ ] Run the existing tests of each package first (baseline): `go test ./modules/propertymanagement ./internal/auth ./modules/auth ./modules/cron`.
- [ ] Convert each statement to `orm.MustRepo[T](db).Upsert(ctx, row, conflictCols, set)`; `role_permissions` uses `auth.RolePermissions` with conflict `role_id, permission_id`.
- [ ] If a seed path has no test asserting idempotence, add one: run it twice, assert one row and no error.
- [ ] Re-run the same tests: PASS. Commit `refactor(orm): seeds and role links onto Upsert (#113)`.

### Task 2: POS, mail templates, Teams reactions, purge setting
**Files:** `core/modules/pos/sync.go`, `core/modules/pos/closure.go`, `core/modules/pos/handler.go`, `core/internal/mail/template.go`, `core/internal/teams/repository.go`, `core/internal/module/purge.go`.
- [ ] Baseline: `go test ./modules/pos ./internal/mail ./internal/teams ./internal/module`.
- [ ] Convert (`UpsertPartial` for `mail_template` and `chat_reaction`, predicate `deleted_at IS NULL`); keep transactions (`orm.MustRepo[T](tx)`).
- [ ] Add a twice-run test where a converted path lacks one.
- [ ] Re-run: PASS. Commit `refactor(orm): POS, mail, teams and purge upserts onto Upsert (#113)`.

### Task 3: Comment what stays raw; docs
**Files:** every remaining raw `ON CONFLICT`, `core/internal/company/repository.go` (stale comment), `core/orm/README.md`.
- [ ] One-line `// raw upsert: …` reason on each remaining statement; correct comments claiming a partial target can't use the ORM.
- [ ] README: a "When an upsert stays raw SQL" paragraph (set-based INSERT … SELECT/unnest, counters seeded from another table, trigger SQL, DO NOTHING whose conflict columns don't identify the row).
- [ ] Check: `rg -n 'ON CONFLICT' --glob '*.go' --glob '!*_test.go' core | rg -v core/orm/` — every statement line has a reason within 3 lines above.
- [ ] `make test` green. Commit `docs(orm): when an upsert stays raw (#113)`.
