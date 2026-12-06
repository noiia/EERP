package postgres_test

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"core/internal/testdb"
	"core/tools/eerp-upgrade/internal/domain"
	"core/tools/eerp-upgrade/internal/postgres"
	"core/tools/eerp-upgrade/internal/testenv"
)

func TestMain(m *testing.M) { testenv.Main(m) }

func TestLoadSchema_FreshDatabasesMatch(t *testing.T) {
	cfg := testdb.Config(t)
	a, b := testenv.Snapshot(t, cfg, testenv.FreshDB(t, cfg)), testenv.Snapshot(t, cfg, testenv.FreshDB(t, cfg))
	d := domain.DiffSchemas(a, b)
	if len(d.Missing)+len(d.Changed)+len(d.Extra) > 0 {
		t.Fatalf("fresh databases differ: %+v", d)
	}
	if _, ok := a["column:users.email"]; !ok {
		t.Error("column:users.email missing")
	}
	for k := range a {
		if strings.Contains(k, "spatial_ref_sys") || strings.Contains(k, "function:st_") {
			t.Errorf("extension object leaked: %s", k)
		}
	}
}

func TestLoadSchema_DetectsDrift(t *testing.T) {
	cfg := testdb.Config(t)
	ref := testenv.Snapshot(t, cfg, testenv.FreshDB(t, cfg))
	got := testenv.Snapshot(t, cfg, testenv.FreshDB(t, cfg), "ALTER TABLE contact DROP COLUMN phone", "CREATE INDEX trgm_x ON users (email)")
	d := domain.DiffSchemas(ref, got)
	if !reflect.DeepEqual(d.Missing, []string{"column:contact.phone"}) || !reflect.DeepEqual(d.Extra, []string{"index:trgm_x"}) {
		t.Errorf("bad drift diff %+v", d)
	}
}

func TestLoadSchema_NotValidCheckIsWarning(t *testing.T) {
	cfg := testdb.Config(t)
	ref := testenv.Snapshot(t, cfg, testenv.FreshDB(t, cfg), "ALTER TABLE contact ADD CONSTRAINT chk_upg_t CHECK (name <> 'zz')")
	got := testenv.Snapshot(t, cfg, testenv.FreshDB(t, cfg),
		"INSERT INTO contact (id, tenant_id, name, kind, created_at, updated_at) VALUES (gen_random_uuid(), gen_random_uuid(), 'zz', 'contact', now(), now())",
		"ALTER TABLE contact ADD CONSTRAINT chk_upg_t CHECK (name <> 'zz') NOT VALID")
	d := domain.DiffSchemas(ref, got)
	if d.Failed() || !reflect.DeepEqual(d.NotValid, []string{"constraint:contact.chk_upg_t"}) {
		t.Errorf("bad diff %+v", d)
	}
}

func TestDropTemp_RefusesForeignNames(t *testing.T) {
	cfg := testdb.Config(t)
	s := postgres.New(cfg)
	for _, name := range []string{cfg.DbName, "eerp_upgrade_tmp_xyz", "eerp_upgrade_e2e_0011aabb"} {
		if err := s.DropTemp(context.Background(), name); err == nil || !strings.Contains(err.Error(), "refusing") {
			t.Errorf("DropTemp(%q) = %v, want a refusal", name, err)
		}
	}
}

func TestPing_ExplainsUnreachableHost(t *testing.T) {
	cfg := *testdb.Config(t)
	cfg.DbHost = "eerp-upgrade-no-such-host.invalid"
	err := postgres.New(&cfg).Ping(context.Background())
	if err == nil || !strings.Contains(err.Error(), "does not resolve") {
		t.Fatalf("err = %v, want a db_host hint", err)
	}
}

func TestPing_ExplainsWrongPassword(t *testing.T) {
	cfg := *testdb.Config(t)
	cfg.DbPassword = "definitely-not-the-password"
	err := postgres.New(&cfg).Ping(context.Background())
	if err == nil || !strings.Contains(err.Error(), "db_password") {
		t.Fatalf("err = %v, want a db_password hint", err)
	}
}
