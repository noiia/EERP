package module_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"core/internal/module"
	"core/internal/pictures"
	"core/internal/settings"
	"core/internal/testdb"
	"core/orm"

	"github.com/google/uuid"
)

type twoTableModule struct{ name, t1, t2 string }

func (m twoTableModule) Name() string { return m.name }
func (m twoTableModule) Register() error {
	if err := orm.Register[purgeEntity](orm.WithTableName(m.t1)); err != nil {
		return err
	}
	return orm.Register[purgeEntity](orm.WithTableName(m.t2))
}

type fakeDeleter struct {
	mu   sync.Mutex
	keys []string
}

func (d *fakeDeleter) Delete(_ context.Context, key string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.keys = append(d.keys, key)
	return nil
}

type fakeNotifier struct {
	mu     sync.Mutex
	titles []string
	bodies []string
}

func (n *fakeNotifier) notify(_ context.Context, _, _ uuid.UUID, title, body string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.titles = append(n.titles, title)
	n.bodies = append(n.bodies, body)
}

// sweep is one module root holding two inactive Go modules, a (f.name) and
// b, each owning two seeded tables; a's first table carries a picture, a
// sample picture and settings rows.
type sweep struct {
	*bootFixture
	reg            *module.Registry
	b              string
	a1, a2, b1, b2 string
	tenant         uuid.UUID
	key            string
	del            *fakeDeleter
	note           *fakeNotifier
	svc            *module.PurgeService
	chain          []string // modules added on top of b, each depending on the previous one
}

