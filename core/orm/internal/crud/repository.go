package crud

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"

	"core/orm/access"
	"core/orm/internal/registry"
	"core/orm/pool/executor"
	"core/orm/qcache"
	"core/orm/query"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrNotFound is returned by FindByID when no row matches the given id
// (or the row is soft-deleted). Callers use errors.Is to detect it.
var ErrNotFound = errors.New("not found")

// ErrTenantMissing is returned when a tenant-scoped table is accessed without a
// tenant in the request context. This is a wiring/authentication failure and is
// treated as a hard error — a tenant-owned query is never silently downgraded to
// an unscoped, all-tenants query.
var ErrTenantMissing = errors.New("crud: tenant scope required but absent from context")

// tenantColumn marks a table as tenant-owned. Any registered table carrying this
// column is automatically isolated: reads, updates, deletes and restores are
// scoped to the caller's tenant, and creates have it forced server-side. Tables
// without the column are global (e.g. the shared permission catalog).
const tenantColumn = "tenant_id"

// Repository performs generic CRUD on a single table, returning map[string]any
// rows. It uses the query builders for SQL generation and custom map-scanning.
type Repository struct {
	db   executor.Executor
	meta registry.TableMeta
}

// NewRepository constructs a Repository bound to the given executor and table.
func NewRepository(db executor.Executor, meta registry.TableMeta) *Repository {
	return &Repository{db: db, meta: meta}
}

// tenantScoped reports whether this table is tenant-owned (has a tenant_id column).
func (r *Repository) tenantScoped() bool {
	return r.meta.HasField(tenantColumn)
}

// callerTenant returns the tenant the current request is scoped to. It fails
// closed: a tenant-scoped table with no tenant in context returns ErrTenantMissing
// rather than an unscoped query that would read/write across every tenant.
func (r *Repository) callerTenant(ctx context.Context) (uuid.UUID, error) {
	id, ok := access.TenantFromContext(ctx)
	if !ok || id == uuid.Nil {
		return uuid.Nil, fmt.Errorf("%s: %w", r.meta.TableName, ErrTenantMissing)
	}
	return id, nil
}

// tenantCondition returns the WHERE predicate that scopes a query to the caller's
// tenant, or (zero, nil) when the table is global. The bool reports whether a
// condition was produced so callers can append it directly.
func (r *Repository) tenantCondition(ctx context.Context) (query.Condition, bool, error) {
	if !r.tenantScoped() {
		return query.Condition{}, false, nil
	}
	tid, err := r.callerTenant(ctx)
	if err != nil {
		return query.Condition{}, false, err
	}
	return query.NewCondition(tenantColumn+" = $1", tid), true, nil
}

// scopeConditions returns every per-request row restriction of a query: the
// caller's tenant, then the table's row scope (ADR-038). Every generic read
// and write applies it, so a row outside it reads as missing (404).
func (r *Repository) scopeConditions(ctx context.Context) ([]query.Condition, error) {
	var conds []query.Condition
	if cond, ok, err := r.tenantCondition(ctx); err != nil {
		return nil, err
	} else if ok {
		conds = append(conds, cond)
	}
	if r.meta.RowScope != nil {
		cond, ok, err := r.meta.RowScope(ctx)
		if err != nil {
			return nil, fmt.Errorf("crud: row scope %s: %w", r.meta.TableName, err)
		}
		if ok {
			conds = append(conds, cond)
		}
	}
	return conds, nil
}

// publicConditions returns the forced row filter of a public-scoped request
// (ADR-024), sorted for a deterministic SQL (the read cache keys on it). A
// forced column the table lacks fails closed — it came from admin config.
// Deliberately NOT routed through checkColumn: scope columns need not be public.
func (r *Repository) publicConditions(ctx context.Context) ([]query.Condition, error) {
	scope, ok := access.PublicScopeFromContext(ctx)
	if !ok {
		return nil, nil
	}
	cols := slices.Sorted(maps.Keys(scope.Equals))
	conds := make([]query.Condition, 0, len(cols))
	for _, col := range cols {
		if !r.meta.HasField(col) {
			return nil, fmt.Errorf("%w: %s.%s", ErrPublicScopeMisconfigured, r.meta.TableName, col)
		}
		conds = append(conds, query.NewCondition(col+"::text = $1", scope.Equals[col]))
	}
	return conds, nil
}

