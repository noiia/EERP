package upgrade_test

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"core/internal/dbmanage"
	"core/internal/testdb"
	"core/internal/types"
	"core/internal/version"
	"core/tools/eerp-upgrade/internal/migrator"
	"core/tools/eerp-upgrade/internal/postgres"
	"core/tools/eerp-upgrade/internal/testenv"
	"core/tools/eerp-upgrade/internal/upgrade"

	"github.com/google/uuid"
)

func TestMain(m *testing.M) { testenv.Main(m) }

// stubMigrator reports ver and migrates with fn.
type stubMigrator struct {
	ver string
	fn  func(ctx context.Context, db string) error
}

func (s stubMigrator) Version() string                              { return s.ver }
func (s stubMigrator) Migrate(ctx context.Context, db string) error { return s.fn(ctx, db) }

// recordingServer remembers the scratch databases a run created, so a test checks
// exactly those are gone (other test packages create their own in parallel).
type recordingServer struct {
	*postgres.Server
	created []string
}

func (r *recordingServer) CreateTemp(ctx context.Context, kind string) (string, error) {
	name, err := r.Server.CreateTemp(ctx, kind)
	if err == nil {
		r.created = append(r.created, name)
	}
	return name, err
}

func upgrader(cfg *types.Config, m upgrade.Migrator) (upgrade.Upgrader, *recordingServer) {
	rs := &recordingServer{Server: postgres.New(cfg)}
	return upgrade.Upgrader{Server: rs, Migrator: m}, rs
}

// assertDropped fails when any database rs created still exists.
func assertDropped(t *testing.T, cfg *types.Config, rs *recordingServer) {
	t.Helper()
	var n int
	if err := testenv.Connect(t, cfg, "postgres").QueryRow(context.Background(),
		`SELECT count(*) FROM pg_database WHERE datname = ANY($1)`, rs.created).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n > 0 {
		t.Errorf("temp databases left behind: %v", rs.created)
	}
}

// buildInput writes an extract of a fresh database holding one contact, plus a
// manifest and one S3 object. It returns the zip's path and the contact's id.
func buildInput(t *testing.T, cfg *types.Config, dir string) (string, string) {
	t.Helper()
	src := testenv.FreshDB(t, cfg)
	id := uuid.NewString()
	testenv.Snapshot(t, cfg, src, "INSERT INTO contact (id, tenant_id, name, kind, created_at, updated_at) VALUES ('"+id+"', '"+uuid.NewString()+"', 'Upg Test', 'contact', now(), now())")
	var dump bytes.Buffer
	if err := dbmanage.PgDump(context.Background(), dbmanage.ConnFromConfig(cfg), src, &dump); err != nil {
		t.Fatal(err)
	}
	in := filepath.Join(dir, "in.zip")
	testenv.MakeZip(t, in, map[string]string{"dump.dump": dump.String(), "manifest.json": `{}`, "s3/k": "object-bytes"})
	return in, id
}

func assertNoOutput(t *testing.T, out string) {
	t.Helper()
	for _, p := range []string{out, out + ".partial"} {
		if _, e := os.Stat(p); e == nil {
			t.Errorf("%s exists", p)
		}
	}
}

func TestRun_RoundTrip(t *testing.T) {
	cfg := testdb.Config(t)
	dir := t.TempDir()
	in, id := buildInput(t, cfg, dir)
	out := filepath.Join(dir, "out.zip")
	u, rs := upgrader(cfg, migrator.InProcess{Cfg: cfg})
	rep, err := u.Run(context.Background(), in, out)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Diff.Failed() || rep.S3Objects != 1 {
		t.Fatalf("report: %+v", rep)
	}
	z := testenv.ReadZip(t, out)
	if z["s3/k"] != "object-bytes" || !strings.Contains(z["version.json"], version.Version) {
		t.Errorf("zip entries: %v", z["version.json"])
	}
	// restore the output and find the contact
	dumpPath := filepath.Join(dir, "d.dump")
	_ = os.WriteFile(dumpPath, []byte(z["dump.dump"]), 0o600)
	name := testenv.TempDB(t, cfg, "chk")
	if err := dbmanage.PgRestore(context.Background(), dbmanage.ConnFromConfig(cfg), name, dumpPath); err != nil {
		t.Fatal(err)
	}
	var n string
	if err := testenv.Connect(t, cfg, name).QueryRow(context.Background(), `SELECT name FROM contact WHERE id = $1`, id).Scan(&n); err != nil || n != "Upg Test" {
		t.Fatalf("contact: %q %v", n, err)
	}
	assertDropped(t, cfg, rs)
}

func TestRun_RefusesNewerInput(t *testing.T) {
	cfg := testdb.Config(t)
	dir := t.TempDir()
	in := filepath.Join(dir, "in.zip")
	testenv.MakeZip(t, in, map[string]string{"dump.dump": "x", "version.json": `{"version":"dev"}`})
	out := filepath.Join(dir, "out.zip")
	u, rs := upgrader(cfg, stubMigrator{ver: "0.170.0"})
	_, err := u.Run(context.Background(), in, out)
	if err == nil || !strings.Contains(err.Error(), "newer") {
		t.Fatalf("err = %v", err)
	}
	assertNoOutput(t, out)
	if len(rs.created) > 0 {
		t.Errorf("databases created: %v", rs.created)
	}
}

func TestPreflight(t *testing.T) {
	dir := t.TempDir()
	in := filepath.Join(dir, "in.zip")
	testenv.MakeZip(t, in, map[string]string{"dump.dump": "x", "version.json": `{"version":"0.150.0"}`})
	if err := upgrade.Preflight(in, "v0.170.0"); err != nil {
		t.Errorf("0.150.0 -> 0.170.0: %v", err)
	}
	if err := upgrade.Preflight(in, "v0.140.0"); err == nil || !strings.Contains(err.Error(), "newer") {
		t.Errorf("0.150.0 -> 0.140.0: %v, want refusal", err)
	}
}

func TestRun_FailureCleansUp(t *testing.T) {
	cfg := testdb.Config(t)
	dir := t.TempDir()
	in, _ := buildInput(t, cfg, dir)
	out := filepath.Join(dir, "out.zip")
	m := stubMigrator{ver: version.Version, fn: func(context.Context, string) error { return errors.New("boom") }}
	u, rs := upgrader(cfg, m)
	if _, err := u.Run(context.Background(), in, out); err == nil {
		t.Fatal("want error")
	}
	assertNoOutput(t, out)
	assertDropped(t, cfg, rs)
}

func TestRun_DriftFails(t *testing.T) {
	cfg := testdb.Config(t)
	dir := t.TempDir()
	in, _ := buildInput(t, cfg, dir)
	out := filepath.Join(dir, "out.zip")
	m := stubMigrator{ver: version.Version, fn: func(ctx context.Context, db string) error {
		if err := migrator.Provision(ctx, cfg, db); err != nil {
			return err
		}
		if strings.HasPrefix(db, "eerp_upgrade_tmp_") {
			testenv.Snapshot(t, cfg, db, "ALTER TABLE contact DROP COLUMN phone")
		}
		return nil
	}}
	u, rs := upgrader(cfg, m)
	_, err := u.Run(context.Background(), in, out)
	if err == nil || !strings.Contains(err.Error(), "column:contact.phone") {
		t.Fatalf("err = %v", err)
	}
	assertNoOutput(t, out)
	assertDropped(t, cfg, rs)
}
