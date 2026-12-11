// Package orm is the top-level entry point for the ERP ORM.
//
// A typical ERP service only needs to import this one package:
//
//	import "core/orm"
//
// # Quick start
//
//	// 1. Open the connection pool once at startup.
//	db, err := orm.Open(ctx, orm.Config{
//	    DSN:   os.Getenv("DATABASE_URL"),
//	    Debug: true,
//	})
//	if err != nil { log.Fatal(err) }
//	defer db.Close()
//
//	// 2. Attach a zap logger (optional — defaults to NoopLogger).
//	db.SetLogger(orm.NewZapLogger(zapLogger))
//
//	// 3. Create typed repositories — zero reflection after this line.
//	orders := orm.MustRepo[Order](db)
//
//	// 4. Standard CRUD.
//	order, err  := orders.FindByID(ctx, id)
//	created,err := orders.Create(ctx, newOrder)
//	updated,err := orders.Update(ctx, order, id)
//	n, err      := orders.Delete(ctx, id)   // soft or hard — auto-detected
//
//	// 5. Drop to builders for complex queries.
//	results, err := query.Select[Order](orders.Meta()).
//	    Join("JOIN customers c ON c.id = orders.customer_id").
//	    Where(orm.Cond("c.region = $1", "EU")).
//	    OrderBy("orders.created_at DESC").
//	    Limit(50).
//	    All(ctx, db)
//
//	// 6. Wrap mutations in a transaction.
//	err = orm.Transact(ctx, db, func(tx *orm.Tx) error {
//	    if _, err := orders.WithTx(tx).Create(ctx, newOrder); err != nil {
//	        return err
//	    }
//	    return lines.WithTx(tx).CreateBatch(ctx, newLines)
//	})
package orm