// ErrPublicScopeMisconfigured is returned when a public scope forces a filter
// on a column the table lacks (bad admin config). Deliberately distinct from
// ErrUnknownColumn: that one becomes a 400 echoing the column name, while this
// one falls through to the generic 500 (logged server-side, never shown to the
// anonymous caller).
var ErrPublicScopeMisconfigured = errors.New("crud: public scope forces an unknown column")

// ErrUnknownColumn is returned when a list filter names a column the table
// does not have. Column names end up as SQL identifiers, so the whitelist
// check is a security boundary, not a convenience.
var ErrUnknownColumn = errors.New("crud: unknown filter column")

// checkColumn validates col against the table's whitelist (the identifier
// security boundary ErrUnknownColumn already documents) AND, when the
// column carries FieldMeta.Groups, that the caller's resolved groups
// (core/orm/access.GroupsFromContext) intersect them — closing the gap
// ADR-013 named and deliberately deferred: BuildResponse already omits a
// gated column's key from every response body, but filter/search column
// names skipped this check, letting a caller without the group infer a
// gated value from which rows matched even though the column itself never
// appeared in a response. A gated column a caller can't use is rejected
// with the SAME ErrUnknownColumn as a nonexistent one — indistinguishable
// on purpose, mirroring BuildResponse's "omit, don't reveal" posture.
func (r *Repository) checkColumn(ctx context.Context, col string) error {
	fm, ok := r.meta.FieldByColumn(col)
	if !ok {
		return fmt.Errorf("%w: %s.%s", ErrUnknownColumn, r.meta.TableName, col)
	}
	if scope, ok := access.PublicScopeFromContext(ctx); ok && !scope.Allows(col) {
		return fmt.Errorf("%w: %s.%s", ErrUnknownColumn, r.meta.TableName, col)
	}
	if len(fm.Groups) > 0 {
		callerGroups, _ := access.GroupsFromContext(ctx)
		if !intersects(fm.Groups, callerGroups) {
			return fmt.Errorf("%w: %s.%s", ErrUnknownColumn, r.meta.TableName, col)
		}
	}
	return nil
}

// filterConditions turns the validated Equals/Matches maps into WHERE
// predicates. Columns are compared as text (cast) so uuid/int/text scalars
// filter uniformly — relation scoping and autocomplete target small result
// sets, so the lost index use is an accepted v1 tradeoff. Keys are iterated
// sorted for deterministic SQL (stable tests, stable statement cache).
func (r *Repository) filterConditions(ctx context.Context, f ListFilter) ([]query.Condition, error) {
	appendConds := func(conds []query.Condition, m map[string]string, pattern string) ([]query.Condition, error) {
		for _, col := range sortedKeys(m) {
			if err := r.checkColumn(ctx, col); err != nil {
				return nil, err
			}
			conds = append(conds, query.NewCondition(fmt.Sprintf(pattern, col), m[col]))
		}
		return conds, nil
	}

	conds, err := appendConds(nil, f.Equals, "%s::text = $1")
	if err != nil {
		return nil, err
	}
	conds, err = appendConds(conds, f.Matches, "%s::text ILIKE '%%' || $1 || '%%'")
	if err != nil {
		return nil, err
	}

	for _, col := range sortedKeys(f.In) {
		if err := r.checkColumn(ctx, col); err != nil {
			return nil, err
		}
		conds = append(conds, query.NewCondition(fmt.Sprintf("%s::text = ANY($1)", col), f.In[col]))
	}
	for _, col := range sortedKeys(f.NotIn) {
		if err := r.checkColumn(ctx, col); err != nil {
			return nil, err
		}
		conds = append(conds, query.NewCondition(fmt.Sprintf("(%s IS NULL OR %s::text <> ALL($1))", col, col), f.NotIn[col]))
	}

	empty := append([]string(nil), f.Empty...)
	sort.Strings(empty)
	for _, col := range empty {
		if err := r.checkColumn(ctx, col); err != nil {
			return nil, err
		}
		conds = append(conds, query.NewCondition(fmt.Sprintf("(%s IS NULL OR %s::text = '')", col, col)))
	}

	appendRange := func(conds []query.Condition, m map[string]string, op string) ([]query.Condition, error) {
		for _, col := range sortedKeys(m) {
			if err := r.checkColumn(ctx, col); err != nil {
				return nil, err
			}
			fm, _ := r.meta.FieldByColumn(col) // checkColumn above already proved this exists
			pattern := fmt.Sprintf("%%s::%s %s $1", rangeCast(fm.GoType), op)
			conds = append(conds, query.NewCondition(fmt.Sprintf(pattern, col), m[col]))
		}
		return conds, nil
	}
	for _, rng := range []struct {
		m  map[string]string
		op string
	}{
		{f.GT, ">"}, {f.GTE, ">="}, {f.LT, "<"}, {f.LTE, "<="},
	} {
		conds, err = appendRange(conds, rng.m, rng.op)
		if err != nil {
			return nil, err
		}
	}
	geoConds, err := r.geoConditions(ctx, f.Geo)
	if err != nil {
		return nil, err
	}
	conds = append(conds, geoConds...)
	return conds, nil
}

