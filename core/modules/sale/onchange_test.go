package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"core/internal/auth"
	"core/internal/testdb"
	"core/modules/accounting"
	"core/modules/warehouse"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

// The quote line form's preview answers what a save would store — price, unit
// and totals with the variant's taxes — and writes nothing.
func TestLineOnChange_PreviewsWithoutWriting(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse", "accounting", "sale")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{"quote_line_tax", "quote_line", "quote",
			"variant_tax", "account_product_tax", "account_tax", "product_variant", "product", "product_uoms", "app_settings", "company", "users"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	in := model.BaseModel{TenantID: tenant}
	uoms := orm.MustRepo[warehouse.ProductUoms](app.DB)
	products := orm.MustRepo[warehouse.Product](app.DB)
	variants := orm.MustRepo[warehouse.ProductVariant](app.DB)
	quotes := orm.MustRepo[Quote](app.DB)
	taxes := orm.MustRepo[accounting.AccountTax](app.DB)
	qh := NewQuoteHandler(app.DB, orm.MustRepo[QuoteLine](app.DB), quotes, variants, products, taxes, uoms)

	kg, err := uoms.Create(ctx, warehouse.ProductUoms{BaseModel: in, Name: "Kilogram", Type: "weight", Symbol: "kg"})
	must(t, err)
	product, err := products.Create(ctx, warehouse.Product{BaseModel: in, Name: "Flour", UnitPrice: 10, UomID: &kg.ID})
	must(t, err)
	variant, err := variants.Create(ctx, warehouse.ProductVariant{BaseModel: in, ProductID: product.ID, Name: "Flour 1kg"})
	must(t, err)
	vat, err := taxes.Create(ctx, accounting.AccountTax{BaseModel: in, Name: "VAT", Kind: "percentage", Rate: 0.2})
	must(t, err)
	_, err = orm.MustRepo[VariantTax](app.DB).Create(ctx, VariantTax{BaseModel: in, VariantID: variant.ID, TaxID: vat.ID})
	must(t, err)
	quote, err := quotes.Create(ctx, Quote{BaseModel: in, Status: "draft"})
	must(t, err)
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`,
		me.UserID, tenant, me.UserID.String()+"@sale.test"); err != nil {
		t.Fatal(err)
	}

	preview := func(id, body string) (int, map[string]any) {
		rec := serveAs(t, qh.OnChange, http.MethodPost, body, me, id)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	v := variant.ID.String()
	if code, out := preview("new", `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","quantity":3}`); code != http.StatusOK ||
		out["unit_price"] != 10.0 || out["unit"] != "kg" || out["variant_name"] != "Flour 1kg" ||
		out["subtotal"] != 30.0 || out["total"] != 36.0 {
		t.Errorf("preview = %d %v, want 10 per kg, 30 / 36", code, out)
	}

	// A new line's chosen taxes (tax_ids, ids or records) replace the variant's,
	// in the preview and at creation; the preview names them for the form.
	eco, err := taxes.Create(ctx, accounting.AccountTax{BaseModel: in, Name: "Eco", Kind: "fixed", Amount: 1})
	must(t, err)
	chosen := `,"tax_ids":[{"id":"` + eco.ID.String() + `","name":"Eco"},"` + eco.ID.String() + `"]`
	if code, out := preview("new", `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","quantity":3`+chosen+`}`); code != http.StatusOK ||
		out["total"] != 31.0 || len(out["tax_ids"].([]any)) != 1 || out["tax_ids"].([]any)[0].(map[string]any)["name"] != "Eco" {
		t.Errorf("chosen preview = %d %v, want Eco only: 30 + 1", code, out)
	}
	if code, out := preview("new", `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","quantity":3}`); code != http.StatusOK ||
		len(out["tax_ids"].([]any)) != 1 {
		t.Errorf("default taxes = %d %v, want the variant's VAT", code, out)
	}
	if code, out := preview("new", `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","quantity":3,"tax_ids":[]}`); code != http.StatusOK || out["total"] != 30.0 {
		t.Errorf("no tax chosen = %d %v, want 30", code, out)
	}
	if code, _ := preview("new", `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","tax_ids":["`+uuid.NewString()+`"]}`); code != http.StatusUnprocessableEntity {
		t.Errorf("unknown tax = %d, want 422", code)
	}
	if code, _ := preview("new", `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","tax_ids":[7]}`); code != http.StatusBadRequest {
		t.Errorf("malformed tax_ids = %d, want 400", code)
	}

	// An existing line keeps its own price and taxes until its variant changes.
	line, err := orm.MustRepo[QuoteLine](app.DB).Create(ctx, QuoteLine{BaseModel: in, QuoteID: quote.ID, VariantID: variant.ID, VariantName: "Flour 1kg", Quantity: 1, UnitPrice: 7, Subtotal: 7, Total: 7})
	must(t, err)
	if code, out := preview(line.ID.String(), `{"variant_id":"`+v+`","quantity":1}`); code != http.StatusOK || out["unit_price"] != 7.0 || out["total"] != 7.0 {
		t.Errorf("unchanged line preview = %d %v, want its own price and no tax link", code, out)
	}
	if _, out := preview(line.ID.String(), `{"variant_id":"`+v+`","quantity":1,"tax_ids":["`+eco.ID.String()+`"]}`); out["total"] != 7.0 || out["tax_ids"] != nil {
		t.Errorf("an existing line ignores tax_ids: %v", out)
	}

	var written int
	must(t, app.DB.QueryRow(ctx, `SELECT count(*) FROM quote_line WHERE tenant_id = $1`, tenant).Scan(&written))
	if written != 1 {
		t.Errorf("%d lines in the tenant, want only the one created by the test", written)
	}

	for _, tt := range []struct {
		name, id, body string
		want           int
	}{
		{"no variant yet", "new", `{"quote_id":"` + quote.ID.String() + `"}`, http.StatusOK},
		{"bad id", "nope", `{}`, http.StatusBadRequest},
		{"unknown line", uuid.NewString(), `{"variant_id":"` + v + `"}`, http.StatusNotFound},
		{"unknown quote", "new", `{"quote_id":"` + uuid.NewString() + `","variant_id":"` + v + `"}`, http.StatusNotFound},
		{"unknown variant", "new", `{"quote_id":"` + quote.ID.String() + `","variant_id":"` + uuid.NewString() + `"}`, http.StatusUnprocessableEntity},
		{"malformed", "new", `{`, http.StatusBadRequest},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if code, out := preview(tt.id, tt.body); code != tt.want {
				t.Errorf("= %d %v, want %d", code, out, tt.want)
			}
		})
	}
}

