package propertymanagement

import (
	"context"
	"testing"

	"core/internal/auth"
	"core/internal/testdb"
	_ "core/modules/company" // registered for MigrateModules
	_ "core/modules/contact" // the demo contact's table
)

// SeedDemoData runs on every development boot: a second run must leave the
// rows it seeded as they are and report no error.
func TestSeedDemoData_Idempotent(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "contact", "company", "settings", "sale", "propertymanagement")

	var existed bool
	if err := app.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM property_management WHERE id = $1)`, demoProperty1ID).Scan(&existed); err != nil {
		t.Fatal(err)
	}
	if !existed { // a fresh database: remove what this test seeded
		t.Cleanup(func() {
			for _, q := range []string{
				`DELETE FROM property_management_rent_receipt WHERE id = ANY($1)`,
				`DELETE FROM property_management_equipment_status WHERE id = ANY($1)`,
				`DELETE FROM property_management_equipment WHERE id = ANY($1)`,
				`DELETE FROM property_management_tenant WHERE id = ANY($1)`,
				`DELETE FROM property_management WHERE id = ANY($1)`,
				`DELETE FROM contact WHERE id = ANY($1)`,
			} {
				_, _ = app.DB.Exec(context.Background(), q, []any{demoRentChildID, demoRentParentID, demoStatusWaterID, demoStatusFridgeGoodID,
					demoStatusFridgeBadID, demoEquipmentWaterID, demoEquipmentFridgeID, demoTenantLinkID, demoProperty1ID, demoProperty2ID, demoContactID})
			}
		})
	}

	for i := 0; i < 2; i++ {
		if err := SeedDemoData(ctx, app.DB); err != nil {
			t.Fatalf("seed #%d: %v", i+1, err)
		}
	}
	// A demo row deleted from the UI (soft delete) is skipped, never an error.
	if _, err := app.DB.Exec(ctx, `UPDATE property_management SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, demoProperty2ID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = app.DB.Exec(context.Background(), `UPDATE property_management SET deleted_at = NULL WHERE id = $1`, demoProperty2ID)
	})
	if err := SeedDemoData(ctx, app.DB); err != nil {
		t.Fatalf("seed over a deleted demo row: %v", err)
	}
	var name, state string
	var parent *string
	if err := app.DB.QueryRow(ctx, `SELECT p.name, e.current_state, r.parent_id::text
		FROM property_management p, property_management_equipment e, property_management_rent_receipt r
		WHERE p.id = $1 AND e.id = $2 AND r.id = $3 AND p.tenant_id = $4`,
		demoProperty1ID, demoEquipmentFridgeID, demoRentChildID, auth.DevTenantID).Scan(&name, &state, &parent); err != nil {
		t.Fatalf("read seeded rows: %v", err)
	}
	if name != "Riverside Apartment" || state != "damaged" || parent == nil || *parent != demoRentParentID.String() {
		t.Errorf("got %q %q %v", name, state, parent)
	}
}