// rangeCast picks the SQL cast a GT/GTE/LT/LTE comparison needs so it
// compares by value, not lexicographically — Equals/Matches's uniform
// ::text cast works for equality/containment but "9" > "10" as text, and a
// non-ISO date wouldn't compare correctly either. GoType is the human-
// readable string registry.buildFromCache derives (e.g. "float64",
// "*time.Time") — a pointer prefix doesn't change which underlying type it
// is, so a plain substring check on "Time" is enough.
func rangeCast(goType string) string {
	if strings.Contains(goType, "Time") {
		return "timestamptz"
	}
	return "numeric"
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ExactCountLimit is how many matching rows a list's total counts exactly.
// Past it the total is the planner's estimate (Total.Estimated): an exact
// count scans every matching row, so it grows with the table (22 ms at 100k
// contacts, ~2 s at 10M) while the page itself stays a few milliseconds.
const ExactCountLimit = 10_000

// countRows is FindAll's total (SelectBuilder.BoundedTotal at ExactCountLimit).
func (r *Repository) countRows(ctx context.Context, b query.SelectBuilder[struct{}]) (Total, error) {
	n, estimated, err := b.BoundedTotal(ctx, r.db, ExactCountLimit)
	return Total{Rows: int(n), Estimated: estimated}, err
}

// FindAll returns a paginated slice of rows and the total count of rows that
// match the filter (non-deleted, tenant-scoped).
func (r *Repository) FindAll(ctx context.Context, f ListFilter) ([]map[string]any, Total, error) {
	b := query.Select[struct{}](r.meta.StructMeta)
	if r.meta.SoftDelete {
		b = b.Where(query.NewCondition("deleted_at IS NULL"))
	}
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return nil, Total{}, err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}
	pubConds, err := r.publicConditions(ctx)
	if err != nil {
		return nil, Total{}, err
	}
	for _, cond := range pubConds {
		b = b.Where(cond)
	}
	filters, err := r.filterConditions(ctx, f)
	if err != nil {
		return nil, Total{}, err
	}
	for _, cond := range filters {
		b = b.Where(cond)
	}
	distanceExpr, orderExpr, err := r.nearClause(ctx, f.Geo)
	if err != nil {
		return nil, Total{}, err
	}
	if distanceExpr != "" {
		// PK tiebreak: equal distances (all unlocated rows are NULL) must page stably.
		b = b.Columns(append(r.meta.StructMeta.Columns(), distanceExpr)...).
			OrderBy(orderExpr).OrderBy(r.meta.PKField.Column)
	} else if f.Order != "" {
		// Same gate as every filter column: unknown, unpublished or group-gated
		// columns can't be sorted on (sorting would leak their order).
		terms, err := r.orderClauses(ctx, f.Order)
		if err != nil {
			return nil, Total{}, err
		}
		for _, t := range terms {
			b = b.OrderBy(t)
		}
	}

	page, pageSize := f.Page, f.PageSize
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	offset := (page - 1) * pageSize
	sql, args := b.Offset(offset).Limit(pageSize).ToSQL()

	// The page SQL's WHERE fully determines the total too, so one entry holds both.
	var cached pageEntry
	key, hit := r.lookup(ctx, f.cacheable(), sql, args, &cached)
	if hit {
		return cached.Rows, Total{Rows: cached.Total, Estimated: cached.Estimated}, nil
	}

	total, err := r.countRows(ctx, b)
	if err != nil {
		return nil, Total{}, fmt.Errorf("crud: count %s: %w", r.meta.TableName, err)
	}

	rows, err := r.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, Total{}, fmt.Errorf("crud: find all %s: %w", r.meta.TableName, err)
	}

	results, err := scanToMaps(rows)
	if err != nil {
		return nil, Total{}, err
	}
	r.store(ctx, key, pageEntry{Rows: results, Total: total.Rows, Estimated: total.Estimated})
	return results, total, nil
}

