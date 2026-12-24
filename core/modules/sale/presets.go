package sale

import "core/internal/settings"

// The quote and invoice lists' default Graph tiles, offered by the Graph edit
// mode's "Add default graphs" (never seeded). Revenue, basket and totals count
// only issued documents: drafts and cancelled/declined/expired ones are left out
// by each tile's own filter.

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

func documentGraphPreset(prefix string, excluded []string) []presetTile {
	issued := []map[string]any{{"field": "status", "op": "nin", "values": excluded}}
	cfg := func(c map[string]any) map[string]any {
		c["filters"] = issued
		return c
	}
	return []presetTile{
		{ID: prefix + "-count", X: 0, Y: 0, W: 6, H: 4, Type: "stat", Title: "Documents", Config: map[string]any{"field": "total", "aggregate": "count"}},
		{ID: prefix + "-untaxed", X: 6, Y: 0, W: 6, H: 4, Type: "stat", Title: "Total excl. tax", Config: cfg(map[string]any{"field": "subtotal", "aggregate": "sum"})},
		{ID: prefix + "-taxed", X: 12, Y: 0, W: 6, H: 4, Type: "stat", Title: "Total incl. tax", Config: cfg(map[string]any{"field": "total", "aggregate": "sum"})},
		{ID: prefix + "-basket", X: 18, Y: 0, W: 6, H: 4, Type: "stat", Title: "Average basket", Config: cfg(map[string]any{"field": "total", "aggregate": "avg"})},
		{ID: prefix + "-revenue", X: 0, Y: 4, W: 24, H: 8, Type: "xy", Title: "Revenue per month", Config: cfg(map[string]any{"xField": "created_at", "yField": "total", "aggregate": "sum", "bucket": "month"})},
		{ID: prefix + "-status", X: 0, Y: 12, W: 12, H: 8, Type: "pie", Title: "By status", Config: map[string]any{"groupByField": "status"}},
		{ID: prefix + "-customers", X: 12, Y: 12, W: 12, H: 8, Type: "bar", Title: "Top customers", Config: cfg(map[string]any{"xField": "customer_id", "yField": "total", "aggregate": "sum"})},
	}
}

var (
	quoteGraphPreset   = documentGraphPreset("quote", []string{"draft", "declined", "expired"})
	invoiceGraphPreset = documentGraphPreset("invoice", []string{"draft", "cancelled"})
)

func registerGraphPresets() error {
	if err := settings.RegisterGraphPreset("quote", quoteGraphPreset); err != nil {
		return err
	}
	return settings.RegisterGraphPreset("invoice", invoiceGraphPreset)
}
