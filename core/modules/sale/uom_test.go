package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"core/internal/auth"
	"core/internal/testdb"
	"core/modules/accounting"
	_ "core/modules/auth"
	_ "core/modules/company"
	"core/modules/warehouse"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

// A quote line's unit of measure is the one it names, else its product's;
// the line items table's `unit` column prints its symbol (else its name). A
// unit the line names must exist; a product's vanished unit is just dropped.
func TestLineUnit_FollowsTheLineThenTheProduct(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse", "accounting", "sale")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{
			"quote_line_tax", "quote_line", "quote",
			"variant_tax", "account_product_tax", "account_tax",
			"product_variant", "product", "product_uoms", "app_settings", "company", "users",
		} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})

	uoms := orm.MustRepo[warehouse.ProductUoms](app.DB)
	products := orm.MustRepo[warehouse.Product](app.DB)
	variants := orm.MustRepo[warehouse.ProductVariant](app.DB)
	quotes := orm.MustRepo[Quote](app.DB)
	qh := NewQuoteHandler(app.DB, orm.MustRepo[QuoteLine](app.DB), quotes, variants, products,
		orm.MustRepo[accounting.AccountTax](app.DB), uoms)

	in := model.BaseModel{TenantID: tenant}
	kg, err := uoms.Create(ctx, warehouse.ProductUoms{BaseModel: in, Name: "Kilogram", Type: "weight", Symbol: "kg"})
	must(t, err)
	piece, err := uoms.Create(ctx, warehouse.ProductUoms{BaseModel: in, Name: "Piece", Type: "piece"})
	must(t, err)
	sold := func(uom *uuid.UUID) warehouse.ProductVariant {
		product, err := products.Create(ctx, warehouse.Product{BaseModel: in, Name: "Flour", UnitPrice: 2, UomID: uom})
		must(t, err)
		variant, err := variants.Create(ctx, warehouse.ProductVariant{BaseModel: in, ProductID: product.ID, Name: "Flour"})
		must(t, err)
		return variant
	}
	inKg := sold(&kg.ID)
	gone := uuid.New()
	inGoneUnit := sold(&gone)
	quote, err := quotes.Create(ctx, Quote{BaseModel: in, Status: "draft"})
	must(t, err)
	// A real user: pricing a line resolves the tax mode through their active company.
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`,
		me.UserID, tenant, me.UserID.String()+"@sale.test"); err != nil {
		t.Fatal(err)
	}

	line := func(variant uuid.UUID, uom string) string {
		body := `{"quote_id":"` + quote.ID.String() + `","variant_id":"` + variant.String() + `","quantity":1`
		if uom != "" {
			body += `,"uom_id":"` + uom + `"`
		}
		return body + "}"
	}
	tests := []struct {
		name     string
		body     string
		wantCode int
		wantUnit string
		wantUom  string
	}{
		{"no unit on the line: the product's, printed as its symbol", line(inKg.ID, ""), http.StatusCreated, "kg", kg.ID.String()},
		{"the line's own unit wins, printed as its name without a symbol", line(inKg.ID, piece.ID.String()), http.StatusCreated, "Piece", piece.ID.String()},
		{"a unit the line names must exist", line(inKg.ID, uuid.NewString()), http.StatusUnprocessableEntity, "", ""},
		{"a product's vanished unit is dropped, not an error", line(inGoneUnit.ID, ""), http.StatusCreated, "", ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rec := serveAs(t, qh.Create, http.MethodPost, tc.body, me, "")
			var out map[string]any
			_ = json.Unmarshal(rec.Body.Bytes(), &out)
			if rec.Code != tc.wantCode {
				t.Fatalf("status = %d, want %d (body %v)", rec.Code, tc.wantCode, out)
			}
			if rec.Code != http.StatusCreated {
				return
			}
			if got, _ := out["unit"].(string); got != tc.wantUnit {
				t.Errorf("unit = %q, want %q", got, tc.wantUnit)
			}
			got, _ := out["uom_id"].(string)
			if got != tc.wantUom {
				t.Errorf("uom_id = %q, want %q", got, tc.wantUom)
			}
		})
	}
}