// pageEntry is FindAll's cached value. Estimated is omitempty so entries
// cached before it existed still decode as exact.
type pageEntry struct {
	Rows      []map[string]any `json:"rows"`
	Total     int              `json:"total"`
	Estimated bool             `json:"estimated,omitempty"`
}

// cachingDB is what the executor offers when the optional read cache is wired
// (core/orm/qcache, ADR-022): only *db.DB does. Inside a transaction the
// executor is a *tx.Tx, which never caches — a tx must see its own writes.
type cachingDB interface {
	QueryCache() *qcache.Cache
	Name() string
}

// lookup/store are no-ops unless r.db is a caching *db.DB with a cache set.
// Rows come back from a hit with JSON types (json.Number, strings for
// uuid/time): they only ever feed BuildResponse → the JSON response, which
// encodes them byte-identically.
//
// cacheable=false skips the cache entirely (no lookup, so no store either):
// entries are invalidated by THIS table's generation only, so a read whose
// result depends on another table can't be cached — see ListFilter.cacheable.
func (r *Repository) lookup(ctx context.Context, cacheable bool, sql string, args []any, dst any) (qcache.Ticket, bool) {
	// A row-scoped result depends on who asks, which the key doesn't capture.
	if !cacheable || r.meta.RowScope != nil {
		return qcache.Ticket{}, false
	}
	c, name := cacheFor(r.db)
	if c == nil {
		return qcache.Ticket{}, false
	}
	return c.Lookup(ctx, name, r.meta.TableName, sql, args, dst)
}

func (r *Repository) store(ctx context.Context, t qcache.Ticket, v any) {
	if !t.Valid() {
		return
	}
	if c, _ := cacheFor(r.db); c != nil {
		c.Store(ctx, t, v)
	}
}

// readCache is what lookup/store use of *qcache.Cache.
type readCache interface {
	Lookup(ctx context.Context, database, table, sql string, args []any, dst any) (qcache.Ticket, bool)
	Store(ctx context.Context, t qcache.Ticket, v any)
}

// cacheFor returns the executor's read cache and database name (nil when the
// executor doesn't cache). A var so tests can stub the cache.
var cacheFor = func(ex executor.Executor) (readCache, string) {
	cdb, ok := ex.(cachingDB)
	if !ok {
		return nil, ""
	}
	return cdb.QueryCache(), cdb.Name()
}

// cacheable reports whether a read under f may use the read cache. An inside[]
// filter reads another table's zone (a subquery), which that table's writes
// don't invalidate here — so those reads always go to Postgres.
func (f ListFilter) cacheable() bool { return len(f.Geo.Inside) == 0 }

