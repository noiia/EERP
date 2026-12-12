package module

import (
	"context"
	"core/internal/httperr"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"

	"core/internal/common"
	"core/internal/types"
	"core/orm"

	"github.com/bytecodealliance/wasmtime-go/v50"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

// Registry is the runtime module-lifecycle authority behind live
// activate/deactivate/reload (docs/adr/ADR-008 — supersedes Decision 1's
// "file-write + restart" design). Unlike the one-shot LoadModules/
// LoadGoModules that used to run once at boot, Registry stays alive for the
// life of the process:
//
//   - Boot loads EVERY discovered module (WASM and Go, active or not) —
//     "active" is no longer a load-time gate, it's a live, in-memory
//     request-time gate (IsTableActive / ActiveGateMiddleware). This is what
//     lets SetActive flip a module on/off with zero restart: the module was
//     already loaded, only its visibility changes.
//   - Each WASM module gets its OWN wasmtime.Store (the old code shared one
//     Store for every module) so Reload can drop just that module's Store and
//     let wasmtime's Go finalizer reclaim its memory, without disturbing any
//     other module sharing the same Engine.
//   - tableOwner attributes each table to the module whose Register() (Go) or
//     migration (WASM) FIRST created it — an extension merely adding columns
//     to another module's table (crminheritdemo → crm) never claims
//     ownership, so gating stays at the granularity the request-time
//     middleware can actually enforce: a whole table's routes, not a column.
type Registry struct {
	engine      *wasmtime.Engine
	linker      *wasmtime.Linker
	db          *orm.DB
	moduleRoots []string
	manager     *Manager
	opLogs      *OpLogRepository
	states      *stateStore

	mu         sync.RWMutex
	active     map[string]bool     // module name -> active
	modType    map[string]string   // module name -> module.json "type"
	depends    map[string][]string // module name -> module.json "depends"
	display    map[string]string   // module name -> module.json "display_name"
	tableOwner map[string]string   // table name -> owning module name
	loadedWasm map[string]*loadedWasmModule
}

type loadedWasmModule struct {
	store *wasmtime.Store
	mod   types.Module
}

// newModuleStore builds a fresh per-module Store with its own WasiConfig.
// wasmtime's SetWasi takes ownership of the config it's given, so each Store
// needs its OWN WasiConfig instance — the old shared-Store design got away
// with building one WasiConfig once because there was only ever one Store.
func newModuleStore(engine *wasmtime.Engine) *wasmtime.Store {
	store := wasmtime.NewStore(engine)
	store.SetWasi(wasmtime.NewWasiConfig())
	return store
}

// NewRegistry wires a Registry over the shared Wasmtime engine/linker, DB,
// and module_root paths — the same inputs main.go used to pass straight to
// LoadModules/LoadGoModules.
func NewRegistry(engine *wasmtime.Engine, linker *wasmtime.Linker, db *orm.DB, moduleRoots []string) *Registry {
	r := &Registry{
		engine:      engine,
		linker:      linker,
		db:          db,
		moduleRoots: moduleRoots,
		opLogs:      NewOpLogRepository(db),
		states:      newStateStore(db),
		active:      map[string]bool{},
		modType:     map[string]string{},
		depends:     map[string][]string{},
		display:     map[string]string{},
		tableOwner:  map[string]string{},
		loadedWasm:  map[string]*loadedWasmModule{},
	}
	r.manager = NewManager(moduleRoots).WithStates(r.States).WithPurges(r.PendingPurges).WithTables(r.OwnedTables).WithLinks(r.Links)
	return r
}

// Manager is the Manager the registry answers with: module.json records with
// their database state, owned tables and linked modules (Links).
func (r *Registry) Manager() *Manager { return r.manager }

// States returns every module's database state, by name.
func (r *Registry) States(ctx context.Context) (map[string]ModuleState, error) {
	return r.states.all(ctx)
}

// ErrPurgePending refuses activating a module whose data purge is scheduled.
var ErrPurgePending = errors.New("module data purge pending")

// syncStates reconciles each module.json with its module_state row and sets
// the live active gate from the row: the database owns `active`, the file wins
// only for a deliberate edit of its own `active` (see reconcile). A file that
// disagrees with the row is rewritten best effort. Runs under the boot lock.
// A module whose state can't be synced is reported and gated by its file's
// `active`; the others still boot.
func (r *Registry) syncStates(ctx context.Context, modules map[string]types.Module) []error {
	var errs []error
	for _, mod := range modules {
		if mod.Name == "" {
			common.Logger.Warn("module state: module.json without a name, skipped", zap.String("path", mod.Path))
			continue
		}
		active, err := r.syncState(ctx, mod)
		if err != nil {
			errs = append(errs, err)
			active = mod.Active
		}
		r.mu.Lock()
		r.active[mod.Name] = active
		r.mu.Unlock()
	}
	return errs
}

// syncState reconciles one module and returns its active flag.
func (r *Registry) syncState(ctx context.Context, mod types.Module) (bool, error) {
	fileBytes, err := os.ReadFile(mod.Path)
	if err != nil {
		return false, fmt.Errorf("module state: read %s: %w", mod.Path, err)
	}
	stored, err := r.states.get(ctx, mod.Name)
	if err != nil {
		return false, err
	}
	next, err := reconcile(stored, fileBytes)
	if err != nil {
		return false, fmt.Errorf("module state: %s: %w", mod.Path, err)
	}
	if stored != nil && stored.ManifestHash != hashManifest(fileBytes) && readSidecar(mod.Path) == hashManifest(fileBytes) {
		// EERP wrote this file (maybe for another database sharing it): not an edit, this database wins.
		next = *stored
		next.ManifestHash = hashManifest(fileBytes)
	}
	next.Name = mod.Name
	// A pending purge outranks the file: the row (not just the gate) stays inactive.
	if pending, err := r.hasPendingPurge(ctx, mod.Name); err != nil {
		return false, err
	} else if pending && next.Active {
		next.Active = false
		msg := "module.json says active but a data purge is pending: kept inactive (roll the purge back to activate)"
		common.Logger.Warn("module state: "+msg, zap.String("module", mod.Name))
		NewOpLogger(r.opLogs, mod.Name, "deactivate").Log("backend", "warn", msg)
	}
	if next.Active != mod.Active {
		if b, err := r.manager.patchStamped(ctx, mod.Name, map[string]any{"active": next.Active}); err != nil {
			common.Logger.Warn("module state: module.json not rewritten", zap.String("module", mod.Name), zap.Error(err))
		} else {
			next.ManifestHash = hashManifest(b) // manifest stays the pre-rewrite file, see setHash
		}
	}
	if err := r.states.upsert(ctx, next); err != nil {
		return false, err
	}
	return next.Active, nil
}

// Boot loads every discovered module — WASM and Go, active or not — and
// records each one's active flag and table ownership. Replaces the old
// main.go pair of module.LoadModules + module.LoadGoModules calls.
func (r *Registry) Boot(ctx context.Context) []error {
	return r.boot(ctx, nil)
}

// BootWithProgress is Boot plus a callback fired after each Go module
// finishes its own ensureTable/ensureColumns/Migrate pass — done and total
// are 1-indexed and total-modules respectively, so a caller can render
// "N of M" or done/total as a percentage. Go modules are effectively the
// entire workload in this codebase today (every currently-shipped module is
// type "go" — core/CLAUDE.md's own module-type bullet), so this covers the
// real cost without needing separate progress plumbing through the WASM
// loader or the trailing index pass too. onProgress may be nil (same as
// calling Boot).
func (r *Registry) BootWithProgress(ctx context.Context, onProgress func(done, total int)) []error {
	return r.boot(ctx, onProgress)
}

// boot holds the schema lock for the whole boot: its DDL must not interleave
// with another process migrating the same database (see schemaLockKey).
func (r *Registry) boot(ctx context.Context, onProgress func(done, total int)) (errs []error) {
	if err := withSchemaLock(ctx, r.db, func() error {
		errs = r.bootLocked(ctx, onProgress)
		return nil
	}); err != nil {
		return []error{err}
	}
	return errs
}

func (r *Registry) bootLocked(ctx context.Context, onProgress func(done, total int)) []error {
	if err := ensureExtensions(ctx, r.db); err != nil {
		return []error{err}
	}
	if err := bootstrapMigrationsTable(ctx, r.db); err != nil {
		return []error{fmt.Errorf("bootstrap module_migrations: %w", err)}
	}
	if err := bootstrapOperationLogTable(ctx, r.db); err != nil {
		return []error{fmt.Errorf("bootstrap module_operation_log: %w", err)}
	}

	if err := bootstrapStateTable(ctx, r.db); err != nil {
		return []error{fmt.Errorf("bootstrap module_state: %w", err)}
	}
	if err := bootstrapPurgeTables(ctx, r.db); err != nil {
		return []error{fmt.Errorf("bootstrap module_purge: %w", err)}
	}

	modules, err := detector(r.moduleRoots)
	if err != nil {
		return []error{err}
	}

	r.mu.Lock()
	for _, mod := range modules {
		r.modType[mod.Name] = mod.Type
		r.depends[mod.Name] = mod.Depends
		r.display[mod.Name] = mod.DisplayName
	}
	r.mu.Unlock()
	var (
		errMu sync.Mutex
		errs  = r.syncStates(ctx, modules)
	)
	addErr := func(err error) {
		errMu.Lock()
		errs = append(errs, err)
		errMu.Unlock()
	}

	// WASM-type modules — loaded regardless of Active (the request-time gate
	// enforces "inactive" now, not load-time skipping), same priority-tiered
	// concurrency the old LoadModules used.
	priorityGroups := make(map[int][]types.Module)
	maxPriority := 0
	for _, mod := range modules {
		if mod.Type == "go" {
			continue
		}
		priorityGroups[mod.Priority] = append(priorityGroups[mod.Priority], mod)
		if mod.Priority > maxPriority {
			maxPriority = mod.Priority
		}
	}
	for p := 0; p <= maxPriority; p++ {
		group, ok := priorityGroups[p]
		if !ok {
			continue
		}
		var wg sync.WaitGroup
		for _, mod := range group {
			wg.Add(1)
			go func(mod types.Module) {
				defer wg.Done()
				store := newModuleStore(r.engine)
				tables, err := loadModule(ctx, r.db, store, r.linker, mod.WasmPath, mod.Name, nil)
				if err != nil {
					addErr(err)
					return
				}
				r.mu.Lock()
				r.loadedWasm[mod.Name] = &loadedWasmModule{store: store, mod: mod}
				for _, t := range tables {
					r.tableOwner[t] = mod.Name
				}
				r.mu.Unlock()
			}(mod)
		}
		wg.Wait()
	}

	// Go-type modules — in module.json `depends` order, registration order otherwise.
	goMu.Lock()
	goMods := orderGoModules(goModules, r.depends)
	goMu.Unlock()
	ensuredThisBoot := map[string]int{}
	for i, m := range goMods {
		newTables, err := loadGoModule(ctx, r.db, m, ensuredThisBoot)
		if err != nil {
			addErr(err)
			if onProgress != nil {
				onProgress(i+1, len(goMods))
			}
			continue
		}
		if len(newTables) > 0 {
			r.mu.Lock()
			for _, t := range newTables {
				r.tableOwner[t] = m.Name()
			}
			r.mu.Unlock()
		}
		if onProgress != nil {
			onProgress(i+1, len(goMods))
		}
	}

	for _, name := range orm.RegisteredTableNames() {
		fields, ok := orm.MigrationFieldsForTable(name)
		if !ok {
			continue
		}
		if err := ensureIndexes(ctx, r.db, name, fields); err != nil {
			addErr(fmt.Errorf("ensure indexes %s: %w", name, err))
		}
	}

	return errs
}

// IsTableActive reports whether table's owning module is currently active.
// A table nothing in tableOwner claims (every core table — users, roles,
// notebook_page, picture, app_settings — none of which are module-owned) is
// never gated.
func (r *Registry) IsTableActive(table string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	owner, owned := r.tableOwner[table]
	if !owned {
		return true
	}
	return r.active[owner]
}

// IsActive reports whether the module named name is loaded and active — for
// a module owning no table (a payment provider), which IsTableActive can't see.
func (r *Registry) IsActive(name string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.active[name]
}

// ActiveGateMiddleware 403s any request to a deactivated module's table.
// Passed as an extra middleware to ormserver.RegisterRoutes in main.go — it
// needs no change to that package's signature (middlewares is already
// variadic) and no import of it either (only echo.MiddlewareFunc).
func (r *Registry) ActiveGateMiddleware() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			table := routeTable(c.Path())
			if table != "" && !r.IsTableActive(table) {
				return httperr.Write(c, http.StatusForbidden, "MODULE_INACTIVE", "This module is currently deactivated.")
			}
			return next(c)
		}
	}
}

