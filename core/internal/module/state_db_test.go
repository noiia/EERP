package module_test

import (
	"context"
	"strings"
	"testing"

	"core/internal/module"
	"core/internal/testdb"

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
