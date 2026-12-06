// Package migrator brings a database up to an EERP release's schema, either with
// the modules compiled into this binary (InProcess) or by booting a past release
// built from its git tag (Release).
package migrator

import (
	"context"
	"fmt"
	"os"

	"core/internal/common"
	"core/internal/dbmanage"
	"core/internal/types"
	"core/internal/version"
	_ "core/modules/all"
	"core/orm"

	"github.com/bytecodealliance/wasmtime-go/v50"
)

// InProcess migrates with this build's own modules.
type InProcess struct{ Cfg *types.Config }

func (m InProcess) Migrate(ctx context.Context, db string) error { return Provision(ctx, m.Cfg, db) }
func (InProcess) Version() string                                { return version.Version }

// CheckModuleRoots fails fast when a module_root is missing: the module detector
// reads every module.json under them, so a container path (/app/modules) copied
// from a Docker config breaks the migration only after the restore.
func CheckModuleRoots(cfg *types.Config) error {
	for _, root := range cfg.ModuleRoot {
		if st, err := os.Stat(root); err != nil || !st.IsDir() {
			return fmt.Errorf("module_root %s is not a directory on this machine: point it at an EERP checkout's core/modules", root)
		}
	}
	return nil
}

// Provision runs today's boot migration (all modules + default admin) on dbName,
// the same wiring as internal/app.Build.
func Provision(ctx context.Context, cfg *types.Config, dbName string) error {
	c := *cfg
	c.DbName = dbName
	app, err := orm.New(c.PoolConfig(c.DSN()), common.Logger)
	if err != nil {
		return fmt.Errorf("open %s: %w", dbName, err)
	}
	defer app.Close()
	engine := wasmtime.NewEngine()
	linker := wasmtime.NewLinker(engine)
	if err := linker.DefineWasi(); err != nil {
		return fmt.Errorf("define WASI: %w", err)
	}
	if err := linker.FuncWrap("host", "log", func(ptr int32, len int32) {}); err != nil {
		return fmt.Errorf("wrap host log: %w", err)
	}
	p := dbmanage.Provisioner{Engine: engine, Linker: linker, ModuleRoots: c.ModuleRoot, Environment: "production"}
	return p.Provision(ctx, app.DB, nil)
}
