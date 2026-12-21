// Package reportarchive registers report_archive, the table of issued PDFs
// kept as they were output (internal/reports.PersistedReports). Its rows can
// never be updated or deleted — a database trigger refuses both — and every
// extract and automated backup carries their objects.
package reportarchive

import (
	"context"
	"fmt"

	"core/internal/module"
	"core/internal/reports"
	"core/orm"
)

func init() {
	module.RegisterGoModule(&reportArchiveModule{})
}

type reportArchiveModule struct{}

func (m *reportArchiveModule) Name() string { return "reportarchive" }

// Register keeps the table off the generic CRUD surface: the generic API
// would hand out object keys and offer updates and deletes.
func (m *reportArchiveModule) Register() error {
	return orm.Register[reports.ReportArchive](
		orm.WithTableName("report_archive"),
		orm.WithExcluded(),
	)
}

// Migrate makes the table append-only.
func (m *reportArchiveModule) Migrate(ctx context.Context, db *orm.DB) error {
	for _, ddl := range []string{
		`CREATE OR REPLACE FUNCTION report_archive_immutable() RETURNS trigger LANGUAGE plpgsql AS $f$
			BEGIN RAISE EXCEPTION 'report_archive: immutable'; END $f$`,
		`DO $$ BEGIN
			IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_report_archive_immutable'
				AND tgrelid = 'report_archive'::regclass) THEN
				CREATE TRIGGER trg_report_archive_immutable BEFORE UPDATE OR DELETE ON report_archive
					FOR EACH ROW EXECUTE FUNCTION report_archive_immutable();
			END IF;
		END $$`,
	} {
		if _, err := db.Exec(ctx, ddl); err != nil {
			return fmt.Errorf("reportarchive: migrate: %w", err)
		}
	}
	return nil
}