// routeTable extracts the table segment from an Echo-matched route pattern
// mounted under /api/v1, e.g. "/api/v1/crm/:id" -> "crm". RegisterSchema
// defaults a table's RoutePrefix to its table name (registry.go), so this is
// a table name whenever the route came from the generic CRUD surface.
func routeTable(routePattern string) string {
	const prefix = "/api/v1/"
	if !strings.HasPrefix(routePattern, prefix) {
		return ""
	}
	rest := strings.TrimPrefix(routePattern, prefix)
	if i := strings.IndexByte(rest, '/'); i >= 0 {
		rest = rest[:i]
	}
	return rest
}

// SetActive flips name's runtime gate and persists it in module_state, the
// authority for `active`. The module.json rewrite that follows is best effort
// (a read-only file only logs a warning): the file is a seed, not the truth.
// Reactivating a module whose data was purged (or a WASM module whose store was
// dropped) reloads it first so its tables come back.
func (r *Registry) SetActive(ctx context.Context, name string, want bool) (out map[string]any, err error) {
	r.mu.RLock()
	_, known := r.active[name]
	r.mu.RUnlock()
	if !known {
		return r.setActive(ctx, name, want)
	}
	if !want {
		return r.deactivate(ctx, name)
	}
	// Activation holds the locks of the module and of everything it depends on,
	// so no purge of any of them can be scheduled or run between the
	// pending-purge checks and the state write. The lock transaction keeps its
	// connection while Reload and the state writes take others from the pool:
	// a pool of one connection would deadlock here.
	//
	// The inactive modules name depends on, transitively, are activated first,
	// each before the modules depending on it: a module running over an
	// inactive dependency fails on its gated routes. Pending purges are checked
	// for all of them before anything changes. The answer is name's record
	// with "activated": the dependencies turned on with it.
	deps := r.dependenciesOf(name)
	err = withModuleLocks(ctx, r.db, append(slices.Clone(deps), name), func(*orm.Tx) error {
		for _, d := range append(slices.Clone(deps), name) {
			if pending, err := r.hasPendingPurge(ctx, d); err != nil {
				return err
			} else if pending && d != name {
				return fmt.Errorf("%w: dependency %s", ErrPurgePending, d)
			} else if pending {
				return ErrPurgePending
			}
		}
		on := []string{}
		leaves := r.leavesFirst(deps)
		for i := len(leaves) - 1; i >= 0; i-- {
			d := leaves[i]
			if r.isKnown(d) && !r.IsActive(d) {
				if _, err := r.setActive(ctx, d, true); err != nil {
					return fmt.Errorf("activate dependency %s: %w", d, err)
				}
				on = append(on, d)
			}
		}
		if out, err = r.setActive(ctx, name, want); err != nil {
			return err
		}
		sort.Strings(on)
		out["activated"] = on
		return nil
	})
	return out, err
}

