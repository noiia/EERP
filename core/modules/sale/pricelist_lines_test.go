package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"core/internal/auth"
	"core/internal/testdb"
	"core/modules/accounting"
	_ "core/modules/accounting"
	_ "core/modules/contact"
	"core/modules/warehouse"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

type linePricingFixture struct {
	db         *orm.DB
	qh         *QuoteHandler
	me         auth.Identity
	in         model.BaseModel
	quotes     *orm.Repository[Quote]
	product    warehouse.Product
	variant    warehouse.ProductVariant
	customer   uuid.UUID
	clientList uuid.UUID
}

// newLinePricingFixture: a product at 100 with a client list at 70 from 1
// unit and 60 from 10 units, for one customer contact.
func newLinePricingFixture(t *testing.T) linePricingFixture {
	t.Helper()
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "contact", "warehouse", "accounting", "sale")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{
			"price_list_item", "price_list_client", "price_list", "quote_line", "quote",
			"product_variant", "product", "contact", "app_settings", "company", "users",
		} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	f := linePricingFixture{db: app.DB, in: model.BaseModel{TenantID: tenant}}
	products := orm.MustRepo[warehouse.Product](app.DB)
	variants := orm.MustRepo[warehouse.ProductVariant](app.DB)
	f.quotes = orm.MustRepo[Quote](app.DB)
	uoms := orm.MustRepo[warehouse.ProductUoms](app.DB)
	f.qh = NewQuoteHandler(app.DB, orm.MustRepo[QuoteLine](app.DB), f.quotes, variants, products,
		orm.MustRepo[accounting.AccountTax](app.DB), uoms).WithPriceLists(app.DB)
	var err error
	f.product, err = products.Create(ctx, warehouse.Product{BaseModel: f.in, Name: "Desk", UnitPrice: 100})
	must(t, err)
	f.variant, err = variants.Create(ctx, warehouse.ProductVariant{BaseModel: f.in, ProductID: f.product.ID, Name: "Desk"})
	must(t, err)
	f.me = auth.Identity{TenantID: tenant, UserID: uuid.New()}
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`, f.me.UserID, tenant, f.me.UserID.String()+"@sale.test"); err != nil {
		t.Fatal(err)
	}
	must(t, app.DB.QueryRow(ctx, `INSERT INTO contact (tenant_id, name) VALUES ($1, 'Acme') RETURNING id`, tenant).Scan(&f.customer))
	must(t, app.DB.QueryRow(ctx, `INSERT INTO price_list (tenant_id, name, priority) VALUES ($1, 'Acme', 20) RETURNING id`, tenant).Scan(&f.clientList))
	for _, it := range [][2]float64{{0, 70}, {10, 60}} {
		if _, err := app.DB.Exec(ctx, `INSERT INTO price_list_item (tenant_id, price_list_id, product_id, min_quantity, kind, price) VALUES ($1, $2, $3, $4, 'fixed', $5)`,
			tenant, f.clientList, f.product.ID, it[0], it[1]); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := app.DB.Exec(ctx, `INSERT INTO price_list_client (tenant_id, price_list_id, contact_id) VALUES ($1, $2, $3)`, tenant, f.clientList, f.customer); err != nil {
		t.Fatal(err)
	}
	return f
}

func decodeLine(t *testing.T, body []byte) (price float64, list *string, locked any) {
	t.Helper()
	var m map[string]any
	must(t, json.Unmarshal(body, &m))
	if s, ok := m["price_list_id"].(string); ok {
		list = &s
	}
	return m["unit_price"].(float64), list, m["price_locked"]
}

func TestLinePricing(t *testing.T) {
	ctx := context.Background()

	t.Run("quote line: client price, then a quantity break", func(t *testing.T) {
		f := newLinePricingFixture(t)
		q, err := f.quotes.Create(ctx, Quote{BaseModel: f.in, Status: "draft", CustomerID: &f.customer})
		must(t, err)
		rec := serveAs(t, f.qh.Create, http.MethodPost, `{"quote_id":"`+q.ID.String()+`","variant_id":"`+f.variant.ID.String()+`","quantity":2}`, f.me, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
		}
		price, list, _ := decodeLine(t, rec.Body.Bytes())
		if price != 70 || list == nil || *list != f.clientList.String() {
			t.Fatalf("created at %v from %v, want 70 from the client list", price, list)
		}
		var id map[string]any
		must(t, json.Unmarshal(rec.Body.Bytes(), &id))
		rec = serveAs(t, f.qh.Update, http.MethodPut, `{"quantity":12}`, f.me, id["id"].(string))
		if price, _, _ := decodeLine(t, rec.Body.Bytes()); price != 60 {
			t.Errorf("12 units: %v, want 60", price)
		}
	})

	t.Run("quote without a customer: base price", func(t *testing.T) {
		f := newLinePricingFixture(t)
		q, err := f.quotes.Create(ctx, Quote{BaseModel: f.in, Status: "draft"})
		must(t, err)
		rec := serveAs(t, f.qh.Create, http.MethodPost, `{"quote_id":"`+q.ID.String()+`","variant_id":"`+f.variant.ID.String()+`","quantity":2}`, f.me, "")
		if price, list, _ := decodeLine(t, rec.Body.Bytes()); price != 100 || list != nil {
			t.Errorf("got %v from %v, want base", price, list)
		}
	})

	t.Run("a draft line save that changes nothing keeps its price", func(t *testing.T) {
		f := newLinePricingFixture(t)
		q, err := f.quotes.Create(ctx, Quote{BaseModel: f.in, Status: "draft", CustomerID: &f.customer})
		must(t, err)
		rec := serveAs(t, f.qh.Create, http.MethodPost, `{"quote_id":"`+q.ID.String()+`","variant_id":"`+f.variant.ID.String()+`","quantity":2}`, f.me, "")
		var line map[string]any
		must(t, json.Unmarshal(rec.Body.Bytes(), &line))
		_, _ = f.db.Exec(ctx, `UPDATE price_list_item SET price = 50 WHERE price_list_id = $1 AND min_quantity = 0`, f.clientList)
		rec = serveAs(t, f.qh.Update, http.MethodPut, `{"quantity":2}`, f.me, line["id"].(string))
		if price, _, _ := decodeLine(t, rec.Body.Bytes()); price != 70 {
			t.Errorf("got %v, want the kept 70 (list edits need Update prices)", price)
		}
	})

}