// distinctCap ceilings how many distinct buckets a single DistinctValues call
// returns — a real column with more than this many distinct values needs
// pagination, not a single unbounded GROUP BY.
// ponytail: 500-value ceiling, paginate if a real field blows past it.
const distinctCap = 500

// DistinctValues returns each distinct value of column (cast to text) plus
// how many rows carry it, among rows matching f's filters — the same
// tenant/soft-delete/filter guards FindAll applies. column goes through the
// SAME checkColumn every other filter column does, so a caller can never
// group by a column they couldn't otherwise filter/search on — that's what
// makes group-by group-gated for free.
func (r *Repository) DistinctValues(ctx context.Context, column string, f ListFilter) ([]DistinctValue, error) {
	if err := r.checkColumn(ctx, column); err != nil {
		return nil, err
	}

	b := query.Select[struct{}](r.meta.StructMeta).
		Columns(column+"::text AS value", "COUNT(*) AS total")
	if r.meta.SoftDelete {
		b = b.Where(query.NewCondition("deleted_at IS NULL"))
	}
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return nil, err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}
	pubConds, err := r.publicConditions(ctx)
	if err != nil {
		return nil, err
	}
	for _, cond := range pubConds {
		b = b.Where(cond)
	}
	filters, err := r.filterConditions(ctx, f)
	if err != nil {
		return nil, err
	}
	for _, cond := range filters {
		b = b.Where(cond)
	}

	sql, args := b.GroupBy(column).OrderBy(column).Limit(distinctCap).ToSQL()
	var cached []DistinctValue
	key, hit := r.lookup(ctx, f.cacheable(), sql, args, &cached)
	if hit {
		return cached, nil
	}
	rows, err := r.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("crud: distinct values %s.%s: %w", r.meta.TableName, column, err)
	}
	out, err := scanDistinct(rows)
	if err == nil {
		r.store(ctx, key, out)
	}
	return out, err
}

// scanDistinct reads the (value, total) shape DistinctValues' custom column
// list produces — scanToMaps doesn't fit here since the row shape isn't a
// full table row.
func scanDistinct(rows pgx.Rows) ([]DistinctValue, error) {
	defer rows.Close()
	var out []DistinctValue
	for rows.Next() {
		var v DistinctValue
		var value *string // the grouped column may itself be NULL
		if err := rows.Scan(&value, &v.Total); err != nil {
			return nil, fmt.Errorf("crud: scan distinct row: %w", err)
		}
		if value != nil {
			v.Value = *value
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("crud: scan distinct rows: %w", err)
	}
	return out, nil
}

// FindByID returns the single row with the given id. Returns ErrNotFound when
// the row does not exist or is soft-deleted.
func (r *Repository) FindByID(ctx context.Context, id any) (map[string]any, error) {
	b := query.Select[struct{}](r.meta.StructMeta).
		Where(query.NewCondition(r.meta.PKField.Column+" = $1", id))
	if r.meta.SoftDelete {
		b = b.Where(query.NewCondition("deleted_at IS NULL"))
	}
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return nil, err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}
	pubConds, err := r.publicConditions(ctx)
	if err != nil {
		return nil, err
	}
	for _, cond := range pubConds {
		b = b.Where(cond)
	}

	sql, args := b.Limit(1).ToSQL()
	var results []map[string]any
	key, hit := r.lookup(ctx, true, sql, args, &results)
	if !hit {
		rows, err := r.db.Query(ctx, sql, args...)
		if err != nil {
			return nil, fmt.Errorf("crud: find by id: %w", err)
		}
		if results, err = scanToMaps(rows); err != nil {
			return nil, err
		}
		r.store(ctx, key, results)
	}
	if len(results) == 0 {
		return nil, fmt.Errorf("crud: find by id %v: %w", id, ErrNotFound)
	}
	return results[0], nil
}