// A quote line created with tax_ids is linked to exactly those taxes, not its variant's.
func TestLineCreate_TakesChosenTaxes(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse", "accounting", "sale")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{"quote_line_tax", "quote_line", "quote",
			"variant_tax", "account_product_tax", "account_tax", "product_variant", "product", "app_settings", "company", "users"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	in := model.BaseModel{TenantID: tenant}
	products := orm.MustRepo[warehouse.Product](app.DB)
	variants := orm.MustRepo[warehouse.ProductVariant](app.DB)
	taxRepo := orm.MustRepo[accounting.AccountTax](app.DB)
	uoms := orm.MustRepo[warehouse.ProductUoms](app.DB)
	qh := NewQuoteHandler(app.DB, orm.MustRepo[QuoteLine](app.DB), orm.MustRepo[Quote](app.DB), variants, products, taxRepo, uoms)
	product, err := products.Create(ctx, warehouse.Product{BaseModel: in, Name: "Box", UnitPrice: 10})
	must(t, err)
	variant, err := variants.Create(ctx, warehouse.ProductVariant{BaseModel: in, ProductID: product.ID, Name: "Box"})
	must(t, err)
	vat, err := taxRepo.Create(ctx, accounting.AccountTax{BaseModel: in, Name: "VAT", Kind: "percentage", Rate: 0.2})
	must(t, err)
	_, err = orm.MustRepo[accounting.AccountProductTax](app.DB).Create(ctx, accounting.AccountProductTax{BaseModel: in, ProductID: product.ID, TaxID: vat.ID})
	must(t, err)
	low, err := taxRepo.Create(ctx, accounting.AccountTax{BaseModel: in, Name: "VAT 5.5%", Kind: "percentage", Rate: 0.055})
	must(t, err)
	quote, err := orm.MustRepo[Quote](app.DB).Create(ctx, Quote{BaseModel: in, Status: "draft"})
	must(t, err)
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`,
		me.UserID, tenant, me.UserID.String()+"@sale.test"); err != nil {
		t.Fatal(err)
	}
	v := variant.ID.String()
	links := func(line string) []string {
		var names []string
		rows, err := app.DB.Query(ctx, `SELECT t.name FROM quote_line_tax l JOIN account_tax t ON t.id = l.sale_tax_id
			WHERE l.quote_line_id = $1 AND l.deleted_at IS NULL ORDER BY t.name`, line)
		must(t, err)
		defer rows.Close()
		for rows.Next() {
			var n string
			must(t, rows.Scan(&n))
			names = append(names, n)
		}
		return names
	}
	for _, tt := range []struct {
		name, taxIDs string
		total        float64
		want         string
	}{
		{"chosen", `,"tax_ids":[{"id":"` + low.ID.String() + `"}]`, 10.55, "VAT 5.5%"},
		{"none chosen", `,"tax_ids":[]`, 10, ""},
		{"absent: the variant's", ``, 12, "VAT"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := serveAs(t, qh.Create, http.MethodPost, `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","quantity":1`+tt.taxIDs+`}`, me, "")
			var out map[string]any
			_ = json.Unmarshal(rec.Body.Bytes(), &out)
			if rec.Code != http.StatusCreated || out["total"] != tt.total {
				t.Fatalf("create = %d %v, want total %v", rec.Code, out, tt.total)
			}
			if got := joinNames(links(out["id"].(string))); got != tt.want {
				t.Errorf("quote_line_tax links = %q, want %q", got, tt.want)
			}
		})
	}
	if rec := serveAs(t, qh.Create, http.MethodPost, `{"quote_id":"`+quote.ID.String()+`","variant_id":"`+v+`","tax_ids":["`+uuid.NewString()+`"]}`, me, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("unknown tax = %d, want 422", rec.Code)
	}
}

func joinNames(names []string) string {
	out := ""
	for i, n := range names {
		if i > 0 {
			out += ","
		}
		out += n
	}
	return out
}
