package sale

import (
	"slices"
	"testing"
)

// The default tiles: revenue figures leave out the documents not issued.
func TestDocumentGraphPresets(t *testing.T) {
	for name, tiles := range map[string][]presetTile{"quote": quoteGraphPreset, "invoice": invoiceGraphPreset} {
		ids := map[string]bool{}
		for _, tile := range tiles {
			if ids[tile.ID] {
				t.Errorf("%s: duplicate tile %s", name, tile.ID)
			}
			ids[tile.ID] = true
		}
		for _, id := range []string{"-revenue", "-status", "-customers", "-untaxed", "-taxed", "-count", "-basket"} {
			if !ids[name+id] {
				t.Errorf("%s: missing tile %s", name, name+id)
			}
		}
		revenue := tiles[slices.IndexFunc(tiles, func(p presetTile) bool { return p.ID == name+"-revenue" })]
		filters, _ := revenue.Config["filters"].([]map[string]any)
		if len(filters) != 1 || !slices.Contains(filters[0]["values"].([]string), "draft") {
			t.Errorf("%s revenue filters = %v, want drafts excluded", name, revenue.Config["filters"])
		}
	}
}