func (r *Registry) isKnown(name string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, ok := r.active[name]
	return ok
}

// deactivate turns name off together with every active module depending on
// it, transitively — a dependent left running would hit its parent's gated
// routes and tables. Dependents go first, leaves before what they depend on,
// so a failure part way never leaves a module active over an inactive parent.
// The locks of name and of all its dependents are held throughout, so no
// dependent can be activated in between. The answer is name's record with
// "deactivated": the dependents turned off with it.
func (r *Registry) deactivate(ctx context.Context, name string) (out map[string]any, err error) {
	if name == appstoreModuleName {
		return nil, &ValidationError{Message: "the appstore module cannot deactivate itself."}
	}
	dependents := r.dependentsOf(name)
	err = withModuleLocks(ctx, r.db, append(slices.Clone(dependents), name), func(*orm.Tx) error {
		off := []string{}
		for _, d := range r.leavesFirst(dependents) {
			if !r.IsActive(d) {
				continue
			}
			if d == appstoreModuleName {
				return &ValidationError{Message: "the appstore module depends on this module and cannot be deactivated."}
			}
			if _, err := r.setActive(ctx, d, false); err != nil {
				return fmt.Errorf("deactivate dependent %s: %w", d, err)
			}
			off = append(off, d)
		}
		if out, err = r.setActive(ctx, name, false); err != nil {
			return err
		}
		sort.Strings(off)
		out["deactivated"] = off
		return nil
	})
	return out, err
}

