package sale

import (
	"context"
	"testing"

	ormserver "core/orm/server"
)

// rank is generic CRUD, so the MCP catalog discovers it automatically:
// it must appear as a writable integer field of sale_tax.
func TestSaleTaxRankInCatalog(t *testing.T) {
	if err := (&saleModule{}).Register(); err != nil {
		t.Fatalf("register: %v", err)
	}
	for _, m := range ormserver.ModelCatalog(context.Background()) {
		if m.Name != "sale_tax" {
			continue
		}
		for _, f := range m.Fields {
			if f.Column == "rank" {
				if f.Type != "int" {
					t.Errorf("rank type = %q, want int", f.Type)
				}
				if f.ReadOnly {
					t.Error("rank must be writable")
				}
				return
			}
		}
		t.Fatal("sale_tax catalog has no rank field")
	}
	t.Fatal("sale_tax not in catalog")
}
