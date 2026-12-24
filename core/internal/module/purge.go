package module

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"time"

	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ModulePurge is one scheduled deletion of an inactive module's data. Like
// ModuleState it is workspace-wide (a purge spans every tenant) and off the
// generic CRUD surface. Tables is the JSON array of table names captured at
// scheduling time, so the later sweep drops exactly what the admin was shown.
type ModulePurge struct {
	ID              uuid.UUID `db:"id,pk" json:"id"`
	CreatedAt       time.Time `db:"created_at" json:"created_at"`
	UpdatedAt       time.Time `db:"updated_at" json:"updated_at"`
	ModuleName      string    `db:"module_name,index" json:"module_name"`
	Tables          string    `db:"tables" json:"-"`
	PurgeAt         time.Time `db:"purge_at" json:"purge_at"`
	RequestedBy     uuid.UUID `db:"requested_by" json:"requested_by"`
	RequestedTenant uuid.UUID `db:"requested_tenant" json:"requested_tenant"`
	Status          string    `db:"status" json:"status"` // pending | done | failed | rolled_back
	Error           string    `db:"error" json:"error"`
}

const (
	purgeTable        = "module_purge"
	purgeSettingTable = "module_purge_setting"
	// defaultDelayDays is the grace period before a scheduled purge runs.
	defaultDelayDays = 30
	// historyLimit bounds the finished purges List returns.
	historyLimit = 50
	// settingID is the fixed id of module_purge_setting's single row.
	settingID = "00000000-0000-0000-0000-000000000001"
)

var purgeFields = []orm.MigrationField{
	{Column: "module_name", SQLType: "TEXT", Index: true},
	{Column: "tables", SQLType: "TEXT"},
	{Column: "purge_at", SQLType: "TIMESTAMPTZ"},
	{Column: "requested_by", SQLType: "UUID", Nullable: true},
	{Column: "requested_tenant", SQLType: "UUID", Nullable: true},
	{Column: "status", SQLType: "TEXT"},
	{Column: "error", SQLType: "TEXT"},
}

// Scheduling and rollback refusals; the handler maps each to a status code.
var (
	ErrModuleActive    = errors.New("module is active")
	ErrDependentActive = errors.New("an active module depends on this module")
	ErrNotPurgeable    = errors.New("module data cannot be purged")
	ErrInvalidDelay    = errors.New("delay must be between 1 and 365 days")
	ErrPurgeNotFound   = errors.New("purge not found")
	ErrPurgeNotPending = errors.New("purge is not pending")
)

