package module_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"core/internal/module"
	"core/internal/testdb"
	"core/orm"
	"core/orm/model"

	"github.com/bytecodealliance/wasmtime-go/v51"
	"github.com/google/uuid"
)

func TestBootstrapStateTable(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	for i := 0; i < 2; i++ { // second run proves idempotency
		if err := module.BootstrapStateTable(ctx, app.DB); err != nil {
			t.Fatalf("bootstrap #%d: %v", i+1, err)
		}
	}
	name := "state_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:10]
	t.Cleanup(func() { _, _ = app.DB.Exec(ctx, `DELETE FROM module_state WHERE name = $1`, name) })
	const ins = `INSERT INTO module_state (id, name, active, manifest, manifest_hash) VALUES ($1, $2, true, '{}', 'h')`
	if _, err := app.DB.Exec(ctx, ins, uuid.New(), name); err != nil {
		t.Fatalf("insert with null data_purged_at: %v", err)
	}
	if _, err := app.DB.Exec(ctx, ins, uuid.New(), name); err == nil {
		t.Fatal("duplicate name must violate uq_module_state_name")
	}
}

type bootFixture struct {
	root, name, file string
	app              *orm.App
}

var preClean sync.Once

// newBootFixture lays out one fake module.json (active:true) in its own root.
func newBootFixture(t *testing.T) *bootFixture {
	t.Helper()
	app := testdb.Open(t)
	preClean.Do(func() { // rows an interrupted earlier run leaked; a day old, so never a running test's
		ctx := context.Background()
		_, _ = app.DB.Exec(ctx, `DELETE FROM module_purge WHERE module_name LIKE 'fx\_%' AND created_at < now() - interval '1 day'`)
		_, _ = app.DB.Exec(ctx, `DELETE FROM module_state WHERE name LIKE 'fx\_%' AND created_at < now() - interval '1 day'`)
	})
	id := strings.ReplaceAll(uuid.NewString(), "-", "")[:10]
	f := &bootFixture{root: filepath.Join(t.TempDir(), "mr"+id), name: "fx_" + id, app: app}
	dir := filepath.Join(f.root, f.name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	f.file = filepath.Join(dir, "module.json")
	f.write(t, true)
	t.Cleanup(func() {
		_ = os.Remove("cache/modules/.fs_snapshot_mr" + id + ".json")
		ctx := context.Background()
		_, _ = app.DB.Exec(ctx, `DELETE FROM module_state WHERE name = $1`, f.name)
		_, _ = app.DB.Exec(ctx, `DELETE FROM module_operation_log WHERE module_name = $1`, f.name)
	})
	return f
}

// addModule writes another active Go module.json under the fixture's root,
// its database rows cleaned up with the test.
func (f *bootFixture) addModule(t *testing.T, name string, depends ...string) {
	t.Helper()
	dir := filepath.Join(f.root, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{"name": name, "type": "go", "active": true, "depends": depends})
	if err := os.WriteFile(filepath.Join(dir, "module.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = f.app.DB.Exec(ctx, `DELETE FROM module_purge WHERE module_name = $1`, name)
		_, _ = f.app.DB.Exec(ctx, `DELETE FROM module_state WHERE name = $1`, name)
		_, _ = f.app.DB.Exec(ctx, `DELETE FROM module_operation_log WHERE module_name = $1`, name)
	})
}

func (f *bootFixture) write(t *testing.T, active bool) {
	t.Helper()
	b := fmt.Sprintf("{\n    \"name\": %q,\n    \"type\": \"go\",\n    \"active\": %v\n}\n", f.name, active)
	if err := os.WriteFile(f.file, []byte(b), 0o644); err != nil {
		t.Fatal(err)
	}
}

// writeAutoInstall writes module.json with explicit auto_install, for the
// first-boot auto_install tests.
func (f *bootFixture) writeAutoInstall(t *testing.T, active, autoInstall bool) {
	t.Helper()
	b := fmt.Sprintf("{\n    \"name\": %q,\n    \"type\": \"go\",\n    \"active\": %v,\n    \"auto_install\": %v\n}\n", f.name, active, autoInstall)
	if err := os.WriteFile(f.file, []byte(b), 0o644); err != nil {
		t.Fatal(err)
	}
}

// boot builds a fresh Registry over the fixture root and boots it.
func (f *bootFixture) boot(t *testing.T) *module.Registry {
	t.Helper()
	engine := wasmtime.NewEngine()
	linker := wasmtime.NewLinker(engine)
	if err := linker.DefineWasi(); err != nil {
		t.Fatal(err)
	}
	r := module.NewRegistry(engine, linker, f.app.DB, []string{f.root})
	if errs := r.Boot(context.Background()); len(errs) > 0 {
		t.Fatalf("boot: %v", errs)
	}
	return r
}

func (f *bootFixture) row(t *testing.T) (active bool, purged *time.Time) {
	t.Helper()
	err := f.app.DB.QueryRow(context.Background(),
		`SELECT active, data_purged_at FROM module_state WHERE name = $1`, f.name).Scan(&active, &purged)
	if err != nil {
		t.Fatalf("row: %v", err)
	}
	return
}

func (f *bootFixture) fileActive(t *testing.T) bool {
	t.Helper()
	return f.moduleFileActive(t, f.name)
}

// moduleFileActive reads `active` from the module.json of name under the root.
func (f *bootFixture) moduleFileActive(t *testing.T, name string) bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(f.root, name, "module.json"))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m["active"] == true
}

