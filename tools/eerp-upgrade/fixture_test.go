package main

import (
	"archive/zip"
	"context"
	"os"
	"testing"

	"core/internal/dbmanage"
	"core/internal/testdb"
	"core/tools/eerp-upgrade/internal/migrator"
	"core/tools/eerp-upgrade/internal/testenv"
)

// TestMakeFixture regenerates testdata/v0.108.0.zip: a real v0.108.0 database
// (migrated by that release, then seeded) as a version.json-less extract.
// EERP_MAKE_FIXTURE=1 CONFIG=… go test -run TestMakeFixture -timeout 20m
func TestMakeFixture(t *testing.T) {
	cfgPath := os.Getenv("CONFIG")
	if os.Getenv("EERP_MAKE_FIXTURE") != "1" || cfgPath == "" {
		t.Skip("set EERP_MAKE_FIXTURE=1 and CONFIG")
	}
	cfg := testdb.Config(t)
	ctx := context.Background()
	r, err := migrator.PrepareRelease(ctx, cfgPath, "v0.108.0")
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	conn := dbmanage.ConnFromConfig(cfg)
	name := testenv.TempDB(t, cfg, "fixture")
	if err := r.Migrate(ctx, name); err != nil {
		t.Fatal(err)
	}
	seed, err := os.ReadFile("testdata/seed-v0.108.0.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := testenv.Connect(t, cfg, name).Exec(ctx, string(seed)); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create("testdata/v0.108.0.zip")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	w, err := zw.Create("dump.dump")
	if err != nil {
		t.Fatal(err)
	}
	if err := dbmanage.PgDump(ctx, conn, name, w); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
}
