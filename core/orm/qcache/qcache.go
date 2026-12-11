// Package qcache is the ORM's optional Redis read cache for the generic CRUD
// read path (docs/adr/ADR-022-optional-redis-query-cache.md).
//
// Correctness comes from generation counters, not from knowing which cached
// entries a write touches: every entry's key embeds the current generation of
// its table and of the whole database, and every committed write INCRs its
// table's generation (or the database-wide one when the target can't be
// determined). A bumped generation makes every older entry unreachable; TTL
// then garbage-collects it. Writers never scan or delete keys.
//
// A nil *Cache is valid and disables everything — every method is a no-op —
// so the rest of the ORM calls it unconditionally. Redis errors fail open:
// reads fall through to Postgres, never error a request.
package qcache

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// allTables is the generation bumped for writes whose target table is unknown
// (DDL, CTE writes, TRUNCATE, ...) — it invalidates every entry of a database.
const allTables = "*"

// Cache is a Redis-backed query-result cache. The zero value is not usable;
// build one with New. A nil *Cache is a disabled cache.
type Cache struct {
	rdb   *redis.Client
	ttl   time.Duration
	rules Rules
	// OnError, when set, is told about Redis failures (the cache itself only
	// ever fails open). Set it before first use.
	OnError func(error)
}

// New connects to redisURL (redis://[:password@]host:port/db) and pings it.
// ttl bounds how long an entry lives even if no write ever invalidates it
// (writes the ORM can't see — e.g. a psql session — are only caught by TTL);
// <= 0 defaults to 60s. Timeouts are deliberately short: the cache sits on
// the request path and a slow Redis must never be slower than Postgres.
// rules (zero fields defaulted) decide what is stored and for how long.
func New(ctx context.Context, redisURL string, ttl time.Duration, rules Rules) (*Cache, error) {
	opts, err := redis.ParseURL(redisURL)
	if err != nil {
		return nil, err
	}
	opts.DialTimeout = 300 * time.Millisecond
	opts.ReadTimeout = 200 * time.Millisecond
	opts.WriteTimeout = 200 * time.Millisecond
	opts.MaxRetries = 0
	rdb := redis.NewClient(opts)
	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := rdb.Ping(pingCtx).Err(); err != nil {
		_ = rdb.Close()
		return nil, err
	}
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	rules = rules.WithDefaults(ttl)
	if err := rules.Validate(ttl); err != nil {
		_ = rdb.Close()
		return nil, err
	}
	return &Cache{rdb: rdb, ttl: ttl, rules: rules}, nil
}

// Close releases the Redis connection pool.
func (c *Cache) Close() error {
	if c == nil {
		return nil
	}
	return c.rdb.Close()
}

// Ticket carries a Lookup's outcome to the Store that may follow it.
type Ticket struct {
	// Key is the entry's Redis key; empty means the read must not be cached.
	Key             string
	database, table string
	count           int64     // the shape's reads in the current window, this one included
	at              time.Time // when the lookup finished: Store measures the Postgres read from it
}

// Valid reports whether a Store may follow (false: the read must not be cached).
func (t Ticket) Valid() bool { return t.Key != "" }

