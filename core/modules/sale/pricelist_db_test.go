package sale

import (
	"context"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// priceFixture seeds price lists under the workflow fixture's fresh tenant.
type priceFixture struct {
	workflowFixture
	product, variant uuid.UUID
}

func newPriceFixture(t *testing.T) priceFixture {
	t.Helper()
	f := priceFixture{workflowFixture: newWorkflowFixture(t), product: uuid.New(), variant: uuid.New()}
	tenant := f.identity.TenantID
	t.Cleanup(func() {
		for _, table := range []string{"price_list_item", "price_list_client", "price_list", "contact_company", "product_variant", "product"} {
			_, _ = f.db.Exec(context.Background(), `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	return f
}

// list creates a price list with one fixed-price item for the fixture's
// product and returns its id.
func (f priceFixture) list(t *testing.T, tenant uuid.UUID, prio int, start, end *time.Time, price float64, clients ...uuid.UUID) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var id uuid.UUID
	must(t, f.db.QueryRow(ctx, `INSERT INTO price_list (tenant_id, name, active, priority, date_start, date_end)
		VALUES ($1, 'L', true, $2, $3, $4) RETURNING id`, tenant, prio, start, end).Scan(&id))
	if _, err := f.db.Exec(ctx, `INSERT INTO price_list_item (tenant_id, price_list_id, product_id, min_quantity, kind, price)
		VALUES ($1, $2, $3, 0, 'fixed', $4)`, tenant, id, f.product, price); err != nil {
		t.Fatal(err)
	}
	for _, c := range clients {
		if _, err := f.db.Exec(ctx, `INSERT INTO price_list_client (tenant_id, price_list_id, contact_id) VALUES ($1, $2, $3)`, tenant, id, c); err != nil {
			t.Fatal(err)
		}
	}
	return id
}

func (f priceFixture) price(t *testing.T, customer *uuid.UUID, day time.Time) float64 {
	t.Helper()
	p, _, err := linePrice(context.Background(), f.db, f.identity.TenantID, docPricing{CustomerID: customer, Day: day}, f.product, f.variant, 1, 100)
	must(t, err)
	return p
}

func TestLinePrice(t *testing.T) {
	ctx := context.Background()
	day := time.Date(2026, 6, 10, 0, 0, 0, 0, time.UTC)
	at := func(d int) *time.Time { v := time.Date(2026, 6, d, 0, 0, 0, 0, time.UTC); return &v }

	t.Run("general list applies to a customer and to none", func(t *testing.T) {
		f := newPriceFixture(t)
		f.list(t, f.identity.TenantID, 10, nil, nil, 90)
		ada := f.contact(t, "Ada", "")
		if got := f.price(t, &ada, day); got != 90 {
			t.Errorf("customer: %v", got)
		}
		if got := f.price(t, nil, day); got != 90 {
			t.Errorf("no customer: %v", got)
		}
	})

	t.Run("client list: the client, a person of the mapped company, nobody else", func(t *testing.T) {
		f := newPriceFixture(t)
		acme, ada, bob := f.contact(t, "Acme", ""), f.contact(t, "Ada", ""), f.contact(t, "Bob", "")
		if _, err := f.db.Exec(ctx, `INSERT INTO contact_company (tenant_id, contact_id, company_id) VALUES ($1, $2, $3)`, f.identity.TenantID, ada, acme); err != nil {
			t.Fatal(err)
		}
		f.list(t, f.identity.TenantID, 20, nil, nil, 70, acme)
		for name, c := range map[string]*uuid.UUID{"company": &acme, "person": &ada} {
			if got := f.price(t, c, day); got != 70 {
				t.Errorf("%s: %v, want 70", name, got)
			}
		}
		if got := f.price(t, &bob, day); got != 100 {
			t.Errorf("other contact: %v, want base", got)
		}
		if got := f.price(t, nil, day); got != 100 {
			t.Errorf("no customer: %v, want base", got)
		}
	})

	t.Run("timeline bounds are inclusive", func(t *testing.T) {
		f := newPriceFixture(t)
		f.list(t, f.identity.TenantID, 10, at(10), at(10), 80)
		if got := f.price(t, nil, day); got != 80 {
			t.Errorf("on the day: %v", got)
		}
		if got := f.price(t, nil, *at(11)); got != 100 {
			t.Errorf("after: %v", got)
		}
		if got := f.price(t, nil, *at(9)); got != 100 {
			t.Errorf("before: %v", got)
		}
	})

	t.Run("inactive, deleted list, deleted item ignored", func(t *testing.T) {
		f := newPriceFixture(t)
		inactive := f.list(t, f.identity.TenantID, 30, nil, nil, 10)
		deleted := f.list(t, f.identity.TenantID, 30, nil, nil, 20)
		itemGone := f.list(t, f.identity.TenantID, 30, nil, nil, 30)
		f.list(t, f.identity.TenantID, 10, nil, nil, 95)
		_, _ = f.db.Exec(ctx, `UPDATE price_list SET active = false WHERE id = $1`, inactive)
		_, _ = f.db.Exec(ctx, `UPDATE price_list SET deleted_at = now() WHERE id = $1`, deleted)
		_, _ = f.db.Exec(ctx, `UPDATE price_list_item SET deleted_at = now() WHERE price_list_id = $1`, itemGone)
		if got := f.price(t, nil, day); got != 95 {
			t.Errorf("got %v, want the live list's 95", got)
		}
	})

	t.Run("a list whose only client link is deleted is general", func(t *testing.T) {
		f := newPriceFixture(t)
		ada := f.contact(t, "Ada", "")
		id := f.list(t, f.identity.TenantID, 10, nil, nil, 60, ada)
		_, _ = f.db.Exec(ctx, `UPDATE price_list_client SET deleted_at = now() WHERE price_list_id = $1`, id)
		if got := f.price(t, nil, day); got != 60 {
			t.Errorf("got %v, want 60", got)
		}
	})

	t.Run("another tenant's list never applies", func(t *testing.T) {
		f := newPriceFixture(t)
		other := uuid.New()
		t.Cleanup(func() {
			for _, table := range []string{"price_list_item", "price_list"} {
				_, _ = f.db.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, other)
			}
		})
		f.list(t, other, 99, nil, nil, 1)
		if got := f.price(t, nil, day); got != 100 {
			t.Errorf("got %v, want base", got)
		}
	})
}

// captured runs a middleware in front of a handler that answers 201 with the
// body it received.
func captured(mw echo.MiddlewareFunc) echo.HandlerFunc {
	return mw(func(c *echo.Context) error {
		b, _ := io.ReadAll(c.Request().Body)
		return c.JSONBlob(http.StatusCreated, b)
	})
}

func TestPriceListItemRules(t *testing.T) {
	f := newPriceFixture(t)
	ctx := context.Background()
	other := uuid.New()
	if _, err := f.db.Exec(ctx, `INSERT INTO product_variant (id, tenant_id, product_id, name) VALUES ($1, $2, $3, 'A'), ($4, $2, $5, 'B')`,
		f.variant, f.identity.TenantID, f.product, uuid.New(), other); err != nil {
		t.Fatal(err)
	}
	var otherVariant uuid.UUID
	must(t, f.db.QueryRow(ctx, `SELECT id FROM product_variant WHERE product_id = $1`, other).Scan(&otherVariant))
	list := f.list(t, f.identity.TenantID, 10, nil, nil, 1)
	h := NewPriceListHandler(f.db)
	base := `"price_list_id":"` + list.String() + `","product_id":"` + f.product.String() + `"`
	for name, tc := range map[string]struct {
		body string
		want int
	}{
		"bad kind":                {`{` + base + `,"kind":"x","price":1}`, 422},
		"fixed without price":     {`{` + base + `,"kind":"fixed"}`, 422},
		"negative price":          {`{` + base + `,"kind":"fixed","price":-1}`, 422},
		"discount over 100":       {`{` + base + `,"kind":"discount","discount_percent":120}`, 422},
		"negative min":            {`{` + base + `,"kind":"fixed","price":1,"min_quantity":-1}`, 422},
		"other product's variant": {`{` + base + `,"kind":"fixed","price":1,"variant_id":"` + otherVariant.String() + `"}`, 422},
		"valid fixed":             {`{` + base + `,"kind":"fixed","price":1,"variant_id":"` + f.variant.String() + `"}`, 201},
		"valid discount":          {`{` + base + `,"kind":"discount","discount_percent":10,"min_quantity":5}`, 201},
	} {
		t.Run(name, func(t *testing.T) {
			if rec := serveAs(t, captured(h.ValidateItem), http.MethodPost, tc.body, f.identity, ""); rec.Code != tc.want {
				t.Errorf("got %d %s, want %d", rec.Code, rec.Body.String(), tc.want)
			}
		})
	}

	t.Run("PUT validates the merged row", func(t *testing.T) {
		var item uuid.UUID
		must(t, f.db.QueryRow(ctx, `SELECT id FROM price_list_item WHERE price_list_id = $1`, list).Scan(&item))
		if rec := serveAs(t, captured(h.ValidateItem), http.MethodPut, `{"kind":"discount"}`, f.identity, item.String()); rec.Code != 422 {
			t.Errorf("discount with no percent: %d", rec.Code)
		}
		if rec := serveAs(t, captured(h.ValidateItem), http.MethodPut, `{"price":5}`, f.identity, item.String()); rec.Code != 201 {
			t.Errorf("price change: %d %s", rec.Code, rec.Body.String())
		}
	})
}

func TestBumpPriority(t *testing.T) {
	f := newPriceFixture(t)
	ctx := context.Background()
	h := NewPriceListHandler(f.db)
	prio := func(id uuid.UUID) (p *int) {
		must(t, f.db.QueryRow(ctx, `SELECT priority FROM price_list WHERE id = $1`, id).Scan(&p))
		return p
	}
	link := func(list uuid.UUID) {
		c := f.contact(t, "C", "")
		body := `{"price_list_id":"` + list.String() + `","contact_id":"` + c.String() + `"}`
		bump := captured(h.BumpPriority)
		if rec := serveAs(t, bump, http.MethodPost, body, f.identity, ""); rec.Code != 201 {
			t.Fatalf("link: %d", rec.Code)
		}
		if _, err := f.db.Exec(ctx, `INSERT INTO price_list_client (tenant_id, price_list_id, contact_id) VALUES ($1, $2, $3)`, f.identity.TenantID, list, c); err != nil {
			t.Fatal(err)
		}
	}
	fresh := f.list(t, f.identity.TenantID, 10, nil, nil, 1)
	var unset uuid.UUID
	must(t, f.db.QueryRow(ctx, `INSERT INTO price_list (tenant_id, name) VALUES ($1, 'N') RETURNING id`, f.identity.TenantID).Scan(&unset))
	custom := f.list(t, f.identity.TenantID, 15, nil, nil, 1)

	link(fresh)
	link(unset)
	link(custom)
	if p := prio(fresh); p == nil || *p != 20 {
		t.Errorf("first client on a 10 list: %v", p)
	}
	if p := prio(unset); p == nil || *p != 20 {
		t.Errorf("first client on an unset list: %v", p)
	}
	if p := prio(custom); p == nil || *p != 15 {
		t.Errorf("custom priority kept: %v", p)
	}
	_, _ = f.db.Exec(ctx, `UPDATE price_list SET priority = 12 WHERE id = $1`, fresh)
	link(fresh)
	if p := prio(fresh); p == nil || *p != 12 {
		t.Errorf("second client must not bump: %v", p)
	}
}
