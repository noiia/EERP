package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/settings"
	"core/internal/testdb"
	"core/modules/warehouse"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// The line forms' preview answers what a save would store — price, unit and
// totals with the variant's taxes — and writes nothing.
func TestLineOnChange_PreviewsWithoutWriting(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse", "sale")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{"sale_line_tax", "quote_line_tax", "sale_line", "invoice", "quote_line", "quote",
			"variant_tax", "product_tax", "sale_tax", "product_variant", "product", "product_uoms", "app_settings", "company", "users"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	in := model.BaseModel{TenantID: tenant}
	uoms := orm.MustRepo[warehouse.ProductUoms](app.DB)
	products := orm.MustRepo[warehouse.Product](app.DB)
	variants := orm.MustRepo[warehouse.ProductVariant](app.DB)
	invoices := orm.MustRepo[Invoice](app.DB)
	quotes := orm.MustRepo[Quote](app.DB)
	lines := orm.MustRepo[SaleLine](app.DB)
	h := NewHandler(app.DB, lines, invoices, variants, products, orm.MustRepo[SaleTax](app.DB),
		orm.MustRepo[SaleLineTax](app.DB), orm.MustRepo[ProductTax](app.DB), uoms, settings.NewRepository(app.DB), company.NewRepository(app.DB))
	qh := NewQuoteHandler(app.DB, orm.MustRepo[QuoteLine](app.DB), quotes, variants, products,
		orm.MustRepo[ProductTax](app.DB), orm.MustRepo[SaleTax](app.DB), uoms)

	kg, err := uoms.Create(ctx, warehouse.ProductUoms{BaseModel: in, Name: "Kilogram", Type: "weight", Symbol: "kg"})
	must(t, err)
	product, err := products.Create(ctx, warehouse.Product{BaseModel: in, Name: "Flour", UnitPrice: 10, UomID: &kg.ID})
	must(t, err)
	variant, err := variants.Create(ctx, warehouse.ProductVariant{BaseModel: in, ProductID: product.ID, Name: "Flour 1kg"})
	must(t, err)
	vat, err := orm.MustRepo[SaleTax](app.DB).Create(ctx, SaleTax{BaseModel: in, Name: "VAT", Kind: "percentage", Rate: 0.2})
	must(t, err)
	_, err = orm.MustRepo[VariantTax](app.DB).Create(ctx, VariantTax{BaseModel: in, VariantID: variant.ID, SaleTaxID: vat.ID})
	must(t, err)
	invoice, err := invoices.Create(ctx, Invoice{BaseModel: in, Number: "INV-OC", Status: "draft"})
	must(t, err)
	quote, err := quotes.Create(ctx, Quote{BaseModel: in, Status: "draft"})
	must(t, err)
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`,
		me.UserID, tenant, me.UserID.String()+"@sale.test"); err != nil {
		t.Fatal(err)
	}

	preview := func(handler echo.HandlerFunc, id, body string) (int, map[string]any) {
		rec := serveAs(t, handler, http.MethodPost, body, me, id)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	v := variant.ID.String()
	for _, tt := range []struct {
		name    string
		handler echo.HandlerFunc
		body    string
	}{
		{"invoice line", h.OnChange, `{"invoice_id":"` + invoice.ID.String() + `","variant_id":"` + v + `","quantity":3}`},
		{"quote line", qh.OnChange, `{"quote_id":"` + quote.ID.String() + `","variant_id":"` + v + `","quantity":3}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			code, out := preview(tt.handler, "new", tt.body)
			if code != http.StatusOK {
				t.Fatalf("preview = %d %v", code, out)
			}
			if out["unit_price"] != 10.0 || out["unit"] != "kg" || out["variant_name"] != "Flour 1kg" {
				t.Errorf("preview = %v, want 10 per kg", out)
			}
			if out["subtotal"] != 30.0 || out["total"] != 36.0 {
				t.Errorf("totals = %v / %v, want 30 / 36", out["subtotal"], out["total"])
			}
		})
	}

	// An existing line keeps its own price and taxes until its variant changes.
	line, err := lines.Create(ctx, SaleLine{BaseModel: in, InvoiceID: invoice.ID, VariantID: variant.ID, VariantName: "Flour 1kg", Quantity: 1, UnitPrice: 7, Subtotal: 7, Total: 7})
	must(t, err)
	if code, out := preview(h.OnChange, line.ID.String(), `{"variant_id":"`+v+`","quantity":1}`); code != http.StatusOK || out["unit_price"] != 7.0 || out["total"] != 7.0 {
		t.Errorf("unchanged line preview = %d %v, want its own price and no tax link", code, out)
	}

	var written int
	must(t, app.DB.QueryRow(ctx, `SELECT (SELECT count(*) FROM sale_line WHERE tenant_id = $1) + (SELECT count(*) FROM quote_line WHERE tenant_id = $1)`, tenant).Scan(&written))
	if written != 1 {
		t.Errorf("%d lines in the tenant, want only the one created by the test", written)
	}

	for _, tt := range []struct {
		name, id, body string
		want           int
	}{
		{"no variant yet", "new", `{"invoice_id":"` + invoice.ID.String() + `"}`, http.StatusOK},
		{"bad id", "nope", `{}`, http.StatusBadRequest},
		{"unknown line", uuid.NewString(), `{"variant_id":"` + v + `"}`, http.StatusNotFound},
		{"unknown invoice", "new", `{"invoice_id":"` + uuid.NewString() + `","variant_id":"` + v + `"}`, http.StatusNotFound},
		{"unknown variant", "new", `{"invoice_id":"` + invoice.ID.String() + `","variant_id":"` + uuid.NewString() + `"}`, http.StatusUnprocessableEntity},
		{"malformed", "new", `{`, http.StatusBadRequest},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if code, out := preview(h.OnChange, tt.id, tt.body); code != tt.want {
				t.Errorf("= %d %v, want %d", code, out, tt.want)
			}
			if code, out := preview(qh.OnChange, tt.id, asQuote(tt.body, quote.ID.String(), invoice.ID.String())); code != tt.want {
				t.Errorf("quote = %d %v, want %d", code, out, tt.want)
			}
		})
	}
}

// asQuote turns an invoice line body into a quote line one.
func asQuote(body, quoteID, invoiceID string) string {
	return strings.ReplaceAll(strings.ReplaceAll(body, `"invoice_id"`, `"quote_id"`), invoiceID, quoteID)
}
