// Package upgrade is the tool's use case: restore an old extract into a scratch
// database, migrate it, prove the result matches a freshly provisioned database
// of the target release, and write the upgraded extract.
package upgrade

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"core/internal/common"
	"core/tools/eerp-upgrade/internal/bundle"
	"core/tools/eerp-upgrade/internal/domain"

	"go.uber.org/zap"
)

// Migrator brings a database up to Version()'s schema.
type Migrator interface {
	Migrate(ctx context.Context, db string) error
	Version() string
}

// Server is the database server the upgrade uses as scratch space.
type Server interface {
	CreateTemp(ctx context.Context, kind string) (string, error)
	DropTemp(ctx context.Context, name string) error
	Restore(ctx context.Context, db, dumpPath string) error
	Dump(ctx context.Context, db string, w io.Writer) error
	Schema(ctx context.Context, db string) (domain.Schema, error)
	RunSteps(ctx context.Context, db string, steps []domain.Step) error
}

// Upgrader wires the use case to its adapters.
type Upgrader struct {
	Server   Server
	Migrator Migrator
	Steps    []domain.Step
}

// Preflight checks, without touching any database, that in can be upgraded to target.
func Preflight(in, target string) error {
	b, err := bundle.Open(in)
	if err != nil {
		return err
	}
	defer b.Close()
	return domain.CheckRange(b.Version, domain.Normalize(target))
}

// Run upgrades the extract at in into out. Scratch databases are dropped
// whatever the outcome; out is written only when the schema verification passes.
func (u Upgrader) Run(ctx context.Context, in, out string) (rep domain.Report, err error) {
	start := time.Now()
	target := domain.Normalize(u.Migrator.Version())
	rep = domain.Report{In: in, Out: out, Target: target}
	defer func() { rep.Duration = time.Since(start) }()

	src, err := bundle.Open(in)
	if err != nil {
		return rep, err
	}
	defer src.Close()
	rep.Source = src.Version
	if err := domain.CheckRange(src.Version, target); err != nil {
		return rep, err
	}

	scratch := &scratch{server: u.Server}
	defer scratch.dropAll(ctx)

	upgraded, err := u.restoreAndMigrate(ctx, scratch, src, target)
	if err != nil {
		return rep, err
	}
	if rep.Diff, err = u.verify(ctx, scratch, upgraded); err != nil {
		return rep, err
	}
	if rep.Diff.Failed() {
		rep.Duration = time.Since(start)
		return rep, fmt.Errorf("upgraded schema differs from a fresh %s database:\n%s", target, rep)
	}
	rep.S3Objects, err = bundle.Write(ctx, out, src, target, func(w io.Writer) error {
		return u.Server.Dump(ctx, upgraded, w)
	})
	return rep, err
}

// restoreAndMigrate restores src's dump into a scratch database and runs pre
// steps, the migration, then post steps on it. It returns the database's name.
func (u Upgrader) restoreAndMigrate(ctx context.Context, s *scratch, src *bundle.Input, target string) (string, error) {
	work, err := os.MkdirTemp("", "eerp-upgrade-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(work)
	dumpPath := filepath.Join(work, "in.dump")
	if err := src.ExtractDump(dumpPath); err != nil {
		return "", err
	}
	db, err := s.create(ctx, "tmp")
	if err != nil {
		return "", err
	}
	if err := u.Server.Restore(ctx, db, dumpPath); err != nil {
		return "", fmt.Errorf("restore input: %w", err)
	}
	if err := u.Server.RunSteps(ctx, db, domain.SelectSteps(u.Steps, target, true)); err != nil {
		return "", err
	}
	if err := u.Migrator.Migrate(ctx, db); err != nil {
		return "", fmt.Errorf("migrate: %w", err)
	}
	if err := u.Server.RunSteps(ctx, db, domain.SelectSteps(u.Steps, target, false)); err != nil {
		return "", err
	}
	return db, nil
}

// verify provisions a fresh reference database with the same migrator and
// diffs the upgraded database's schema against it.
func (u Upgrader) verify(ctx context.Context, s *scratch, upgraded string) (domain.Diff, error) {
	ref, err := s.create(ctx, "ref")
	if err != nil {
		return domain.Diff{}, err
	}
	if err := u.Migrator.Migrate(ctx, ref); err != nil {
		return domain.Diff{}, fmt.Errorf("migrate reference: %w", err)
	}
	want, err := u.Server.Schema(ctx, ref)
	if err != nil {
		return domain.Diff{}, err
	}
	got, err := u.Server.Schema(ctx, upgraded)
	if err != nil {
		return domain.Diff{}, err
	}
	return domain.DiffSchemas(want, got), nil
}

// scratch tracks the temporary databases a run created, to drop them all at the end.
type scratch struct {
	server  Server
	created []string
}

func (s *scratch) create(ctx context.Context, kind string) (string, error) {
	name, err := s.server.CreateTemp(ctx, kind)
	if err != nil {
		return "", err
	}
	s.created = append(s.created, name)
	return name, nil
}

func (s *scratch) dropAll(ctx context.Context) {
	ctx = context.WithoutCancel(ctx) // Ctrl-C must still clean up
	for _, name := range s.created {
		if err := s.server.DropTemp(ctx, name); err != nil {
			common.Logger.Warn("drop temp database", zap.String("db", name), zap.Error(err))
		}
	}
}
