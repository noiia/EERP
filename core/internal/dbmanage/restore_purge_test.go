package dbmanage

import (
	"context"
	"strings"
	"testing"

	"core/internal/testdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestRollBackOverduePurges(t *testing.T) {
	ctx := context.Background()
	cfg := testdb.Config(t)
	conn := Conn{Host: cfg.DbHost, Port: cfg.DbPort, User: cfg.DbUser, Password: cfg.DbPassword}
	// A scratch database: the function updates every row of the one it is given.
	name := "eerp_t_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	if err := CreateDatabase(ctx, conn, name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = DropDatabase(context.Background(), conn, name, "") })

	// Before module purges existed: no table, nothing to do.
	if err := rollBackOverduePurges(ctx, conn, name); err != nil {
		t.Fatalf("no module_purge table: %v", err)
	}

	c, err := pgx.Connect(ctx, conn.DSN(name))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close(ctx) }()
	if _, err := c.Exec(ctx, `CREATE TABLE module_purge (id TEXT PRIMARY KEY, status TEXT, purge_at TIMESTAMPTZ, updated_at TIMESTAMPTZ)`); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Exec(ctx, `INSERT INTO module_purge (id, status, purge_at) VALUES
		('overdue', 'pending', now() - interval '1 day'),
		('future', 'pending', now() + interval '1 day'),
		('failed', 'failed', now() - interval '1 day'),
		('done', 'done', now() - interval '1 day')`); err != nil {
		t.Fatal(err)
	}
	if err := rollBackOverduePurges(ctx, conn, name); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"overdue": "rolled_back", "future": "pending", "failed": "failed", "done": "done"}
	for id, status := range want {
		var got string
		if err := c.QueryRow(ctx, `SELECT status FROM module_purge WHERE id = $1`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != status {
			t.Errorf("%s: status %q, want %q", id, got, status)
		}
	}
}
