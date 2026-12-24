# Read cache promotion rules — design (#111)

## Why

The optional Redis read cache (ADR-022) stores every generic CRUD read for a fixed TTL, whether
it is read again or not, and nothing measures what it saves. This is groundwork: the cache
should store what is actually reused or costly, keep hot results longer, and expose numbers
to tune it.

## Goals / non-goals

- Goal: rules decide when a read is stored (promotion) and for how long; per-table counters
  show hits, misses, stores and skips.
- Non-goals: caching typed `Repository[T]` reads or raw SQL (their dependencies on other
  tables are unknown to the generation scheme); a UI to edit rules; any user-visible change.
- Anti-goal: an extra Redis round trip on the read path, or ever serving stale rows written
  through the ORM.

## Approaches

1. **Promote by frequency and cost, per query shape** (picked): count reads of each query
   (sql + args) in a time window; store once a rule holds; hot shapes get a longer TTL.
2. Measure, then pin by hand: predictable but not automatic, which is what was asked.
3. Rules per table: simpler counters, but one hot query promotes the whole table.

## Design

**Config** (`eerp-config*.json`, all optional, defaults shown):

```json
"redis_rules": {
  "window_seconds": 60,
  "min_reads": 2,
  "min_latency_ms": 50,
  "hot_reads": 20,
  "hot_ttl_seconds": 300
}
```

- A read is **stored** when its shape was read `≥ min_reads` times in the current window
  (this read included), or when its Postgres read took `≥ min_latency_ms`.
  `min_reads: 1` keeps today's behavior (store everything).
- A stored read whose shape reached `≥ hot_reads` in the window gets `hot_ttl_seconds`,
  else `redis_ttl_seconds` (unchanged, default 60).
- Invalid values (negative, `hot_reads < min_reads`, hot TTL below the base TTL) fail the
  boot validation with a clear message, like other config errors.

**Counting, no extra round trip.** `Lookup` already pipelines the generation `MGET`; the
same pipeline adds `INCR eerp:<db>:n:<shape hash>` + `EXPIRE … window NX` and
`HINCRBY eerp:<db>:stats:<table> lookups 1`. `Lookup` returns a ticket (entry key, shape
count, time) instead of a bare key; `Store(ticket, v)` measures the Postgres time as the
time since the lookup, applies the rules, and pipelines `SET` (or nothing) with
`HINCRBY … stored|skipped 1`. Hits = lookups − stored − skipped (approximate: a read that
fails between lookup and store counts as a hit).

**Stats endpoint.** `GET /api/v1/cache/stats` (permission `cache:stats:read`, route-derived,
so only `*:*:*` holds it until granted) answers
`{enabled, rules, tables: [{table, lookups, hits, stored, skipped}]}` for the current
database, sorted by lookups; `enabled: false` and no tables when Redis is off. Admitted in
MCP as a read-only operation. Shown read-only under Settings → Developer as a "Read cache"
card (table sorted by lookups).

**Correctness** is unchanged: generation counters still invalidate on every committed ORM
write; the hot TTL only lengthens how long a write made **outside** the ORM (psql) stays
invisible — documented as a pitfall in ADR-022.

## Left to the builder

Exact counter key names; the card's layout; tests per the coverage floors. ADR-022 gets a
"Promotion rules" section; CLAUDE.md's Redis paragraph and `docs/mcp.md` are updated.