import (
	"context"
	"core/orm/geo"
	"core/orm/qcache"

	"core/orm/internal/cache"
	"core/orm/internal/crud"
	"core/orm/log"
	"core/orm/model"
	"core/orm/pool/config"
	"core/orm/pool/db"
	"core/orm/pool/executor"
	"core/orm/pool/tx"
	"core/orm/query"
	"core/orm/repo"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// GeoPoint and GeoShape are the geographic column types (ADR-029): a
// geography(Point,4326) and a geography(Geometry,4326) column, GeoJSON on the
// wire. Declare them as pointers: `Location *orm.GeoPoint `+"`"+`db:"geo_location,index=gist"`+"`"+`.
type (
	GeoPoint = geo.Point
	GeoShape = geo.Shape
)

// ── Sentinel errors ───────────────────────────────────────────────────────────

// ErrNotFound is the canonical "no row matched" sentinel.
// It wraps pgx.ErrNoRows so errors.Is works across the whole call stack.
var ErrNotFound = pgx.ErrNoRows

// ── Type aliases — ERP code never imports sub-packages directly ───────────────

// DB is the primary connection handle.
// Wraps pgxpool with structured logging and transaction support.
// Safe for concurrent use. Never copy after first use.
type DB = db.DB

// Tx is a transaction-scoped executor returned by DB.Transaction / Transact.
type Tx = tx.Tx

// Config holds the parameters passed to Open.
type Config = config.Config

// Logger is the interface the ORM uses for query observability.
// Use NewZapLogger or implement your own.
type Logger = log.Logger

// LogEntry is the structured payload emitted on every query execution.
type LogEntry = log.LogEntry

// Condition is a WHERE fragment with its bound $n arguments (orm.Cond builds
// one); a RowScopeFunc returns it.
type Condition = query.Condition

// Executor is the interface shared by *DB and *Tx.
// Accept it in your own helpers so they work inside and outside transactions.
type Executor = executor.Executor

// ── Connection ────────────────────────────────────────────────────────────────

// Open validates cfg, opens the pgxpool, pings PostgreSQL, and returns a
// ready *DB. The pool is closed with db.Close() on shutdown.
//
//	db, err := orm.Open(ctx, orm.Config{DSN: os.Getenv("DATABASE_URL")})
var Open = db.Open

// ── Read cache ────────────────────────────────────────────────────────────────

// QueryCache is the optional Redis read cache for generic CRUD reads
// (docs/adr/ADR-022-optional-redis-query-cache.md). Enable it with
// db.SetQueryCache(c); a nil cache (the default) means no Redis at all.
type QueryCache = qcache.Cache

// CacheRules decide which reads the cache stores and for how long (config
// redis_rules); CacheTableStats is one table's counters. See qcache.Rules.
type (
	CacheRules      = qcache.Rules
	CacheTableStats = qcache.TableStats
)

// CacheDefaultTTL is the read cache's TTL when redis_ttl_seconds is unset.
const CacheDefaultTTL = qcache.DefaultTTL

// NewQueryCache connects to redisURL and pings it; see qcache.New.
var NewQueryCache = qcache.New

// ── Logging ───────────────────────────────────────────────────────────────────

// NewZapLogger wraps a *zap.Logger to satisfy orm.Logger.
// Successful queries are logged at Debug level; errors at Error level.
var NewZapLogger = log.NewZapLogger

// NewNoopLogger returns a Logger that silently discards all entries.
// This is the DB default — call db.SetLogger to replace it.
func NewNoopLogger() log.Logger { return log.NoopLogger{} }

// ── Repository ────────────────────────────────────────────────────────────────

// Repository is the generic CRUD repository type for T.
// Use this as a field type in service structs so callers never need to import
// the repo sub-package directly:
//
//	type ContactService struct {
//	    contacts *orm.Repository[Contact]
//	}
type Repository[T model.Entity] = repo.Repository[T]

// Repo constructs a typed Repository[T] bound to the given executor.
// Returns an error if T's struct tags cannot be resolved by the metadata cache.
//
// Prefer MustRepo at application startup where a panic is acceptable.
func Repo[T model.Entity](db executor.Executor) (*repo.Repository[T], error) {
	return repo.New[T](db)
}

// MustRepo constructs a typed Repository[T], panicking on misconfiguration.
// Safe to call in main() / dependency-injection setup. Never call inside a
// request handler — the panic will not be recovered gracefully.
func MustRepo[T model.Entity](db executor.Executor) *repo.Repository[T] {
	return repo.MustNew[T](db)
}

// ── Condition shorthand ───────────────────────────────────────────────────────

// Select is a shorthand for query.Select — drops to the builder tier
// when Repository's convenience methods aren't expressive enough.
//
//	rows, err := orm.Select[Order](repo.Meta()).
//	    GroupBy("customer_id").
//	    Having(orm.Cond("COUNT(*) > $1", 5)).
//	    All(ctx, db)
func Select[T model.Entity](meta cache.StructMeta) query.SelectBuilder[T] {
	return query.Select[T](meta)
}

// SelectForUpdate is Select with row locking (SELECT … FOR UPDATE): the rows
// read stay locked until the transaction ends. It must run on a *Tx (All/One
// return ErrLockOutsideTx otherwise). Chain SkipLocked() for work queues,
// NoWait() to fail instead of waiting, Of(tables…) with joins.
//
//	err := orm.Transact(ctx, db, func(tx *orm.Tx) error {
//	    due, err := orm.SelectForUpdate[Job](jobs.Meta()).SkipLocked().
//	        Where(orm.Cond("status = $1", "pending")).Limit(20).All(ctx, tx)
//	    …
//	})
func SelectForUpdate[T model.Entity](meta cache.StructMeta) query.SelectBuilder[T] {
	return query.Select[T](meta).ForUpdate()
}

// ErrLockOutsideTx: a SelectForUpdate query ran outside a transaction.
var ErrLockOutsideTx = query.ErrLockOutsideTx

// ErrLockWithAggregate: a SelectForUpdate query has GROUP BY or HAVING.
var ErrLockWithAggregate = query.ErrLockWithAggregate

// ExactCountLimit is how many matching rows a list total counts exactly —
// pass it to SelectBuilder.BoundedTotal so hand-written list endpoints report
// totals exactly like the generic one (ADR-032).
const ExactCountLimit = crud.ExactCountLimit

// Cond is a shorthand for query.NewCondition.
// Lets ERP code stay readable without importing the query sub-package.
//
//	orders.FindAll(ctx, orm.Cond("status = $1", "open"))
func Cond(sql string, args ...any) query.Condition {
	return query.NewCondition(sql, args...)
}

// In matches col against any of values — the idiomatic Postgres way ("col =
// ANY($1)", one array parameter pgx encodes natively) to express what SQL's
// IN (…) does, without hand-building an "IN ($1,$2,$3,…)" placeholder list
// per call site (core/orm/internal/crud's own generic ?in[col]= filter uses
// this exact idiom internally).
//
//	roles.FindAll(ctx, orm.In("name", []string{"admin", "viewer"}))
func In[V any](col string, values []V) query.Condition {
	return query.NewCondition(col+" = ANY($1)", values)
}

// ── Transaction ───────────────────────────────────────────────────────────────

// Transact runs fn inside a PostgreSQL transaction on db.
//   - fn returns nil  → COMMIT
//   - fn returns err  → ROLLBACK, original error returned
//
// Use WithTx on repositories to scope them to the transaction:
//
//	err := orm.Transact(ctx, db, func(tx *orm.Tx) error {
//	    if _, err := orders.WithTx(tx).Create(ctx, o); err != nil {
//	        return err
//	    }
//	    return invoices.WithTx(tx).Create(ctx, inv)
//	})
func Transact(ctx context.Context, db *db.DB, fn func(*tx.Tx) error) error {
	return db.Transaction(ctx, fn)
}

// GeoDistance returns the distance in meters between two "table:id:column"
// references (nil when either side is empty), checking the caller may read
// both (ADR-029).
func GeoDistance(ctx context.Context, db Executor, from, to string) (*float64, error) {
	return crud.Distance(ctx, db, from, to)
}

// CanSeeRecord reports whether the caller may see row id of table under the
// table's row scope (ADR-038) — for services anchored on another table's
// record (chatter, attachments…). True when the table has no row scope or
// isn't registered.
func CanSeeRecord(ctx context.Context, db Executor, table string, id uuid.UUID) (bool, error) {
	return crud.CanSeeRecord(ctx, db, table, id)
}

// ErrGeoParam (malformed geo parameter, 400) and ErrGeoRef (unusable
// reference, 404), returned by GeoDistance and the generic list.
var (
	ErrGeoParam = crud.ErrGeoParam
	ErrGeoRef   = crud.ErrGeoRef
)

// SetTableActiveCheck wires the live module state (module.Registry.IsTableActive)
// at boot so geo references to a deactivated module's table are refused.
func SetTableActiveCheck(fn func(table string) bool) { crud.SetTableActiveCheck(fn) }

// ParseLonLat parses "lon,lat" and GeoPointSQL renders a geography literal
// from parsed numbers — for hand-written geo SQL (e.g. event's public list).
var (
	ParseLonLat = geo.ParseLonLat
	GeoPointSQL = geo.PointSQL
)