// newSweep builds the fixture; each chain suffix adds an inactive module
// <a>_<suffix> depending on the previous module (b first).
func newSweep(t *testing.T, bDependsOnA bool, chain ...string) *sweep {
	t.Helper()
	ctx := context.Background()
	f := newBootFixture(t)
	id := strings.TrimPrefix(f.name, "fx_")
	s := &sweep{bootFixture: f, b: f.name + "_b", tenant: uuid.New(), del: &fakeDeleter{}, note: &fakeNotifier{}}
	s.a1, s.a2, s.b1, s.b2 = "sw_"+id+"_a1", "sw_"+id+"_a2", "sw_"+id+"_b1", "sw_"+id+"_b2"
	s.key = s.tenant.String() + "/k1"

	depends := ""
	if bDependsOnA {
		depends = fmt.Sprintf(`, "depends": [%q]`, f.name)
	}
	dir := filepath.Join(f.root, s.b)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"name": %q, "type": "go", "active": true%s}`, s.b, depends)
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	prev := s.b
	for _, c := range chain {
		name := f.name + "_" + c
		f.addModule(t, name, prev)
		s.chain, prev = append(s.chain, name), name
	}
	module.RegisterGoModule(twoTableModule{f.name, s.a1, s.a2})
	module.RegisterGoModule(twoTableModule{s.b, s.b1, s.b2})
	// Registered process-wide: TestMain drops the tables once the package has run.
	purgeDSN, purgeTables = testdb.DSN(t), append(purgeTables, s.a1, s.a2, s.b1, s.b2)

	if err := orm.Register[pictures.Picture](orm.WithTableName("picture"), orm.WithExcluded()); err != nil {
		t.Fatal(err)
	}
	if err := orm.Register[settings.AppSettings](orm.WithTableName("app_settings")); err != nil {
		t.Fatal(err)
	}
	testdb.Migrate(t, f.app, "picture", "app_settings")

	t.Cleanup(func() {
		db := f.app.DB
		_, _ = db.Exec(ctx, `DELETE FROM module_purge WHERE module_name = ANY($1)`, []string{f.name, s.b})
		_, _ = db.Exec(ctx, `DELETE FROM module_state WHERE name = $1`, s.b)
		_, _ = db.Exec(ctx, `DELETE FROM module_operation_log WHERE module_name = $1`, s.b)
		_, _ = db.Exec(ctx, `DELETE FROM picture WHERE tenant_id = $1`, s.tenant)
		_, _ = db.Exec(ctx, `DELETE FROM app_settings WHERE tenant_id = $1`, s.tenant)
	})
	s.reg = f.boot(t)
	order := slices.Clone(s.chain)
	slices.Reverse(order)
	for _, n := range append(order, s.b, f.name) { // dependents first
		if _, err := s.reg.SetActive(ctx, n, false); err != nil {
			t.Fatal(err)
		}
	}
	db := f.app.DB
	for _, tb := range []string{s.a1, s.a2, s.b1, s.b2} {
		if _, err := db.Exec(ctx, "INSERT INTO "+tb+" (id, tenant_id, label) VALUES ($1, $2, 'x')", uuid.New(), s.tenant); err != nil {
			t.Fatal(err)
		}
	}
	const pic = `INSERT INTO picture (id, tenant_id, table_name, record_id, field, object_key, mime, size) VALUES ($1, $2, $3, $4, $5, $6, 'image/png', 1)`
	if _, err := db.Exec(ctx, pic, uuid.New(), s.tenant, s.a1, uuid.New(), "picture", s.key); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, pic, uuid.New(), s.tenant, s.a1, uuid.New(), "logo", "t/"+pictures.SampleDir+"/x.png"); err != nil {
		t.Fatal(err)
	}
	for _, k := range s.settingKeys() {
		if _, err := db.Exec(ctx, `INSERT INTO app_settings (id, tenant_id, key, value) VALUES ($1, $2, $3, '{}')`, uuid.New(), s.tenant, k); err != nil {
			t.Fatal(err)
		}
	}
	s.svc = module.NewPurgeService(db, s.reg, s.del, s.note.notify)
	return s
}

// settingKeys: a's two keys first, then two that only an unescaped `_` in a
// LIKE pattern would match.
func (s *sweep) settingKeys() []string {
	return []string{
		s.name + ".settings", "views." + s.a1 + ".fields",
		strings.Replace(s.name, "_", "X", 1) + ".settings", "views." + strings.Replace(s.a1, "_", "X", 1) + ".fields",
	}
}

func (s *sweep) schedule(t *testing.T, name string, tables []string, at time.Time) uuid.UUID {
	t.Helper()
	b, _ := json.Marshal(tables)
	id := uuid.New()
	_, err := s.app.DB.Exec(context.Background(), `INSERT INTO module_purge (id, module_name, tables, purge_at, requested_by, requested_tenant, status, error)
		VALUES ($1, $2, $3, $4, $5, $6, 'pending', '')`, id, name, string(b), at, uuid.New(), s.tenant)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (s *sweep) exists(t *testing.T, table string) bool {
	t.Helper()
	var ok bool
	if err := s.app.DB.QueryRow(context.Background(), `SELECT to_regclass($1) IS NOT NULL`, table).Scan(&ok); err != nil {
		t.Fatal(err)
	}
	return ok
}

func (s *sweep) status(t *testing.T, id uuid.UUID) (status, errText string) {
	t.Helper()
	if err := s.app.DB.QueryRow(context.Background(), `SELECT status, error FROM module_purge WHERE id = $1`, id).Scan(&status, &errText); err != nil {
		t.Fatal(err)
	}
	return
}

func (s *sweep) count(t *testing.T, q string, args ...any) int {
	t.Helper()
	var n int
	if err := s.app.DB.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestRunDue_DropsDueOnly(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, false)
	due := s.schedule(t, s.name, []string{s.a1, s.a2, "sw_never_created"}, time.Now().Add(-time.Hour))
	later := s.schedule(t, s.b, []string{s.b1, s.b2}, time.Now().Add(time.Hour))

	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if s.exists(t, s.a1) || s.exists(t, s.a2) {
		t.Fatal("due purge's tables still exist")
	}
	if !s.exists(t, s.b1) || !s.exists(t, s.b2) {
		t.Fatal("future purge's tables were dropped")
	}
	if st, e := s.status(t, due); st != "done" {
		t.Fatalf("due purge status %q (%s)", st, e)
	}
	if st, _ := s.status(t, later); st != "pending" {
		t.Fatalf("future purge status %q", st)
	}
	if _, purged := s.row(t); purged == nil {
		t.Fatal("data_purged_at not set")
	}
	if !slices.Equal(s.del.keys, []string{s.key}) {
		t.Fatalf("deleted keys %v, want only %s (sample kept)", s.del.keys, s.key)
	}
	if n := s.count(t, `SELECT count(*) FROM picture WHERE tenant_id = $1`, s.tenant); n != 0 {
		t.Fatalf("%d picture rows left", n)
	}
	keys := s.settingKeys()
	if n := s.count(t, `SELECT count(*) FROM app_settings WHERE tenant_id = $1 AND key = ANY($2)`, s.tenant, keys[:2]); n != 0 {
		t.Fatalf("%d module settings left", n)
	}
	if n := s.count(t, `SELECT count(*) FROM app_settings WHERE tenant_id = $1 AND key = ANY($2)`, s.tenant, keys[2:]); n != 2 {
		t.Fatalf("lookalike settings deleted: %d of 2 left", n)
	}
	if !slices.Equal(s.note.titles, []string{"Module data deleted"}) {
		t.Fatalf("notified %v", s.note.titles)
	}
}

func TestRunDue_FailureRollsBackEverything(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, false)
	view := "v_" + s.a2
	if _, err := s.app.DB.Exec(ctx, "CREATE VIEW "+view+" AS SELECT * FROM "+s.a2); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = s.app.DB.Exec(ctx, "DROP VIEW IF EXISTS "+view) })
	id := s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))

	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if !s.exists(t, s.a1) || !s.exists(t, s.a2) {
		t.Fatal("a table was dropped by a failed purge")
	}
	if st, e := s.status(t, id); st != "failed" || e == "" {
		t.Fatalf("status %q error %q, want failed + error", st, e)
	}
	if n := s.count(t, `SELECT count(*) FROM picture WHERE tenant_id = $1`, s.tenant); n != 2 {
		t.Fatalf("picture rows: %d, want 2", n)
	}
	if len(s.del.keys) != 0 {
		t.Fatalf("objects deleted: %v", s.del.keys)
	}
	if _, purged := s.row(t); purged != nil {
		t.Fatal("data_purged_at set by a failed purge")
	}
	if !slices.Equal(s.note.titles, []string{"Module data purge failed"}) {
		t.Fatalf("notified %v", s.note.titles)
	}
}

func TestRunDue_RefusesWhenActive(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name      string
		dependent bool
		activate  func(s *sweep) string
		want      string
	}{
		{"module active", false, func(s *sweep) string { return s.name }, "module is active"},
		{"active dependent", true, func(s *sweep) string { return s.b }, "an active module depends on it"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := newSweep(t, tt.dependent)
			if tt.dependent {
				if _, err := s.reg.SetActive(ctx, s.name, true); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := s.reg.SetActive(ctx, tt.activate(s), true); err != nil {
				t.Fatal(err)
			}
			if tt.dependent { // a is inactive again, b (its dependent) active alone
				if _, err := s.reg.SetActive(ctx, s.name, false); err != nil {
					t.Fatal(err)
				}
				module.SetGate(s.reg, tt.activate(s), true) // as a boot from files can leave it
			}
			id := s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))
			if err := s.svc.RunDue(ctx, time.Now()); err != nil {
				t.Fatal(err)
			}
			if !s.exists(t, s.a1) || !s.exists(t, s.a2) {
				t.Fatal("tables dropped")
			}
			if st, e := s.status(t, id); st != "failed" || e != tt.want {
				t.Fatalf("status %q error %q, want failed + %q", st, e, tt.want)
			}
			if len(s.note.titles) != 1 {
				t.Fatalf("notified %v", s.note.titles)
			}
		})
	}
}

func TestRunDue_SkipsWhenLockHeld(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, false)
	id := s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))
	conn, err := s.app.DB.Pool().Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock(7311990004)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = conn.Exec(ctx, `SELECT pg_advisory_unlock(7311990004)`)
		conn.Release()
	})

	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.status(t, id); st != "pending" {
		t.Fatalf("status %q, want pending", st)
	}
	if !s.exists(t, s.a1) || !s.exists(t, s.a2) {
		t.Fatal("tables dropped while the sweep lock was held")
	}
}

func TestRunOne_VanishedRowIsANoop(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, false)
	b, _ := json.Marshal([]string{s.a1, s.a2})
	// Selected by a pass, then deleted (or never stored) before it ran.
	module.RunOne(s.svc, ctx, module.ModulePurge{ID: uuid.New(), ModuleName: s.name, Tables: string(b), Status: "pending"})
	if !s.exists(t, s.a1) || !s.exists(t, s.a2) {
		t.Fatal("tables dropped for a purge row that does not exist")
	}
	if len(s.note.titles) != 0 || len(s.del.keys) != 0 {
		t.Fatalf("notified %v, deleted %v", s.note.titles, s.del.keys)
	}
}

func TestRunDue_RefusesTransitiveDependent(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, true, "c")             // c → b → a; a and b inactive
	module.SetGate(s.reg, s.chain[0], true) // as a boot from files can leave it
	id := s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))
	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if !s.exists(t, s.a1) || !s.exists(t, s.a2) {
		t.Fatal("tables dropped under an active transitive dependent")
	}
	if st, e := s.status(t, id); st != "failed" || e != "an active module depends on it" {
		t.Fatalf("status %q error %q", st, e)
	}
}

func TestSetActive_ActivatesPurgedDependency(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, true) // b → a
	id := s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))
	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if st, e := s.status(t, id); st != "done" {
		t.Fatalf("purge status %q (%s)", st, e)
	}
	if _, err := s.reg.SetActive(ctx, s.b, true); err != nil {
		t.Fatalf("activate the dependent: %v", err)
	}
	if !s.exists(t, s.a1) || !s.exists(t, s.a2) {
		t.Fatal("the purged dependency's tables were not recreated")
	}
	if _, purged := s.row(t); purged != nil {
		t.Fatal("dependency's data_purged_at not cleared")
	}
	if !s.reg.IsActive(s.name) {
		t.Fatal("the dependency was not activated with its dependent")
	}
}

func TestSweep_DropsOnlyOwnedTables(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, false)
	// A captured list naming another module's table (b's): only a's are dropped.
	id := s.schedule(t, s.name, []string{s.a1, s.a2, s.b1}, time.Now().Add(-time.Minute))
	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if st, e := s.status(t, id); st != "done" {
		t.Fatalf("status %q (%s)", st, e)
	}
	if s.exists(t, s.a1) || !s.exists(t, s.b1) {
		t.Fatalf("a1 exists=%v b1 exists=%v, want false/true", s.exists(t, s.a1), s.exists(t, s.b1))
	}
}

func TestPurge_ClearsMigrationRecords(t *testing.T) {
	ctx := context.Background()
	s := newSweep(t, false)
	if _, err := s.app.DB.Exec(ctx, `INSERT INTO module_migrations (module_name, version) VALUES ($1, 1)`, s.name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = s.app.DB.Exec(ctx, `DELETE FROM module_migrations WHERE module_name = $1`, s.name) })
	s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))
	if err := s.svc.RunDue(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if n := s.count(t, `SELECT count(*) FROM module_migrations WHERE module_name = $1`, s.name); n != 0 {
		t.Fatalf("%d migration records left", n)
	}
}

// The purge must take the schema lock before touching module_purge or
// module_state: a migration holding the schema lock waits on their tables'
// ALTER, and a purge holding a table lock while it waits on the schema lock
// would be a cycle Postgres cannot see.
func TestRunOne_SchemaLockBeforeStateTables(t *testing.T) {
	s := newSweep(t, false)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	id := s.schedule(t, s.name, []string{s.a1, s.a2}, time.Now().Add(-time.Minute))
	b, _ := json.Marshal([]string{s.a1, s.a2})

	conn, err := s.app.DB.Pool().Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	const schemaLock int64 = 7311990001
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, schemaLock); err != nil {
		t.Fatal(err)
	}
	unlocked := false
	unlock := func() {
		if !unlocked {
			unlocked = true
			_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, schemaLock)
		}
	}
	defer unlock()

	done := make(chan struct{})
	go func() {
		defer close(done)
		module.RunOne(s.svc, ctx, module.ModulePurge{ID: id, ModuleName: s.name, Tables: string(b), RequestedTenant: s.tenant, Status: "pending"})
	}()

	var pid int
	for pid == 0 {
		err := conn.QueryRow(ctx, `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
			AND ((classid::bigint << 32) | objid::bigint) = $1 LIMIT 1`, schemaLock).Scan(&pid)
		if err != nil && ctx.Err() != nil {
			t.Fatal("the purge never waited on the schema lock")
		}
		time.Sleep(20 * time.Millisecond)
	}
	var held int
	if err := conn.QueryRow(ctx, `SELECT count(*) FROM pg_locks WHERE pid = $1 AND locktype = 'relation'
		AND relation IN ('module_purge'::regclass, 'module_state'::regclass)`, pid).Scan(&held); err != nil {
		t.Fatal(err)
	}
	if held != 0 {
		t.Fatalf("waiting on the schema lock while holding %d lock(s) on module_purge/module_state", held)
	}
	unlock()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("the purge did not finish once the schema lock was released")
	}
	if st, e := s.status(t, id); st != "done" {
		t.Fatalf("status %q (%s)", st, e)
	}
}