func TestBoot_SeedsStateFromFile(t *testing.T) {
	f := newBootFixture(t)
	r := f.boot(t)
	if active, _ := f.row(t); !active || !r.IsActive(f.name) {
		t.Fatalf("row active=%v registry=%v, want true", active, r.IsActive(f.name))
	}
}

func TestBoot_AutoInstallActivatesOnFirstBoot(t *testing.T) {
	f := newBootFixture(t)
	f.writeAutoInstall(t, false, true)
	r := f.boot(t)
	if active, _ := f.row(t); !active || !r.IsActive(f.name) {
		t.Fatalf("row active=%v registry=%v, want true", active, r.IsActive(f.name))
	}
	if !f.fileActive(t) {
		t.Fatal("module.json should have been rewritten to active:true")
	}
}

func TestBoot_AutoInstallDoesNotResurrectDeactivated(t *testing.T) {
	f := newBootFixture(t)
	f.writeAutoInstall(t, false, true)
	r := f.boot(t)
	if _, err := r.SetActive(context.Background(), f.name, false); err != nil {
		t.Fatal(err)
	}
	r2 := f.boot(t)
	if r2.IsActive(f.name) {
		t.Fatal("auto_install resurrected a module deactivated after first boot")
	}
	if active, _ := f.row(t); active {
		t.Fatal("row should stay inactive")
	}
}

func TestBoot_KeepsDeactivatedAcrossFileReset(t *testing.T) {
	f := newBootFixture(t)
	r := f.boot(t)
	if _, err := r.SetActive(context.Background(), f.name, false); err != nil {
		t.Fatal(err)
	}
	f.write(t, true) // a deploy resets the file to its original bytes
	r2 := f.boot(t)
	if r2.IsActive(f.name) {
		t.Fatal("module re-activated by an unchanged-active file reset")
	}
	if f.fileActive(t) {
		t.Fatal("module.json should have been rewritten to active:false")
	}
}

func TestBoot_FileEditWins(t *testing.T) {
	f := newBootFixture(t)
	f.boot(t)
	f.write(t, false)
	r := f.boot(t)
	if active, _ := f.row(t); active || r.IsActive(f.name) {
		t.Fatalf("row active=%v registry=%v, want false", active, r.IsActive(f.name))
	}
}

func TestSetActive_ReadOnlyFileStillPersists(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores file permissions")
	}
	f := newBootFixture(t)
	r := f.boot(t)
	dir := filepath.Dir(f.file)
	if err := os.Chmod(f.file, 0o444); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755); _ = os.Chmod(f.file, 0o644) })

	if _, err := r.SetActive(context.Background(), f.name, false); err != nil {
		t.Fatalf("SetActive: %v", err)
	}
	if active, _ := f.row(t); active {
		t.Fatal("row should be inactive")
	}
	logs, err := r.Logs(context.Background(), f.name)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range logs {
		if l.Level == "warn" {
			return
		}
	}
	t.Fatalf("no warn log entry among %d", len(logs))
}

var (
	purgeDSN    string
	purgeTables []string
)

