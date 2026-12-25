package module

import (
	"context"

	"core/orm"
)

// GoModuleCount exposes the internal goModules slice length for white-box tests.
func GoModuleCount() int {
	goMu.Lock()
	defer goMu.Unlock()
	return len(goModules)
}

// RegisterSchemaOnly calls m.Register() for every enlisted Go module
// without touching the DB. Used in unit tests to verify schema registration
// without a live Postgres connection.
func RegisterSchemaOnly() []error {
	goMu.Lock()
	mods := make([]GoModule, len(goModules))
	copy(mods, goModules)
	goMu.Unlock()

	var errs []error
	for _, m := range mods {
		if err := m.Register(); err != nil {
			errs = append(errs, err)
		}
	}
	return errs
}

// LoadGoModule exposes loadGoModule so a test can drive one Boot()'s module
// sequence (a shared ensured map) against a real database.
func LoadGoModule(ctx context.Context, db *orm.DB, m GoModule, ensured map[string]int) ([]string, error) {
	return loadGoModule(ctx, db, m, ensured)
}

// OrderGoModules exposes orderGoModules for the boot-order test.
var OrderGoModules = orderGoModules

// BootstrapStateTable exposes bootstrapStateTable to the external tests.
var BootstrapStateTable = bootstrapStateTable

// BootstrapPurgeTables exposes bootstrapPurgeTables to the external tests.
var BootstrapPurgeTables = bootstrapPurgeTables

// WithModuleLock exposes withModuleLock to the external tests.
var WithModuleLock = withModuleLock

// RunOne exposes one purge's execution, to drive a row that vanished after selection.
var RunOne = (*PurgeService).runOne

// SetGate sets name's in-memory gate only, the state a boot from module.json
// files can leave (a module active over an inactive dependency), which
// SetActive never produces.
func SetGate(r *Registry, name string, active bool) {
	r.mu.Lock()
	r.active[name] = active
	r.mu.Unlock()
}

// The operation log's table, writer and reader, for its database test.
var (
	BootstrapOperationLogTable = bootstrapOperationLogTable
	InsertOpLog                = func(ctx context.Context, r *OpLogRepository, e ModuleOperationLog) error { return r.insert(ctx, e) }
	OpLogsForModule            = func(ctx context.Context, r *OpLogRepository, name string, limit int) ([]ModuleOperationLog, error) {
		return r.forModule(ctx, name, limit)
	}
)