// CanSeeRecord reports whether the caller may see row id of table under its
// row scope (ADR-038), for services anchored on another table's record. A
// table that is unregistered or has no row scope answers true (no
// restriction to apply); otherwise the row must be live, in the caller's
// tenant and inside the scope.
func CanSeeRecord(ctx context.Context, db executor.Executor, table string, id uuid.UUID) (bool, error) {
	meta, ok := registry.Get(table)
	if !ok || meta.RowScope == nil {
		return true, nil
	}
	_, err := NewRepository(db, meta).FindByID(ctx, id)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	return err == nil, err
}

// Create inserts a new row and returns it with all server-set columns populated
// via RETURNING *.
func (r *Repository) Create(ctx context.Context, data map[string]any) (map[string]any, error) {
	if r.tenantScoped() {
		tid, err := r.callerTenant(ctx)
		if err != nil {
			return nil, err
		}
		// Force the tenant server-side: a client can never create a row in
		// another tenant by supplying its own tenant_id.
		data[tenantColumn] = tid
	}

	cols, vals := r.orderedData(data)
	if len(cols) == 0 {
		return nil, fmt.Errorf("crud: create %s: no data", r.meta.TableName)
	}

	placeholders := make([]string, len(cols))
	for i := range cols {
		placeholders[i] = fmt.Sprintf("$%d", i+1)
	}

	sql := fmt.Sprintf(
		"INSERT INTO %s (%s) VALUES (%s) RETURNING *",
		r.meta.TableName,
		strings.Join(cols, ", "),
		strings.Join(placeholders, ", "),
	)

	rows, err := r.db.Query(ctx, sql, vals...)
	if err != nil {
		return nil, fmt.Errorf("crud: create %s: %w", r.meta.TableName, err)
	}

	results, err := scanToMaps(rows)
	if err != nil {
		return nil, err
	}
	if len(results) == 0 {
		return nil, fmt.Errorf("crud: create %s: no row returned", r.meta.TableName)
	}
	return results[0], nil
}

// Update overwrites the writable columns for the row identified by id.
// Returns ErrNotFound when no row is affected.
func (r *Repository) Update(ctx context.Context, id any, data map[string]any) (map[string]any, error) {
	b := query.Update[struct{}](r.meta.StructMeta)

	for _, f := range r.meta.Fields {
		if f.Column == r.meta.PKField.Column {
			continue // never overwrite PK
		}
		if f.Column == tenantColumn {
			continue // tenant is immutable — a client cannot move a row across tenants
		}
		if r.isGenerated(f.Column) {
			continue
		}
		val, ok := data[f.Column]
		if !ok {
			continue
		}
		b = b.Set(f.Column, val)
	}

	b = b.
		Where(query.NewCondition(r.meta.PKField.Column+" = $1", id)).
		Returning("*")

	if r.meta.SoftDelete {
		b = b.Where(query.NewCondition("deleted_at IS NULL"))
	}
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return nil, err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}

	sql, args, err := b.ToSQL()
	if err != nil {
		return nil, fmt.Errorf("crud: update %s: %w", r.meta.TableName, err)
	}

	rows, err := r.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("crud: update %s: %w", r.meta.TableName, err)
	}

	results, err := scanToMaps(rows)
	if err != nil {
		return nil, err
	}
	if len(results) == 0 {
		return nil, fmt.Errorf("crud: update %s %v: %w", r.meta.TableName, id, ErrNotFound)
	}
	return results[0], nil
}

// Delete soft-deletes the row if the table has a soft-delete field, otherwise
// performs a hard DELETE. Returns ErrNotFound when no row is affected.
func (r *Repository) Delete(ctx context.Context, id any) error {
	if r.meta.SoftDelete {
		return r.softDelete(ctx, id)
	}
	return r.hardDelete(ctx, id)
}

