# Read cache promotion rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Redis read cache stores a read only when a promotion rule holds, keeps hot reads longer, and reports per-table counters.

**Architecture:** `qcache` gains `Rules` (config `redis_rules`), counts each query shape in the existing lookup pipeline, decides in `Store` from the shape count and the Postgres time, and keeps per-table counters in one Redis hash per database. A new `GET /api/v1/cache/stats` serves them; Settings → Developer shows them.

**Tech Stack:** Go (go-redis v9, Echo), Next.js + MUI, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-redis-cache-rules-design.md`

## Global Constraints

- Defaults: `window_seconds` 60, `min_reads` 2, `min_latency_ms` 50, `hot_reads` 20, `hot_ttl_seconds` 300; a zero field takes its default.
- Store when shape count `>= min_reads` OR Postgres time `>= min_latency_ms`; TTL = `hot_ttl_seconds` when count `>= hot_reads`, else the base TTL (`redis_ttl_seconds`, default 60).
- Invalid rules (any negative field, `hot_reads < min_reads`, hot TTL below the base TTL) refuse boot with a clear error.
- No extra Redis round trip in `Lookup`; Redis errors still fail open.
- Hits = lookups − stored − skipped.
- Stats route `GET /api/v1/cache/stats`, permission `cache:stats:read` (route-derived), MCP root `cache` admitted.

## Review Focus

- Redis down at request time: `Lookup`/`Store`/`Stats` fail open — reads served from Postgres, stats answers `enabled: true` with an empty table list rather than 500. Test in Task 1 (closed client).
- `redis_rules` absent from the config: behavior = defaults, boot succeeds. Test in Task 2.
- Window boundary: the shape counter expires after `window_seconds`, so a shape read once per window never promotes. Test in Task 1 (`EXPIRE … NX` set once; second INCR doesn't extend it).
- Database switched by dbmanage: stats read the **current** `DB.Name()` per request. Test in Task 2 (handler takes a name func).
- `hot_ttl_seconds` lower than the base TTL: boot refused. Test in Task 1 (`Validate`).

---

### Task 1: qcache rules, tickets and stats

**Files:**
- Modify: `core/orm/qcache/qcache.go` (Lookup/Store signatures, counters)
- Create: `core/orm/qcache/rules.go`
- Modify: `core/orm/internal/crud/repository.go:385-410` (`readCache` interface, `lookup`/`store` pass a ticket), `core/orm/internal/crud/cache_test.go` (spy)
- Modify: `core/orm/orm.go` (export `CacheRules = qcache.Rules`, `CacheTableStats = qcache.TableStats`)
- Test: `core/orm/qcache/rules_test.go`, `core/orm/qcache/qcache_test.go`

**Interfaces:**
- Produces: `type Rules struct{ WindowSeconds, MinReads, MinLatencyMs, HotReads, HotTTLSeconds int }` (json `window_seconds`, `min_reads`, `min_latency_ms`, `hot_reads`, `hot_ttl_seconds`); `func (r Rules) WithDefaults() Rules`; `func (r Rules) Validate(baseTTL time.Duration) error`; `func (r Rules) decide(count int64, elapsed, baseTTL time.Duration) (store bool, ttl time.Duration)`.
- Produces: `func New(ctx, redisURL string, ttl time.Duration, rules Rules) (*Cache, error)`; `type Ticket struct` (unexported fields); `func (c *Cache) Lookup(ctx, database, table, sql string, args []any, dst any) (Ticket, bool)`; `func (c *Cache) Store(ctx, t Ticket, v any)`; `func (c *Cache) Rules() Rules`; `type TableStats struct{ Table string; Lookups, Hits, Stored, Skipped int64 }` (json snake_case); `func (c *Cache) Stats(ctx, database string) ([]TableStats, error)` sorted by Lookups desc.

- [ ] **Step 1: failing tests** — `TestRulesDecide` table: count 1/elapsed 10ms → no store; count 2 → store, 60s; count 1/elapsed 50ms → store, 60s; count 20 → store, 300s; `MinReads:1` count 1 → store. `TestRulesValidate`: defaults ok; `MinReads:-1`, `HotReads:1,MinReads:2`, `HotTTLSeconds:30` with base 60s → error. `TestPromotionAndStats` (Redis, `REDIS_URL`): first Lookup+Store of a shape → not stored (second Lookup misses), second read stores, third hits; `Stats` for the table = lookups 3, stored 1, skipped 1, hits 1. `TestShapeWindowNotExtended`: rules window 1 s, two reads 0.6 s apart then one 0.6 s later → the third counts 1 (expired). `TestClosedRedisFailsOpen`: Close then Lookup → `(Ticket{}, false)`, Store no panic, Stats returns error.
- [ ] **Step 2:** `export PATH=$PATH:/usr/local/go/bin; cd core && REDIS_URL=redis://127.0.0.1:6379/0 go test -timeout 60s ./orm/qcache ./orm/internal/crud` → FAIL (compile).
- [ ] **Step 3: implement** — Lookup pipeline: `MGET` gens, `INCR eerp:<db>:n:<sha>`, `EXPIRE … window NX`, `HINCRBY eerp:<db>:stats <table>:lookups 1`; ticket keeps key, db, table, count, `time.Now()` after the GET. Store: `decide`; pipeline `SET` (if store) + `HINCRBY <table>:stored|skipped`. Stats: `HGETALL eerp:<db>:stats`, fold `<table>:<field>`. Update crud's `readCache`/spy to the ticket type.
- [ ] **Step 4:** same command → PASS; `go vet ./orm/...`.
- [ ] **Step 5: commit** `feat(orm): read cache promotion rules and per-table stats (#111)`.

