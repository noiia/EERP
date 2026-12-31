package pos

import (
	"context"
	"errors"
	"strings"
	"testing"

	"core/internal/testdb"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	_ "core/modules/accounting"
	_ "core/modules/auth"
	_ "core/modules/company"
	_ "core/modules/pictures"
	_ "core/modules/sale"
	_ "core/modules/settings"
	_ "core/modules/warehouse"
)

var allTables = []string{"pos_market", "pos_market_secret", "pos_device", "pos_session", "pos_ticket",
	"pos_ticket_line", "pos_ticket_payment", "pos_event", "pos_closure", "pos_card_payment"}

func setup(t *testing.T) (*orm.App, uuid.UUID) {
	t.Helper()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse", "accounting", "sale", "pictures", "pos")
	tenant := uuid.New()
	// The immutability trigger blocks DELETE; replica role is the documented
	// maintenance path that skips it.
	t.Cleanup(func() {
		_ = orm.Transact(context.Background(), app.DB, func(tx *orm.Tx) error {
			ctx := context.Background()
			if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
				return err
			}
			for _, tbl := range allTables {
				if _, err := tx.Exec(ctx, `DELETE FROM `+tbl+` WHERE tenant_id = $1`, tenant); err != nil {
					return err
				}
			}
			return nil
		})
	})
	return app, tenant
}

func TestMigrate_CreatesTables(t *testing.T) {
	app, _ := setup(t)
	for _, tbl := range allTables {
		var ok bool
		if err := app.DB.QueryRow(context.Background(), `SELECT to_regclass($1) IS NOT NULL`, tbl).Scan(&ok); err != nil || !ok {
			t.Errorf("table %s missing (err %v)", tbl, err)
		}
	}
	var col bool
	if err := app.DB.QueryRow(context.Background(),
		`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'product' AND column_name = 'pos_hidden')`).Scan(&col); err != nil || !col {
		t.Errorf("product.pos_hidden missing (err %v)", err)
	}
}

// insert stores one row in table for the tenant and returns its id.
func insert(t *testing.T, app *orm.App, tenant uuid.UUID, table string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	dev := uuid.New()
	var sql string
	switch table {
	case "pos_ticket":
		sql = `INSERT INTO pos_ticket (id, tenant_id, device_id, session_id, market_id, number, ref, kind, issued_at) VALUES ($1,$2,$3,$3,$3,1,'T01-000001','sale',now())`
	case "pos_ticket_line":
		sql = `INSERT INTO pos_ticket_line (id, tenant_id, ticket_id, product_id, name) VALUES ($1,$2,$3,$3,'x')`
	case "pos_ticket_payment":
		sql = `INSERT INTO pos_ticket_payment (id, tenant_id, ticket_id, method) VALUES ($1,$2,$3,'cash')`
	case "pos_event":
		sql = `INSERT INTO pos_event (id, tenant_id, device_id, seq, kind, at) VALUES ($1,$2,$3,1,'k',now())`
	case "pos_closure":
		sql = `INSERT INTO pos_closure (id, tenant_id, device_id, kind, period) VALUES ($1,$2,$3,'month','2026-11')`
	default:
		t.Fatalf("no insert for %s", table)
	}
	if _, err := app.DB.Exec(context.Background(), sql, id, tenant, dev); err != nil {
		t.Fatalf("insert %s: %v", table, err)
	}
	return id
}

func sqlState(err error) (string, string) {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe.Code, pe.Message
	}
	return "", ""
}

func TestImmutable_RefusesUpdateAndDelete(t *testing.T) {
	app, tenant := setup(t)
	for _, tbl := range ImmutableTables {
		t.Run(tbl, func(t *testing.T) {
			id := insert(t, app, tenant, tbl)
			for _, stmt := range []string{`UPDATE ` + tbl + ` SET updated_at = now() WHERE id = $1`, `DELETE FROM ` + tbl + ` WHERE id = $1`} {
				_, err := app.DB.Exec(context.Background(), stmt, id)
				code, msg := sqlState(err)
				if code != "P0001" || !strings.Contains(msg, "pos: immutable") {
					t.Errorf("%s: want P0001 pos: immutable, got %q %q (%v)", stmt, code, msg, err)
				}
			}
		})
	}
}

func TestUniqueTicketNumber(t *testing.T) {
	app, tenant := setup(t)
	ctx := context.Background()
	dev := uuid.New()
	cases := []struct{ name, sql string }{
		{"ticket", `INSERT INTO pos_ticket (tenant_id, device_id, session_id, market_id, number, ref, kind, issued_at) VALUES ($1,$2,$2,$2,1,'T01-000001','sale',now())`},
		{"event", `INSERT INTO pos_event (tenant_id, device_id, seq, kind, at) VALUES ($1,$2,1,'k',now())`},
		{"device", `INSERT INTO pos_device (tenant_id, code, name) VALUES ($1,'T01',$2::text)`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if _, err := app.DB.Exec(ctx, c.sql, tenant, dev); err != nil {
				t.Fatalf("first insert: %v", err)
			}
			_, err := app.DB.Exec(ctx, c.sql, tenant, dev)
			if code, _ := sqlState(err); code != "23505" {
				t.Errorf("second insert: want 23505, got %q (%v)", code, err)
			}
		})
	}
}
