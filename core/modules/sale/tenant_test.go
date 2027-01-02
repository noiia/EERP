package sale

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/testdb"
	"core/modules/accounting"
	_ "core/modules/company" // registered for MigrateModules
	_ "core/modules/settings"
	"core/modules/warehouse"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func serveAs(t *testing.T, h echo.HandlerFunc, method, body string, identity auth.Identity, id string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(method, "/", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.SetIdentity(req.Context(), identity))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if id != "" {
		c.SetPathValues(append(c.PathValues(), echo.PathValue{Name: "id", Value: id}))
	}
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

// The quote line overrides read and write through typed repositories,
// which — unlike the generic CRUD layer — don't scope by tenant. A caller
// aiming one at another workspace's row (an id in the path or the body)
// must be refused and leave that row untouched; its own rows keep working.
func TestLineOverrides_AreTenantScoped(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	// auth and company first: warehouse's Migrate reads users, settings' backfills company_id through company's index.
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse", "accounting", "sale")
	owner, intruder := uuid.New(), uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{
			"quote_line_tax", "quote_line", "quote",
			"variant_tax", "account_product_tax", "account_tax", "product_variant", "product", "app_settings",
		} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = ANY($1)`, []uuid.UUID{owner, intruder})
		}
	})

	quoteLines := orm.MustRepo[QuoteLine](app.DB)
	quotes := orm.MustRepo[Quote](app.DB)
	variants := orm.MustRepo[warehouse.ProductVariant](app.DB)
	products := orm.MustRepo[warehouse.Product](app.DB)
	taxes := orm.MustRepo[accounting.AccountTax](app.DB)
	lineTaxes := orm.MustRepo[QuoteLineTax](app.DB)
	uoms := orm.MustRepo[warehouse.ProductUoms](app.DB)
	qh := NewQuoteHandler(app.DB, quoteLines, quotes, variants, products, taxes, uoms)

	in := func(tenant uuid.UUID) model.BaseModel { return model.BaseModel{TenantID: tenant} }
	product, err := products.Create(ctx, warehouse.Product{BaseModel: in(owner), Name: "Desk", UnitPrice: 100})
	must(t, err)
	variant, err := variants.Create(ctx, warehouse.ProductVariant{BaseModel: in(owner), ProductID: product.ID, Name: "Oak"})
	must(t, err)
	total := 100.0
	quote, err := quotes.Create(ctx, Quote{BaseModel: in(owner), Status: "draft", Total: &total})
	must(t, err)
	quoteLine, err := quoteLines.Create(ctx, QuoteLine{
		BaseModel: in(owner), QuoteID: quote.ID, VariantID: variant.ID, VariantName: "Oak", Quantity: 1, UnitPrice: 100, Subtotal: 100, Total: 100,
	})
	must(t, err)
	tax, err := taxes.Create(ctx, accounting.AccountTax{BaseModel: in(owner), Name: "VAT", Kind: "percentage", Rate: 0.2})
	must(t, err)
	link, err := lineTaxes.Create(ctx, QuoteLineTax{BaseModel: in(owner), QuoteLineID: quoteLine.ID, TaxID: tax.ID})
	must(t, err)
	// The intruder's own quote: a line on it may still not use the owner's variant.
	theirQuote, err := quotes.Create(ctx, Quote{BaseModel: in(intruder), Status: "draft"})
	must(t, err)

	them := auth.Identity{TenantID: intruder, UserID: uuid.New()}
	ids := func(pairs ...string) string {
		var b strings.Builder
		b.WriteString("{")
		for i := 0; i < len(pairs); i += 2 {
			if i > 0 {
				b.WriteString(",")
			}
			b.WriteString(`"` + pairs[i] + `":"` + pairs[i+1] + `"`)
		}
		b.WriteString(`,"quantity":5}`)
		return b.String()
	}
	tests := []struct {
		name string
		rec  func() *httptest.ResponseRecorder
		want int
	}{
		{"POST quote line onto their quote", func() *httptest.ResponseRecorder {
			return serveAs(t, qh.Create, http.MethodPost, ids("quote_id", quote.ID.String(), "variant_id", variant.ID.String()), them, "")
		}, http.StatusNotFound},
		{"PUT their quote line", func() *httptest.ResponseRecorder {
			return serveAs(t, qh.Update, http.MethodPut, `{"quantity":99}`, them, quoteLine.ID.String())
		}, http.StatusNotFound},
		{"DELETE their quote line", func() *httptest.ResponseRecorder {
			return serveAs(t, qh.Delete, http.MethodDelete, "", them, quoteLine.ID.String())
		}, http.StatusNotFound},
		{"POST tax link onto their line", func() *httptest.ResponseRecorder {
			return serveAs(t, qh.CreateLineTax, http.MethodPost, `{"quote_line_id":"`+quoteLine.ID.String()+`","sale_tax_id":"`+tax.ID.String()+`"}`, them, "")
		}, http.StatusNotFound},
		{"DELETE their tax link", func() *httptest.ResponseRecorder {
			return serveAs(t, qh.DeleteLineTax, http.MethodDelete, "", them, link.ID.String())
		}, http.StatusNotFound},
		{"POST own quote line using their variant", func() *httptest.ResponseRecorder {
			return serveAs(t, qh.Create, http.MethodPost, ids("quote_id", theirQuote.ID.String(), "variant_id", variant.ID.String()), them, "")
		}, http.StatusUnprocessableEntity},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if rec := tt.rec(); rec.Code != tt.want {
				t.Errorf("from another tenant = %d %s, want %d", rec.Code, rec.Body.String(), tt.want)
			}
		})
	}

	// The owner's rows are exactly as they were.
	gotQuoteLine, err := findOwned(ctx, quoteLines, quoteLine.ID, owner)
	must(t, err)
	if gotQuoteLine.Quantity != 1 || gotQuoteLine.Total != 100 {
		t.Errorf("quote line changed: %+v", gotQuoteLine)
	}
	if _, err := findOwned(ctx, lineTaxes, link.ID, owner); err != nil {
		t.Errorf("tax link was deleted: %v", err)
	}
	gotQuote, err := findOwned(ctx, quotes, quote.ID, owner)
	must(t, err)
	if gotQuote.Total == nil || *gotQuote.Total != 100 {
		t.Errorf("quote total = %v, want 100", gotQuote.Total)
	}
	var written int
	must(t, app.DB.QueryRow(ctx,
		`SELECT (SELECT count(*) FROM quote_line WHERE tenant_id = $1) + (SELECT count(*) FROM quote_line_tax WHERE tenant_id = $1)`, intruder).Scan(&written))
	if written != 0 {
		t.Errorf("%d rows written by the intruder", written)
	}

	// The guard doesn't get in the owner's way.
	us := auth.Identity{TenantID: owner, UserID: uuid.New()}
	if rec := serveAs(t, qh.Create, http.MethodPost, ids("quote_id", quote.ID.String(), "variant_id", variant.ID.String()), us, ""); rec.Code != http.StatusCreated {
		t.Fatalf("owner POST quote line = %d %s", rec.Code, rec.Body.String())
	}
	gotQuote, err = findOwned(ctx, quotes, quote.ID, owner)
	must(t, err)
	if gotQuote.Subtotal == nil || *gotQuote.Subtotal != 600 { // 1×100 + 5×100
		t.Errorf("owner quote subtotal = %v, want 600", gotQuote.Subtotal)
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
