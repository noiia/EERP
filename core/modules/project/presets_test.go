package project

import "testing"

// TestTaskGraphPreset: distinct ids, no two tiles overlapping, every tile
// naming one indicator.
func TestTaskGraphPreset(t *testing.T) {
	seen := map[string]bool{}
	for i, a := range taskGraphPreset {
		if seen[a.ID] {
			t.Errorf("duplicate id %s", a.ID)
		}
		seen[a.ID] = true
		if src, _ := a.Config["source"].(map[string]any); src == nil || src["key"] == "" {
			t.Errorf("%s names no indicator", a.ID)
		}
		for _, b := range taskGraphPreset[i+1:] {
			if a.X < b.X+b.W && b.X < a.X+a.W && a.Y < b.Y+b.H && b.Y < a.Y+a.H {
				t.Errorf("%s overlaps %s", a.ID, b.ID)
			}
		}
	}
}

// TestRiskGraphPreset: the risk list's default tile counts risks per impact,
// and is registered for seeding.
func TestRiskGraphPreset(t *testing.T) {
	if len(riskGraphPreset) != 1 || riskGraphPreset[0].Type != "pie" || riskGraphPreset[0].Config["groupByField"] != "impact_on" {
		t.Fatalf("risk preset = %+v", riskGraphPreset)
	}
	if len(graphPresets["project_risk"]) != 1 || len(graphPresets["project_task"]) != len(taskGraphPreset) {
		t.Fatalf("graphPresets = %v", graphPresets)
	}
}