// bootstrapPurgeTables creates module_purge (one pending purge per module) and
// module_purge_setting. Runs under the boot schema lock.
func bootstrapPurgeTables(ctx context.Context, db *orm.DB) error {
	for _, t := range []string{purgeTable, purgeSettingTable} {
		if err := ensureTable(ctx, db, t); err != nil {
			return fmt.Errorf("ensure table %s: %w", t, err)
		}
	}
	if err := ensureColumns(ctx, db, purgeTable, purgeFields); err != nil {
		return err
	}
	if err := ensureColumns(ctx, db, purgeSettingTable, []orm.MigrationField{{Column: "delay_days", SQLType: "INT"}}); err != nil {
		return err
	}
	_, err := db.Exec(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS uq_module_purge_pending ON module_purge(module_name) WHERE status = 'pending'`)
	return err
}

// OwnedTables lists the tables name's Register()/migration created, sorted.
func (r *Registry) OwnedTables(name string) []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := []string{}
	for t, owner := range r.tableOwner {
		if owner == name {
			out = append(out, t)
		}
	}
	sort.Strings(out)
	return out
}

// ObjectDeleter removes an S3 object (nil in PurgeService = no object storage).
type ObjectDeleter interface {
	Delete(ctx context.Context, key string) error
}

// PurgeNotifier tells a user how a purge ended.
type PurgeNotifier func(ctx context.Context, tenant, user uuid.UUID, title, body string)

// PurgeService schedules, rolls back and lists module data purges. The sweeper
// that executes them lives next to it.
type PurgeService struct {
	db      *orm.DB
	reg     *Registry
	purges  *orm.Repository[ModulePurge]
	objects ObjectDeleter
	notify  PurgeNotifier
}

// NewPurgeService wires the service; objects and notify may be nil.
func NewPurgeService(db *orm.DB, reg *Registry, objects ObjectDeleter, notify PurgeNotifier) *PurgeService {
	return &PurgeService{db: db, reg: reg, purges: orm.MustRepo[ModulePurge](db), objects: objects, notify: notify}
}

// DelayDays is the workspace's grace period before a scheduled purge runs.
func (s *PurgeService) DelayDays(ctx context.Context) (int, error) {
	var d int
	err := s.db.QueryRow(ctx, `SELECT delay_days FROM module_purge_setting WHERE id = $1`, settingID).Scan(&d)
	if errors.Is(err, pgx.ErrNoRows) {
		return defaultDelayDays, nil
	}
	return d, err
}

// SetDelayDays stores the grace period, 1..365 days.
func (s *PurgeService) SetDelayDays(ctx context.Context, days int) error {
	if days < 1 || days > 365 {
		return ErrInvalidDelay
	}
	// raw upsert: module_purge_setting has no Go model (built by ensureTable/ensureColumns).
	_, err := s.db.Exec(ctx, `INSERT INTO module_purge_setting (id, delay_days) VALUES ($1, $2)
		ON CONFLICT (id) DO UPDATE SET delay_days = EXCLUDED.delay_days, updated_at = now()`, settingID, days)
	return err
}

// Schedule queues name's data for deletion after the configured delay. The
// module must be a purgeable app, inactive, with no active dependent and no
// purge already pending.
func (s *PurgeService) Schedule(ctx context.Context, name string, tenant, user uuid.UUID) (ModulePurge, error) {
	var p ModulePurge
	var tables []string
	// Under the module's lock so a concurrent SetActive(true) can't slip between the checks and the insert.
	err := withModuleLock(ctx, s.db, name, func(tx *orm.Tx) error {
		manifest, err := s.reg.manager.Get(ctx, name)
		if err != nil {
			return err
		}
		if !IsPurgeable(manifest) {
			return ErrNotPurgeable
		}
		if s.reg.IsActive(name) {
			return ErrModuleActive
		}
		if s.reg.hasActiveDependent(name) {
			return ErrDependentActive
		}
		if pending, err := s.reg.hasPendingPurge(ctx, name); err != nil {
			return err
		} else if pending {
			return ErrPurgePending
		}
		days, err := s.DelayDays(ctx)
		if err != nil {
			return err
		}
		tables = s.reg.OwnedTables(name)
		b, _ := json.Marshal(tables)
		p, err = s.purges.WithTx(tx).Create(ctx, ModulePurge{
			ID: uuid.Must(uuid.NewV7()), ModuleName: name, Tables: string(b),
			PurgeAt:     time.Now().Add(time.Duration(days) * 24 * time.Hour),
			RequestedBy: user, RequestedTenant: tenant, Status: "pending",
		})
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" { // pending-unique index
			return ErrPurgePending
		}
		if err != nil {
			return fmt.Errorf("module purge: create: %w", err)
		}
		return nil
	})
	if err != nil {
		return ModulePurge{}, err
	}
	NewOpLogger(s.reg.opLogs, name, "purge").Log("backend", "info",
		fmt.Sprintf("data purge scheduled for %s (%d tables)", p.PurgeAt.Format(time.RFC3339), len(tables)))
	return p, nil
}

// hasActiveDependent reports whether an active module depends on name,
// directly or through other modules (event → sale → warehouse: an active event
// keeps warehouse's data even while sale is inactive).
func (r *Registry) hasActiveDependent(name string) bool {
	for _, d := range r.dependentsOf(name) {
		if r.IsActive(d) {
			return true
		}
	}
	return false
}

// dependentsOf lists every module depending on name, transitively, sorted.
func (r *Registry) dependentsOf(name string) []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return closure(name, func(n string) []string {
		var out []string
		for m, needs := range r.depends {
			if slices.Contains(needs, n) {
				out = append(out, m)
			}
		}
		return out
	})
}

// dependenciesOf lists every module name depends on, transitively, sorted.
func (r *Registry) dependenciesOf(name string) []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return closure(name, func(n string) []string { return r.depends[n] })
}

// closure walks next from start (breadth first, cycle-safe) and returns every
// module reached, start excluded, sorted.
func closure(start string, next func(string) []string) []string {
	seen := map[string]bool{start: true}
	queue := []string{start}
	out := []string{}
	for len(queue) > 0 {
		n := queue[0]
		queue = queue[1:]
		for _, m := range next(n) {
			if !seen[m] {
				seen[m] = true
				out = append(out, m)
				queue = append(queue, m)
			}
		}
	}
	sort.Strings(out)
	return out
}

// withModuleLock runs fn in a transaction holding a per-module advisory lock
// (across processes), serializing a purge's scheduling or execution against
// the module's activation.
func withModuleLock(ctx context.Context, db *orm.DB, name string, fn func(tx *orm.Tx) error) error {
	return withModuleLocks(ctx, db, []string{name}, fn)
}

// withModuleLocks is withModuleLock over several modules. The locks are taken
// in sorted order (so two callers never wait on each other in a cycle) and
// always before the schema lock — never call it while holding that one.
func withModuleLocks(ctx context.Context, db *orm.DB, names []string, fn func(tx *orm.Tx) error) error {
	names = slices.Clone(names)
	sort.Strings(names)
	return orm.Transact(ctx, db, func(tx *orm.Tx) error {
		for _, name := range slices.Compact(names) {
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('eerp.module:' || $1))`, name); err != nil {
				return fmt.Errorf("module lock %s: %w", name, err)
			}
		}
		return fn(tx)
	})
}

