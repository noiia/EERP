package cron

import (
	"context"
	"fmt"

	"core/internal/cron"
	"core/internal/module"
	"core/orm"
)

func init() {
	module.RegisterGoModule(&cronModule{})
}

type cronModule struct{}

func (m *cronModule) Name() string { return "cron" }

// Register puts cron and cron_history on the GENERIC CRUD surface (no
// WithExcluded) — that's what gives them List/Kanban/Calendar/Graph for free
// through the standard view engine (docs/adr/ADR-016-cron-scheduler.md).
// cron_build (a code cron's compiled WASM) stays off it: megabytes of bytes
// nobody lists, read only by the scheduler.
func (m *cronModule) Register() error {
	if err := orm.Register[cron.Cron](orm.WithReadOnlyFields("build_status", "build_output", "built_at")); err != nil {
		return err
	}
	if err := orm.Register[cron.CronHistory](); err != nil {
		return err
	}
	return orm.Register[cron.CronBuild](orm.WithExcluded())
}

// Migrate backfills the columns added for code crons (rows from before them
// are built-in action crons with no build) and keeps one live build per cron.
func (m *cronModule) Migrate(ctx context.Context, db *orm.DB) error {
	for _, stmt := range []string{
		`UPDATE cron SET kind = 'action' WHERE kind IS NULL OR kind = ''`,
		`UPDATE cron SET build_status = 'none' WHERE build_status IS NULL OR build_status = ''`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_cron_build_cron ON cron_build (tenant_id, cron_id) WHERE deleted_at IS NULL`,
	} {
		if _, err := db.Exec(ctx, stmt); err != nil {
			return fmt.Errorf("cron: migrate: %w", err)
		}
	}
	return nil
}
