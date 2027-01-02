package accounting

import (
	"context"
	"strings"
	"testing"

	"core/internal/testdb"
	_ "core/modules/auth"
	_ "core/modules/chatter"
	_ "core/modules/company"
	_ "core/modules/contact"
	_ "core/modules/mail"
	_ "core/modules/settings"
	_ "core/modules/warehouse"
)

// Migrate must leave a unique index on (tenant_id, company_id, kind, year)
// even though boot's ensureTable creates account_sequence with an `id`
// primary key first, making the CREATE TABLE a no-op. The index backs the
// ON CONFLICT upsert used to allocate sequence numbers.
func TestMigrateSetsAccountMoveDefaults(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "contact", "mail", "chatter", "warehouse", "accounting")

	want := map[string]string{
		"state": "'draft'::text", "payment_state": "'not_paid'::text",
		"number": "''::text", "is_sent": "false",
		"amount_untaxed": "0", "amount_tax": "0", "amount_total": "0",
		"amount_paid": "0", "amount_residual": "0",
	}
	for column, def := range want {
		var got string
		err := app.DB.QueryRow(context.Background(), `
			SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attrdef d
			JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
			WHERE a.attrelid = 'account_move'::regclass AND a.attname = $1`, column).Scan(&got)
		if err != nil {
			t.Errorf("default for account_move.%s: %v", column, err)
			continue
		}
		if got != def {
			t.Errorf("default for account_move.%s = %q, want %q", column, got, def)
		}
	}
}

func TestMigrateCreatesAccountSequenceUniqueIndex(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "contact", "mail", "chatter", "warehouse", "accounting")

	var indexdef string
	err := app.DB.QueryRow(context.Background(), `
		SELECT indexdef FROM pg_indexes
		WHERE tablename = 'account_sequence' AND indexname = 'idx_account_sequence_unique'`).Scan(&indexdef)
	if err != nil {
		t.Fatalf("idx_account_sequence_unique not found: %v", err)
	}
	if !strings.HasPrefix(indexdef, "CREATE UNIQUE INDEX") {
		t.Errorf("index is not unique: %s", indexdef)
	}
	for _, column := range []string{"tenant_id", "company_id", "kind", "year"} {
		if !strings.Contains(indexdef, column) {
			t.Errorf("indexdef %q does not cover %s", indexdef, column)
		}
	}
}