// Rollback cancels a pending (or failed) purge; the data is untouched.
func (s *PurgeService) Rollback(ctx context.Context, id uuid.UUID) (ModulePurge, error) {
	n, err := s.purges.UpdateQuery().Set("status", "rolled_back").Set("updated_at", time.Now()).
		Where(orm.Cond("id = $1 AND status IN ('pending','failed')", id)).Exec(ctx, s.db)
	if err != nil {
		return ModulePurge{}, fmt.Errorf("module purge: rollback: %w", err)
	}
	p, err := s.purges.FindByID(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return ModulePurge{}, ErrPurgeNotFound
	}
	if err != nil {
		return ModulePurge{}, fmt.Errorf("module purge: find: %w", err)
	}
	if n == 0 {
		return ModulePurge{}, ErrPurgeNotPending
	}
	NewOpLogger(s.reg.opLogs, p.ModuleName, "purge").Log("backend", "info", "data purge rolled back")
	return p, nil
}

// PurgeView is a purge as the admin screen shows it: the stored row plus the
// requester's email and the tables' estimated rows and on-disk size.
type PurgeView struct {
	ModulePurge
	TableList        []string `json:"tables"` // decoded Tables; shadows it on the wire
	RequestedByEmail string   `json:"requested_by_email"`
	Rows             int64    `json:"rows"`
	SizeBytes        int64    `json:"size_bytes"`
}

// List returns every pending or failed purge, then the newest finished ones.
func (s *PurgeService) List(ctx context.Context) ([]PurgeView, error) {
	meta := s.purges.Meta()
	open, err := orm.Select[ModulePurge](meta).Where(orm.Cond("status IN ('pending','failed')")).
		OrderBy("purge_at").All(ctx, s.db)
	if err != nil {
		return nil, fmt.Errorf("module purge: list: %w", err)
	}
	done, err := orm.Select[ModulePurge](meta).Where(orm.Cond("status NOT IN ('pending','failed')")).
		OrderBy("purge_at DESC").Limit(historyLimit).All(ctx, s.db)
	if err != nil {
		return nil, fmt.Errorf("module purge: list: %w", err)
	}
	out := make([]PurgeView, 0, len(open)+len(done))
	for _, p := range append(open, done...) {
		v := PurgeView{ModulePurge: p, TableList: []string{}}
		_ = json.Unmarshal([]byte(p.Tables), &v.TableList)
		// A vanished user or table is just a blank email or a zero size.
		_ = s.db.QueryRow(ctx, `SELECT email FROM users WHERE id = $1`, p.RequestedBy).Scan(&v.RequestedByEmail)
		for _, t := range v.TableList {
			var rows, size int64
			// reltuples is the planner's estimate (-1 = never analyzed): never count(*), ADR-032.
			err := s.db.QueryRow(ctx, `SELECT greatest(c.reltuples, 0)::bigint, pg_total_relation_size(c.oid)
				FROM pg_class c WHERE c.oid = to_regclass($1)`, t).Scan(&rows, &size)
			if err == nil {
				v.Rows += rows
				v.SizeBytes += size
			}
		}
		out = append(out, v)
	}
	return out, nil
}

// hasPendingPurge reports whether name has a pending data purge.
func (r *Registry) hasPendingPurge(ctx context.Context, name string) (bool, error) {
	var ok bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM module_purge WHERE module_name = $1 AND status = 'pending')`, name).Scan(&ok)
	return ok, err
}

// PendingPurges maps module name to its pending purge, for the App Store overlay.
func (r *Registry) PendingPurges(ctx context.Context) (map[string]ModulePurge, error) {
	rows, err := orm.MustRepo[ModulePurge](r.db).FindAll(ctx, orm.Cond("status = 'pending'"))
	if err != nil {
		return nil, fmt.Errorf("module purge: pending: %w", err)
	}
	out := make(map[string]ModulePurge, len(rows))
	for _, p := range rows {
		out[p.ModuleName] = p
	}
	return out, nil
}