func TestMain(m *testing.M) {
	code := m.Run()
	if purgeDSN != "" {
		if app, err := orm.New(orm.Config{DSN: purgeDSN}, nil); err == nil {
			for _, tb := range purgeTables {
				_, _ = app.DB.Exec(context.Background(), "DROP TABLE IF EXISTS "+tb)
			}
			_ = app.Close()
		}
	}
	os.Exit(code)
}

type purgeEntity struct {
	model.BaseModel
	Label string `db:"label"`
}

type purgeModule struct{ name, table string }

func (m purgeModule) Name() string { return m.name }
func (m purgeModule) Register() error {
	return orm.Register[purgeEntity](orm.WithTableName(m.table))
}

func TestSetActive_AfterPurgeRecreatesTables(t *testing.T) {
	f := newBootFixture(t)
	table := "purge_" + strings.TrimPrefix(f.name, "fx_")
	module.RegisterGoModule(purgeModule{f.name, table})
	ctx := context.Background()
	// The module stays registered process-wide, so later Boots recreate the
	// table: TestMain drops it once the whole package has run.
	purgeDSN, purgeTables = testdb.DSN(t), append(purgeTables, table)
	r := f.boot(t)

	if _, err := f.app.DB.Exec(ctx, `UPDATE module_state SET data_purged_at = now() WHERE name = $1`, f.name); err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.DB.Exec(ctx, "DROP TABLE "+table); err != nil {
		t.Fatal(err)
	}
	if _, err := r.SetActive(ctx, f.name, true); err != nil {
		t.Fatalf("SetActive: %v", err)
	}
	var reg *string
	if err := f.app.DB.QueryRow(ctx, `SELECT to_regclass($1)::text`, table).Scan(&reg); err != nil || reg == nil {
		t.Fatalf("table %s not recreated (err=%v)", table, err)
	}
	if _, purged := f.row(t); purged != nil {
		t.Fatal("data_purged_at should be cleared")
	}
}

func TestManagerGet_ReadsActiveFromDB(t *testing.T) {
	f := newBootFixture(t)
	r := f.boot(t)
	if _, err := f.app.DB.Exec(context.Background(), `UPDATE module_state SET active = false WHERE name = $1`, f.name); err != nil {
		t.Fatal(err)
	}
	m := module.NewManager([]string{f.root}).WithStates(r.States)
	got, err := m.Get(context.Background(), f.name)
	if err != nil {
		t.Fatal(err)
	}
	if got["active"] != false || got["purgeable"] != false {
		t.Fatalf("active=%v purgeable=%v, want false/false", got["active"], got["purgeable"])
	}
}

func TestIsPurgeable(t *testing.T) {
	tests := []struct {
		name string
		in   map[string]any
		want bool
	}{
		{"app", map[string]any{"name": "crm", "app_mode": true}, true},
		{"not an app", map[string]any{"name": "auth", "app_mode": false}, false},
		{"no app_mode", map[string]any{"name": "x"}, false},
		{"contact", map[string]any{"name": "contact", "app_mode": true}, false},
		{"website", map[string]any{"name": "website", "app_mode": true}, false},
		{"appstore", map[string]any{"name": "appstore", "app_mode": true}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := module.IsPurgeable(tt.in); got != tt.want {
				t.Fatalf("got %v want %v", got, tt.want)
			}
		})
	}
}

func TestBoot_OtherDatabaseWriteDoesNotLeak(t *testing.T) {
	f := newBootFixture(t)
	ctx := context.Background()
	r := f.boot(t)
	var manifest, hash string
	if err := f.app.DB.QueryRow(ctx, `SELECT manifest::text, manifest_hash FROM module_state WHERE name = $1`, f.name).Scan(&manifest, &hash); err != nil {
		t.Fatal(err)
	}
	// "Database A" deactivates: the shared file is rewritten to active:false.
	if _, err := r.SetActive(ctx, f.name, false); err != nil {
		t.Fatal(err)
	}
	if f.fileActive(t) {
		t.Fatal("file should now say active:false")
	}
	// "Database B": row as it was before A's write.
	if _, err := f.app.DB.Exec(ctx, `UPDATE module_state SET active = true, manifest = $2::jsonb, manifest_hash = $3 WHERE name = $1`, f.name, manifest, hash); err != nil {
		t.Fatal(err)
	}
	r2 := f.boot(t)
	if !r2.IsActive(f.name) {
		t.Fatal("another database's EERP write deactivated this database's module")
	}
	if active, _ := f.row(t); !active {
		t.Fatal("row should stay active")
	}
}
