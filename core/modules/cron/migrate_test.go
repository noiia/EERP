package cron

import (
	"context"
	"testing"

	"core/internal/testdb"
	_ "core/modules/auth"
	_ "core/modules/chatter"
	_ "core/modules/notify"

	"github.com/google/uuid"
)

// TestMigrate_CodeCronSchema: the new cron columns exist with their
// backfilled defaults, and cron_build holds at most one live row per cron.
func TestMigrate_CodeCronSchema(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "chatter", "notify", "cron")
	ctx := context.Background()
	db := app.DB
	tenant := uuid.New()
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM cron_build WHERE tenant_id = $1`, tenant)
		_, _ = db.Exec(ctx, `DELETE FROM cron WHERE tenant_id = $1`, tenant)
	})

	var id uuid.UUID
	if err := db.QueryRow(ctx, `INSERT INTO cron (tenant_id, name, action_id, action_code, status, history_retention_years)
		VALUES ($1, 'legacy', 'x', '', 'deactivated', 1) RETURNING id`, tenant).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if err := (&cronModule{}).Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var kind, build string
	if err := db.QueryRow(ctx, `SELECT kind, build_status FROM cron WHERE id = $1`, id).Scan(&kind, &build); err != nil {
		t.Fatal(err)
	}
	if kind != "action" || build != "none" {
		t.Errorf("backfill: kind=%q build_status=%q, want action/none", kind, build)
	}

	insert := `INSERT INTO cron_build (tenant_id, cron_id, source_hash, wasm, size) VALUES ($1, $2, 'h', '\x00'::bytea, 1)`
	if _, err := db.Exec(ctx, insert, tenant, id); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, insert, tenant, id); err == nil {
		t.Error("a second live cron_build row for one cron was accepted")
	}
}
