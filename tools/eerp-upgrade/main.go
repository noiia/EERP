// Command eerp-upgrade upgrades a /database/management extract zip from an
// older EERP release to the current one, writing a new zip.
//
// This file is the composition root: it parses flags, reads the config and
// wires the use case (internal/upgrade) to its adapters (internal/postgres,
// internal/migrator, internal/steps). See README.md.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"core/internal/common"
	"core/internal/types"
	"core/internal/version"
	"core/tools/eerp-upgrade/internal/domain"
	"core/tools/eerp-upgrade/internal/migrator"
	"core/tools/eerp-upgrade/internal/postgres"
	"core/tools/eerp-upgrade/internal/steps"
	"core/tools/eerp-upgrade/internal/upgrade"

	"go.uber.org/zap"
)

type args struct {
	ConfigPath, In, Out, To string
	Force, Debug            bool
}

func parseArgs(argv []string) (args, error) {
	var a args
	fs := flag.NewFlagSet("eerp-upgrade", flag.ContinueOnError)
	fs.StringVar(&a.ConfigPath, "config", "", "eerp-config.json path (database server to use as scratch)")
	fs.StringVar(&a.In, "in", "", "extract zip to upgrade")
	fs.StringVar(&a.Out, "out", "", "upgraded zip to write")
	fs.StringVar(&a.To, "to", version.Version, "target EERP version (default: this build's)")
	fs.BoolVar(&a.Force, "force", false, "overwrite -out if it exists")
	fs.BoolVar(&a.Debug, "debug", false, "debug logging")
	return a, fs.Parse(argv)
}

func validateArgs(a args) error {
	if a.ConfigPath == "" || a.In == "" || a.Out == "" {
		return errors.New("-config, -in and -out are required")
	}
	if _, err := os.Stat(a.In); err != nil {
		return fmt.Errorf("-in: %w", err)
	}
	if st, err := os.Stat(filepath.Dir(a.Out)); err != nil || !st.IsDir() {
		return fmt.Errorf("-out: directory %s does not exist", filepath.Dir(a.Out))
	}
	if a.In == a.Out {
		return errors.New("-out must differ from -in")
	}
	if _, err := os.Stat(a.Out); err == nil && !a.Force {
		return fmt.Errorf("%s exists (use -force to overwrite)", a.Out)
	}
	return nil
}

func main() {
	os.Exit(cli(os.Args[1:]))
}

func cli(argv []string) int {
	a, err := parseArgs(argv)
	if err == nil {
		err = validateArgs(a)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "eerp-upgrade:", err)
		return 2
	}
	if err := common.InitLogger(a.Debug); err != nil {
		fmt.Fprintln(os.Stderr, "eerp-upgrade: logger:", err)
		return 1
	}
	cfg, err := common.DecodeJSON[*types.Config](a.ConfigPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "eerp-upgrade: read config:", err)
		return 1
	}
	cfg.ResolvePaths(filepath.Dir(a.ConfigPath))

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	rep, err := run(ctx, cfg, a)
	if err != nil {
		fmt.Fprintln(os.Stderr, "eerp-upgrade:", err)
		return 1
	}
	fmt.Println(rep)
	return 0
}

// run checks the environment, picks the migrator and runs the upgrade.
func run(ctx context.Context, cfg *types.Config, a args) (domain.Report, error) {
	server := postgres.New(cfg)
	if err := server.Check(ctx); err != nil {
		return domain.Report{}, err
	}
	m, closeMigrator, err := newMigrator(ctx, cfg, a)
	if err != nil {
		return domain.Report{}, err
	}
	defer closeMigrator()
	u := upgrade.Upgrader{Server: server, Migrator: m, Steps: steps.All}
	return u.Run(ctx, a.In, a.Out)
}

// newMigrator returns the in-process migrator when -to is this build's version,
// else builds the -to release from its git tag (slow: checked first).
func newMigrator(ctx context.Context, cfg *types.Config, a args) (upgrade.Migrator, func(), error) {
	if a.To == "" || domain.Normalize(a.To) == domain.Normalize(version.Version) {
		return migrator.InProcess{Cfg: cfg}, func() {}, migrator.CheckModuleRoots(cfg)
	}
	// Fail fast on a bad input before the slow build.
	if err := upgrade.Preflight(a.In, a.To); err != nil {
		return nil, nil, err
	}
	r, err := migrator.PrepareRelease(ctx, a.ConfigPath, a.To)
	if err != nil {
		return nil, nil, err
	}
	return r, func() {
		if err := r.Close(); err != nil {
			common.Logger.Warn("remove release worktree", zap.Error(err))
		}
	}, nil
}
