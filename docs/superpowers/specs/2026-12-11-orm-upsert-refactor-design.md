# Raw upserts onto Repository.Upsert — short design (#113)

**Why:** `Repository.Upsert` / `UpsertPartial` exist, but about 40 statements still hand-write
`INSERT … ON CONFLICT`, and some comments wrongly say the ORM can't express a partial-index target.
Hand-written SQL repeats column lists and escapes the ORM's metadata, so schema changes miss them.

**Approaches:** A. convert the single-row statements, comment the set-based ones (**picked by the user**);
B. A + a bulk `UpsertMany` (3 callers today); C. B + a sequence-counter helper (both sequences seed from
another table's MAX, which a generic helper can't express).

**Scope (A):**
- Convert every single-row `INSERT … VALUES … ON CONFLICT` on a table with a Go model to
  `Upsert` (full unique index/PK) or `UpsertPartial` (partial index — predicate verbatim): property
  management demo seed, `role_permissions` links (auth seed/handler), the cron developer role, POS
  session/closure/market secret, mail template override, Teams reaction, module purge setting.
- Every statement that stays raw gets a one-line comment with the reason (set-based `INSERT … SELECT`
  / `unnest`, a counter seeded from another table, SQL inside a trigger, a DO NOTHING whose conflict
  columns don't identify the row to re-read — the default company).
- Fix stale comments claiming a partial-index target can't use the ORM.
- No new ORM API; `core/orm/README.md` gets a short "when to keep raw ON CONFLICT" note.

**Non-goals:** behavior change of any statement; touching DDL in `Migrate()`.

**Pitfall to respect:** `Upsert` with an empty set fragment re-reads the existing row by the conflict
columns (one extra query on conflict) — fine where those columns identify the row, wrong otherwise.

**Proof:** existing tests of each touched path stay green (`make test`), plus a test wherever a converted path has none.

**Left to the builder:** whether a statement whose result is unused keeps `_ =` or checks the row.