// Restore clears deleted_at for a soft-deleted row. Returns ErrNotFound when
// no row matches id. Panics if the table does not support soft delete (callers
// must guard with meta.SoftDelete before calling).
func (r *Repository) Restore(ctx context.Context, id any) (map[string]any, error) {
	b := query.Update[struct{}](r.meta.StructMeta).
		Set("deleted_at", nil).
		Set("updated_at", time.Now()).
		Where(query.NewCondition(r.meta.PKField.Column+" = $1", id)).
		Returning("*")
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return nil, err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}

	sql, args, err := b.ToSQL()
	if err != nil {
		return nil, fmt.Errorf("crud: restore %s: %w", r.meta.TableName, err)
	}

	rows, err := r.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("crud: restore %s: %w", r.meta.TableName, err)
	}

	results, err := scanToMaps(rows)
	if err != nil {
		return nil, err
	}
	if len(results) == 0 {
		return nil, fmt.Errorf("crud: restore %s %v: %w", r.meta.TableName, id, ErrNotFound)
	}
	return results[0], nil
}

// ── internals ─────────────────────────────────────────────────────────────────

func (r *Repository) softDelete(ctx context.Context, id any) error {
	b := query.Update[struct{}](r.meta.StructMeta).
		Set("deleted_at", time.Now()).
		Set("updated_at", time.Now()).
		Where(query.NewCondition(r.meta.PKField.Column+" = $1", id)).
		Where(query.NewCondition("deleted_at IS NULL"))
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}

	sql, args, err := b.ToSQL()
	if err != nil {
		return fmt.Errorf("crud: delete %s: %w", r.meta.TableName, err)
	}

	tag, err := r.db.Exec(ctx, sql, args...)
	if err != nil {
		return fmt.Errorf("crud: delete %s: %w", r.meta.TableName, err)
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("crud: delete %s %v: %w", r.meta.TableName, id, ErrNotFound)
	}
	return nil
}

func (r *Repository) hardDelete(ctx context.Context, id any) error {
	b := query.Delete[struct{}](r.meta.StructMeta).
		Where(query.NewCondition(r.meta.PKField.Column+" = $1", id))
	scope, err := r.scopeConditions(ctx)
	if err != nil {
		return err
	}
	for _, cond := range scope {
		b = b.Where(cond)
	}

	sql, args, err := b.ToSQL()
	if err != nil {
		return fmt.Errorf("crud: delete %s: %w", r.meta.TableName, err)
	}

	tag, err := r.db.Exec(ctx, sql, args...)
	if err != nil {
		return fmt.Errorf("crud: delete %s: %w", r.meta.TableName, err)
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("crud: delete %s %v: %w", r.meta.TableName, id, ErrNotFound)
	}
	return nil
}

// isGenerated reports whether col is a Postgres generated column, which
// rejects any explicit write.
func (r *Repository) isGenerated(col string) bool {
	i := r.meta.StructMeta.ColumnIndex(col)
	return i >= 0 && r.meta.StructMeta.Fields[i].Generated
}

// orderedData iterates meta.Fields in order and returns aligned cols/vals slices
// for only the columns present in data. Deterministic ordering ensures stable SQL.
func (r *Repository) orderedData(data map[string]any) ([]string, []any) {
	cols := make([]string, 0, len(data))
	vals := make([]any, 0, len(data))
	for _, f := range r.meta.Fields {
		if r.isGenerated(f.Column) {
			continue
		}
		if val, ok := data[f.Column]; ok {
			cols = append(cols, f.Column)
			vals = append(vals, val)
		}
	}
	return cols, vals
}

// scanToMaps reads all rows from pgx.Rows into []map[string]any, keyed by
// column name. [16]byte values (pgx-native UUID representation) are converted
// to uuid.UUID so they marshal as "xxxxxxxx-xxxx-…" strings in JSON.
func scanToMaps(rows pgx.Rows) ([]map[string]any, error) {
	defer rows.Close()

	descs := rows.FieldDescriptions()
	var out []map[string]any

	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			return nil, fmt.Errorf("crud: scan row: %w", err)
		}
		m := make(map[string]any, len(descs))
		for i, d := range descs {
			m[string(d.Name)] = normalizeValue(vals[i])
		}
		out = append(out, m)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("crud: scan rows: %w", err)
	}
	return out, nil
}

// normalizeValue converts pgx-native types to JSON-friendly Go types.
func normalizeValue(v any) any {
	if arr, ok := v.([16]byte); ok {
		return uuid.UUID(arr)
	}
	return v
}