// leavesFirst orders modules so each comes before every module it depends
// on: a module's dependency closure strictly contains those of its
// dependencies, so the larger closure goes first.
func (r *Registry) leavesFirst(names []string) []string {
	size := map[string]int{}
	for _, n := range names {
		size[n] = len(r.dependenciesOf(n))
	}
	out := slices.Clone(names)
	slices.SortStableFunc(out, func(a, b string) int { return size[b] - size[a] })
	return out
}

// Links reports, for the App Store, what a state change of name carries
// along: active_dependents (the active modules depending on name,
// transitively — deactivating name turns them off too) and
// inactive_dependencies (the inactive modules name depends on, transitively —
// activating name turns them on too).
func (r *Registry) Links(name string) map[string][]Dependent {
	pick := func(names []string, active bool) []Dependent {
		out := []Dependent{}
		for _, n := range names {
			if r.isKnown(n) && r.IsActive(n) == active {
				r.mu.RLock()
				out = append(out, Dependent{Name: n, DisplayName: r.display[n]})
				r.mu.RUnlock()
			}
		}
		return out
	}
	return map[string][]Dependent{
		"active_dependents":     pick(r.dependentsOf(name), true),
		"inactive_dependencies": pick(r.dependenciesOf(name), false),
	}
}

// Dependent names a module linked to another by depends, for the App Store.
type Dependent struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
}

