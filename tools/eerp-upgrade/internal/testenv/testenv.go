// Package testenv holds the helpers the upgrade tool's tests share. Database
// tests run against core/internal/testdb's server (TEST_DSN, else CONFIG, else skip).
package testenv

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"os"
	"testing"

	"core/internal/common"
	"core/internal/dbmanage"
	"core/internal/types"
	"core/tools/eerp-upgrade/internal/domain"
	"core/tools/eerp-upgrade/internal/migrator"
	"core/tools/eerp-upgrade/internal/postgres"

	"github.com/jackc/pgx/v5"
)

// Main is a package's TestMain: the core code logs through common.Logger.
func Main(m *testing.M) {
	_ = common.InitLogger(false)
	os.Exit(m.Run())
}

// FreshDB creates and provisions a throwaway database, dropped at cleanup.
func FreshDB(t *testing.T, cfg *types.Config) string {
	t.Helper()
	name := TempDB(t, cfg, "t")
	if err := migrator.Provision(context.Background(), cfg, name); err != nil {
		t.Fatal(err)
	}
	return name
}

// TempDB creates an empty eerp_upgrade_<kind>_<random> database, dropped at cleanup.
func TempDB(t *testing.T, cfg *types.Config, kind string) string {
	t.Helper()
	name := postgres.TempName(kind)
	conn := dbmanage.ConnFromConfig(cfg)
	if err := dbmanage.CreateDatabase(context.Background(), conn, name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dbmanage.DropDatabase(context.Background(), conn, name, cfg.DbName) })
	return name
}

// Connect opens a connection to db, closed at cleanup.
func Connect(t *testing.T, cfg *types.Config, db string) *pgx.Conn {
	t.Helper()
	c, err := pgx.Connect(context.Background(), dbmanage.ConnFromConfig(cfg).DSN(db))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close(context.Background()) })
	return c
}

// Snapshot runs exec on db, then returns its schema.
func Snapshot(t *testing.T, cfg *types.Config, db string, exec ...string) domain.Schema {
	t.Helper()
	ctx := context.Background()
	c := Connect(t, cfg, db)
	for _, q := range exec {
		if _, err := c.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	s, err := postgres.LoadSchema(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// MakeZip writes a zip of files (name -> content) at path.
func MakeZip(t *testing.T, path string, files map[string]string) {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for n, c := range files {
		w, _ := zw.Create(n)
		_, _ = w.Write([]byte(c))
	}
	_ = zw.Close()
	if err := os.WriteFile(path, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}

// ReadZip returns a zip's entries (name -> content).
func ReadZip(t *testing.T, path string) map[string]string {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	got := map[string]string{}
	for _, f := range zr.File {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		rc.Close()
		got[f.Name] = string(b)
	}
	return got
}