// Lookup tries the entry for (database, table, sql, args) and decodes it into
// dst on a hit. It always returns the ticket a later Store must use: the key is
// derived from the generations read HERE, before the caller queries Postgres,
// so a write that commits in between bumps past it and the stored entry is
// born unreachable instead of stale. A ticket with no key means "don't Store".
//
// The same pipeline as the generations counts the query shape in its window
// and the table's lookups, so the rules cost no extra round trip.
//
// Numbers decode as json.Number, so re-encoding a hit yields the same JSON the
// uncached value would (no float64 precision loss on numeric columns).
func (c *Cache) Lookup(ctx context.Context, database, table, sql string, args []any, dst any) (Ticket, bool) {
	if c == nil {
		return Ticket{}, false
	}
	argsJSON, err := json.Marshal(args)
	if err != nil {
		return Ticket{}, false // unhashable args: just don't cache this query
	}
	sum := sha256.Sum256(append([]byte(sql+"\x00"), argsJSON...))
	shape := hex.EncodeToString(sum[:])
	shapeKey := "eerp:" + database + ":n:" + shape
	pipe := c.rdb.Pipeline()
	gensCmd := pipe.MGet(ctx, genKey(database, table), genKey(database, allTables))
	countCmd := pipe.Incr(ctx, shapeKey)
	pipe.ExpireNX(ctx, shapeKey, time.Duration(c.rules.WindowSeconds)*time.Second)
	pipe.HIncrBy(ctx, statsKey(database), table+":lookups", 1)
	if _, err := pipe.Exec(ctx); err != nil {
		c.fail(err)
		return Ticket{}, false
	}
	gens := gensCmd.Val()
	t := Ticket{
		Key:      "eerp:" + database + ":q:" + table + ":" + genOf(gens[0]) + ":" + genOf(gens[1]) + ":" + shape,
		database: database,
		table:    table,
		count:    countCmd.Val(),
	}

	raw, err := c.rdb.Get(ctx, t.Key).Bytes()
	t.at = time.Now()
	if err != nil {
		if !errors.Is(err, redis.Nil) {
			c.fail(err)
			return Ticket{}, false
		}
		return t, false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(dst); err != nil {
		return t, false // corrupt/old-shape entry: overwrite it
	}
	return t, true
}

// Store saves v under a ticket returned by Lookup when the rules promote it,
// with the hot TTL for a hot shape; either way the table's counters record it.
func (c *Cache) Store(ctx context.Context, t Ticket, v any) {
	if c == nil || t.Key == "" {
		return
	}
	store, ttl := c.rules.decide(t.count, time.Since(t.at), c.ttl)
	pipe := c.rdb.Pipeline()
	if store {
		raw, err := json.Marshal(v)
		if err != nil {
			return
		}
		pipe.Set(ctx, t.Key, raw, ttl)
		pipe.HIncrBy(ctx, statsKey(t.database), t.table+":stored", 1)
	} else {
		pipe.HIncrBy(ctx, statsKey(t.database), t.table+":skipped", 1)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		c.fail(err)
	}
}

// Rules returns the rules in force (defaults filled).
func (c *Cache) Rules() Rules {
	if c == nil {
		return Rules{}.WithDefaults(DefaultTTL)
	}
	return c.rules
}

// TableStats is one table's read cache counters since they were first kept.
// Hits is derived: lookups that were neither stored nor skipped (a read that
// failed between its lookup and its store counts as a hit).
type TableStats struct {
	Table   string `json:"table"`
	Lookups int64  `json:"lookups"`
	Hits    int64  `json:"hits"`
	Stored  int64  `json:"stored"`
	Skipped int64  `json:"skipped"`
}

// Stats returns database's per-table counters, most looked-up first.
func (c *Cache) Stats(ctx context.Context, database string) ([]TableStats, error) {
	if c == nil {
		return []TableStats{}, nil
	}
	fields, err := c.rdb.HGetAll(ctx, statsKey(database)).Result()
	if err != nil {
		return nil, err
	}
	byTable := map[string]*TableStats{}
	for f, v := range fields {
		i := strings.LastIndexByte(f, ':')
		n, err := strconv.ParseInt(v, 10, 64)
		if i < 0 || err != nil {
			continue
		}
		table := f[:i]
		s := byTable[table]
		if s == nil {
			s = &TableStats{Table: table}
			byTable[table] = s
		}
		switch f[i+1:] {
		case "lookups":
			s.Lookups = n
		case "stored":
			s.Stored = n
		case "skipped":
			s.Skipped = n
		}
	}
	out := make([]TableStats, 0, len(byTable))
	for _, s := range byTable {
		s.Hits = max(0, s.Lookups-s.Stored-s.Skipped)
		out = append(out, *s)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Lookups != out[j].Lookups {
			return out[i].Lookups > out[j].Lookups
		}
		return out[i].Table < out[j].Table
	})
	return out, nil
}

// Invalidate bumps the generation of each table in database (tables empty =
// the whole database). Call it only AFTER the write is committed — bumping
// earlier lets a concurrent reader re-cache the pre-write rows under the new
// generation.
func (c *Cache) Invalidate(ctx context.Context, database string, tables ...string) {
	if c == nil {
		return
	}
	if len(tables) == 0 {
		tables = []string{allTables}
	}
	// A cancelled request context must not skip the bump, or the entry stays
	// stale until TTL.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
	defer cancel()
	pipe := c.rdb.Pipeline()
	for _, t := range tables {
		pipe.Incr(ctx, genKey(database, t))
	}
	if _, err := pipe.Exec(ctx); err != nil {
		c.fail(err)
	}
}

func (c *Cache) fail(err error) {
	if c.OnError != nil {
		c.OnError(err)
	}
}

func statsKey(database string) string { return "eerp:" + database + ":stats" }

func genKey(database, table string) string {
	return "eerp:" + database + ":gen:" + table
}

func genOf(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return "0"
}

// WriteTarget classifies a SQL statement for invalidation: write is false for
// a plain read (SELECT/SHOW/EXPLAIN/transaction control); otherwise table is
// the written table, or "" when the target can't be determined and the whole
// database must be invalidated. Conservative by design — anything it doesn't
// recognise counts as a database-wide write.
//
// Known gap: a SELECT calling a function that writes (SELECT my_fn()) is seen
// as a read; the ORM never issues one, and TTL bounds the staleness if a
// module ever does.
func WriteTarget(sql string) (table string, write bool) {
	f := strings.Fields(strings.ToLower(sql))
	if len(f) == 0 {
		return "", false
	}
	switch f[0] {
	case "select", "show", "explain", "begin", "commit", "rollback",
		"savepoint", "release", "set", "reset", "listen", "unlisten", "notify":
		return "", false
	case "insert", "delete":
		// INSERT INTO t / DELETE FROM t
		if len(f) > 2 {
			return tableName(f[2]), true
		}
	case "update":
		if len(f) > 1 {
			t := f[1]
			if t == "only" && len(f) > 2 {
				t = f[2]
			}
			return tableName(t), true
		}
	case "with":
		for _, w := range f {
			if w == "insert" || w == "update" || w == "delete" || strings.HasPrefix(w, "(insert") ||
				strings.HasPrefix(w, "(update") || strings.HasPrefix(w, "(delete") {
				return "", true
			}
		}
		return "", false
	}
	return "", true
}

// tableName strips quoting, a schema prefix and anything glued after the
// identifier ("t(", "t,") from a raw token.
func tableName(tok string) string {
	if i := strings.IndexAny(tok, "(,;"); i >= 0 {
		tok = tok[:i]
	}
	if i := strings.LastIndexByte(tok, '.'); i >= 0 {
		tok = tok[i+1:]
	}
	return strings.Trim(tok, `"`)
}