func (r *Registry) setActive(ctx context.Context, name string, want bool) (map[string]any, error) {
	if !want && name == appstoreModuleName {
		return nil, &ValidationError{Message: "the appstore module cannot deactivate itself."}
	}

	op := "deactivate"
	if want {
		op = "activate"
	}
	opLog := NewOpLogger(r.opLogs, name, op)
	opLog.Log("backend", "info", fmt.Sprintf("%s requested", op))

	r.mu.RLock()
	previous, known := r.active[name]
	modType := r.modType[name]
	_, wasmLoaded := r.loadedWasm[name]
	r.mu.RUnlock()
	if !known {
		return nil, ErrModuleNotFound
	}
	if want {
		pending, err := r.hasPendingPurge(ctx, name)
		if err != nil {
			return nil, err
		}
		if pending {
			return nil, ErrPurgePending
		}
	}
	state, err := r.states.get(ctx, name)
	if err != nil {
		return nil, err
	}

	// Reload first: the gate must not open on routes whose tables don't exist yet.
	purged := state != nil && state.DataPurgedAt != nil
	if want && (purged || (modType != "go" && !wasmLoaded)) {
		if _, err := r.Reload(ctx, name); err != nil {
			opLog.Log("backend", "error", fmt.Sprintf("reload failed, nothing changed: %v", err))
			return nil, err
		}
	}

	setGate := func(v bool) {
		r.mu.Lock()
		r.active[name] = v
		r.mu.Unlock()
	}
	setGate(want)
	if err := r.states.setActive(ctx, name, want); err != nil {
		setGate(previous)
		opLog.Log("backend", "error", fmt.Sprintf("state write failed, rolled back: %v", err))
		return nil, err
	}
	opLog.Log("backend", "info", fmt.Sprintf("runtime gate set to active=%v — live immediately, no restart", want))
	if want && purged {
		if err := r.states.clearPurged(ctx, name); err != nil {
			opLog.Log("backend", "error", fmt.Sprintf("data_purged_at not cleared: %v", err))
			return nil, err
		}
	}
	if !want && modType != "go" {
		r.mu.Lock()
		delete(r.loadedWasm, name) // drop the Store for GC
		r.mu.Unlock()
	}

	if b, err := r.manager.patchStamped(ctx, name, map[string]any{"active": want}); err != nil {
		opLog.Log("backend", "warn", fmt.Sprintf("module.json not updated: %v", err))
	} else {
		if err := r.states.setHash(ctx, name, hashManifest(b)); err != nil {
			opLog.Log("backend", "warn", fmt.Sprintf("manifest hash not stored: %v", err))
		}
		opLog.Log("backend", "info", "module.json updated")
	}
	return r.manager.Get(ctx, name)
}

