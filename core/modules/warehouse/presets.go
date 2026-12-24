package warehouse

import (
	"context"
	"encoding/json"
	"fmt"

	"core/internal/settings"
	"core/orm"
)

// The stock list's default Graph layout, seeded in every company where the
// entity has none yet (an admin's own layout, even empty, is never touched)
// and offered by edit mode's "Add default graphs". Config keys are
// graph-widgets.tsx's, as in event/presets.go.

type presetTile struct {
	ID     string         `json:"id"`
	X      int            `json:"x"`
	Y      int            `json:"y"`
	W      int            `json:"w"`
	H      int            `json:"h"`
	Type   string         `json:"type"`
	Title  string         `json:"title"`
	Config map[string]any `json:"config"`
}

var stockQuantGraphPreset = []presetTile{
	{ID: "stk-value", X: 0, Y: 0, W: 8, H: 4, Type: "stat", Title: "Total stock value", Config: map[string]any{"field": "value", "aggregate": "sum"}},
	{ID: "stk-by-loc", X: 0, Y: 4, W: 12, H: 8, Type: "bar", Title: "Stock value by location", Config: map[string]any{"xField": "location_id", "yField": "value", "aggregate": "sum"}},
	{ID: "stk-qty-product", X: 12, Y: 4, W: 12, H: 8, Type: "bar", Title: "Quantity by product", Config: map[string]any{"xField": "product_id", "yField": "quantity", "aggregate": "sum"}},
}

// seedGraphPresets runs from Migrate; it skips while the settings or company
// tables don't exist yet (the next boot seeds). Soft-deleted rows count as
// present, so a removed layout stays removed.
func seedGraphPresets(ctx context.Context, db *orm.DB) error {
	var ready bool
	if err := db.QueryRow(ctx, `SELECT to_regclass('app_settings') IS NOT NULL AND to_regclass('company') IS NOT NULL`).Scan(&ready); err != nil || !ready {
		return err
	}
	layout, err := json.Marshal(map[string]any{"tiles": stockQuantGraphPreset})
	if err != nil {
		return err
	}
	if _, err := db.Exec(ctx, `
		INSERT INTO app_settings (tenant_id, company_id, key, value)
		SELECT c.tenant_id, c.id, $1, $2 FROM company c
		WHERE c.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM app_settings s
			WHERE s.tenant_id = c.tenant_id AND s.company_id = c.id AND s.key = $1)`,
		settings.ViewGraphKey("stock_quant"), string(layout)); err != nil {
		return fmt.Errorf("warehouse: seed graph: %w", err)
	}
	return nil
}
