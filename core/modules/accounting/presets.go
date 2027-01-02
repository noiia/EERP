package accounting

import (
	"context"
	"encoding/json"
	"fmt"

	"core/internal/settings"
	"core/orm"
)

// The account_move lists' default Graph layout, seeded in every company
// where the entity has none yet (an admin's own layout, even empty, is never
// touched) and offered by edit mode's "Add default graphs". Config keys are
// graph-widgets.tsx's, as in warehouse/presets.go. Only posted documents
// count: drafts carry no number and cancelled moves are not real business.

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

var accountMoveGraphPreset = []presetTile{
	{ID: "acct-invoiced-by-month", X: 0, Y: 0, W: 24, H: 8, Type: "xy", Title: "Amount invoiced by month", Config: map[string]any{
		"xField": "issue_date", "yField": "amount_total", "aggregate": "sum", "bucket": "month",
		"filters": []map[string]any{
			{"field": "state", "op": "eq", "values": []string{"posted"}},
			{"field": "move_type", "op": "eq", "values": []string{"out_invoice"}},
		},
	}},
	{ID: "acct-bills-by-vendor", X: 0, Y: 8, W: 24, H: 8, Type: "bar", Title: "Bills by vendor", Config: map[string]any{
		"xField": "partner_id", "yField": "amount_total", "aggregate": "sum",
		"filters": []map[string]any{
			{"field": "state", "op": "eq", "values": []string{"posted"}},
			{"field": "move_type", "op": "eq", "values": []string{"in_invoice"}},
		},
	}},
}

// seedGraphPresets runs from Migrate; it skips while the settings or company
// tables don't exist yet (the next boot seeds). Soft-deleted rows count as
// present, so a removed layout stays removed.
func seedGraphPresets(ctx context.Context, db *orm.DB) error {
	var ready bool
	if err := db.QueryRow(ctx, `SELECT to_regclass('app_settings') IS NOT NULL AND to_regclass('company') IS NOT NULL`).Scan(&ready); err != nil || !ready {
		return err
	}
	layout, err := json.Marshal(map[string]any{"tiles": accountMoveGraphPreset})
	if err != nil {
		return err
	}
	if _, err := db.Exec(ctx, `
		INSERT INTO app_settings (tenant_id, company_id, key, value)
		SELECT c.tenant_id, c.id, $1, $2 FROM company c
		WHERE c.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM app_settings s
			WHERE s.tenant_id = c.tenant_id AND s.company_id = c.id AND s.key = $1)`,
		settings.ViewGraphKey("account_move"), string(layout)); err != nil {
		return fmt.Errorf("accounting: seed graph: %w", err)
	}
	return nil
}