// Reload re-loads name without a backend restart — the "upgradable directly
// on run" primitive. For a WASM-type module this genuinely re-instantiates
// the (possibly replaced) .wasm binary and re-runs its migration; for a
// Go-type module there is no binary to hot-swap (its code is statically
// compiled into this same process), so Reload only re-validates its schema
// registration and says so in the log — a real code change to a Go module
// still needs a backend rebuild + restart, a Go-language constraint no
// runtime registry can route around.
func (r *Registry) Reload(ctx context.Context, name string) (map[string]any, error) {
	opLog := NewOpLogger(r.opLogs, name, "reload")

	r.mu.RLock()
	modType, known := r.modType[name]
	r.mu.RUnlock()
	if !known {
		return nil, ErrModuleNotFound
	}

	if modType == "go" {
		goMu.Lock()
		var target GoModule
		for _, m := range goModules {
			if m.Name() == name {
				target = m
				break
			}
		}
		goMu.Unlock()
		if target == nil {
			return nil, ErrModuleNotFound
		}
		opLog.Log("backend", "info", "go-type module: re-validating schema registration "+
			"(a code change needs a backend rebuild + restart, not a reload)")
		newTables, err := loadGoModule(ctx, r.db, target, map[string]int{})
		if err != nil {
			opLog.Log("backend", "error", err.Error())
			return nil, err
		}
		if len(newTables) > 0 {
			r.mu.Lock()
			for _, t := range newTables {
				r.tableOwner[t] = name
			}
			r.mu.Unlock()
		}
		opLog.Log("backend", "info", "reload complete")
		return r.manager.Get(ctx, name)
	}

	modules, err := detector(r.moduleRoots)
	if err != nil {
		return nil, err
	}
	var target *types.Module
	for _, m := range modules {
		if m.Name == name {
			mm := m
			target = &mm
			break
		}
	}
	if target == nil {
		return nil, ErrModuleNotFound
	}

	store := newModuleStore(r.engine)
	tables, err := loadModule(ctx, r.db, store, r.linker, target.WasmPath, name, opLog)
	if err != nil {
		opLog.Log("backend", "error", err.Error())
		return nil, err
	}

	r.mu.Lock()
	r.loadedWasm[name] = &loadedWasmModule{store: store, mod: *target}
	for _, t := range tables {
		r.tableOwner[t] = name
	}
	r.mu.Unlock()
	opLog.Log("backend", "info", "reload complete — previous Store dropped for GC")

	return r.manager.Get(ctx, name)
}

// Logs returns name's recent operation log entries, most recent operation
// first (OpLogRepository.forModule already sorts newest-first).
func (r *Registry) Logs(ctx context.Context, name string) ([]ModuleOperationLog, error) {
	return r.opLogs.forModule(ctx, name, 500)
}