### Task 2: config, boot validation, stats route, MCP

**Files:**
- Modify: `core/internal/types/config.go` (`RedisRules orm.CacheRules \`json:"redis_rules" needed:"false"\``)
- Modify: `core/internal/app/app.go` (`openQueryCache` passes rules; Build refuses invalid rules when `redis_url` set; mount stats route after versions)
- Create: `core/internal/app/cachestats.go` (`func cacheStatsHandler(cache *orm.QueryCache, dbName func() string) echo.HandlerFunc`)
- Modify: `core/internal/mcpbridge/bridge.go` (root `cache`), `eerp-config*.example.json` (a `redis_rules` block with the defaults)
- Test: `core/internal/app/cachestats_test.go`, `core/internal/app/app_test.go` (route table row `GET /api/v1/cache/stats` → 200), `core/internal/mcpbridge/server_test.go` or `app/mcp_test.go` (operation listed)

**Interfaces:**
- Consumes: `orm.CacheRules`, `(*orm.QueryCache).Stats/Rules`.
- Produces: response `{enabled bool, rules CacheRules, tables []CacheTableStats}`.

- [ ] **Step 1: failing tests** — handler: nil cache → 200 `{enabled:false, tables:[]}`; Redis cache with one promoted read → `enabled:true`, table row present; a closed cache → 200, `tables: []`; `dbName` is called per request (stub returns "a" then "b", stats keyed accordingly). Build with `redis_url` set and `redis_rules.min_reads = -1` → error mentioning `redis_rules`. MCP: catalog contains an operation for `GET /api/v1/cache/stats`.
- [ ] **Step 2:** `cd core && REDIS_URL=redis://127.0.0.1:6379/0 CONFIG=$PWD/../eerp-config.json go test -timeout 600s ./internal/app ./internal/mcpbridge -run 'Cache|MCP|Routes'` → FAIL.
- [ ] **Step 3:** implement; mount `srv.Echo().GET("/api/v1/cache/stats", h, jwtMw, permMw)`.
- [ ] **Step 4:** same → PASS.
- [ ] **Step 5: commit** `feat(app): cache stats route and redis_rules config (#111)`.

### Task 3: Settings → Developer "Read cache" card

**Files:**
- Create: `core-front/apps/shell/src/lib/cache-stats.ts` (`'use server'`; `getCacheStats(): Promise<CacheStats | null>`, null on any failure)
- Create: `core-front/apps/shell/src/components/CacheStats.tsx`
- Modify: `core-front/apps/shell/src/components/DeveloperSettings.tsx` (accordion "Read cache" after Automated backups)
- Modify: `core-front/apps/shell/i18n/shell.pot`, `fr.po` (`Read cache`, `The read cache is off (no redis_url).`, `Lookups`, `Hits`, `Stored`, `Skipped`, `Table`, `Could not load the read cache statistics.`)
- Test: `core-front/apps/shell/src/components/CacheStats.test.tsx`, `src/lib/cache-stats.test.ts`

- [ ] **Step 1: failing tests** — off: shows "The read cache is off (no redis_url)."; on: a row per table with its four numbers and the rules line (`min_reads`, `min_latency_ms`, `hot_reads`, `hot_ttl_seconds`); null → error text. Action: GET `/cache/stats`, rejects → null.
- [ ] **Step 2:** `cd core-front/apps/shell && npx vitest run src/components/CacheStats.test.tsx src/lib/cache-stats.test.ts` → FAIL.
- [ ] **Step 3:** implement (MUI `Table`, like `BackupSettings`).
- [ ] **Step 4:** same → PASS; `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: commit** `feat(settings): read cache statistics card (#111)`.

### Task 4: Docs and full check

- [ ] **Step 1:** ADR-022 § "Promotion rules" (rules, counters, hot-TTL pitfall for writes outside the ORM); CLAUDE.md's Redis paragraph (`redis_rules`, stats route); `docs/mcp.md` (new `cache` root).
- [ ] **Step 2:** `REDIS_URL=redis://127.0.0.1:6379/0 make test` → green, floors met.
- [ ] **Step 3:** commit `docs: read cache promotion rules (#111)`.
