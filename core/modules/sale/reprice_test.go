package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"core/internal/company"
	"core/internal/settings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// repriceFixture: the line pricing fixture plus a workflow handler. Its
// client list is moved out of the way first, so a test adds the lists it
// needs after the lines exist.
type repriceFixture struct {
	linePricingFixture
	w *WorkflowHandler
}

func newRepriceFixture(t *testing.T) repriceFixture {
	t.Helper()
	f := repriceFixture{linePricingFixture: newLinePricingFixture(t)}
	f.w = NewWorkflowHandler(f.db, company.NewRepository(f.db), settings.NewRepository(f.db), nil)
	f.setListActive(t, false)
	return f
}

func (f repriceFixture) setListActive(t *testing.T, on bool) {
	t.Helper()
	if _, err := f.db.Exec(context.Background(), `UPDATE price_list SET active = $1 WHERE id = $2`, on, f.clientList); err != nil {
		t.Fatal(err)
	}
}

// quoteWithLine creates a draft quote for the customer with one 2-unit line.
func (f repriceFixture) quoteWithLine(t *testing.T, extra string) (uuid.UUID, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	var q uuid.UUID
	must(t, f.db.QueryRow(ctx, `INSERT INTO quote (tenant_id, number, status, customer_id, customer_name, customer_email, subject,
		payment_method, payment_terms, legal_notice`+extraCols(extra)+`)
		VALUES ($1, $2, 'draft', $3, 'Acme', '', '', '', '', ''`+extraVals(extra)+`) RETURNING id`,
		f.in.TenantID, "Q-"+uuid.NewString()[:8], f.customer).Scan(&q))
	rec := serveAs(t, f.qh.Create, http.MethodPost, `{"quote_id":"`+q.String()+`","variant_id":"`+f.variant.ID.String()+`","quantity":2}`, f.me, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("line: %d %s", rec.Code, rec.Body.String())
	}
	var line map[string]any
	must(t, json.Unmarshal(rec.Body.Bytes(), &line))
	return q, uuid.MustParse(line["id"].(string))
}

// extra is "pricing:delivery,delivery:2026-07-01" style, kept tiny on purpose.
func extraCols(extra string) string {
	if extra == "" {
		return ""
	}
	return ", pricing_date, delivery_date"
}

func extraVals(extra string) string {
	if extra == "" {
		return ""
	}
	return ", 'delivery', '" + extra + "'"
}

func (f repriceFixture) unitPrice(t *testing.T, line uuid.UUID) float64 {
	t.Helper()
	var p float64
	must(t, f.db.QueryRow(context.Background(), `SELECT unit_price FROM quote_line WHERE id = $1`, line).Scan(&p))
	return p
}

func (f repriceFixture) total(t *testing.T, q uuid.UUID) float64 {
	t.Helper()
	var v float64
	must(t, f.db.QueryRow(context.Background(), `SELECT total FROM quote WHERE id = $1`, q).Scan(&v))
	return v
}

func TestReprice(t *testing.T) {
	ctx := context.Background()

	t.Run("update prices picks up a list created after the lines", func(t *testing.T) {
		f := newRepriceFixture(t)
		q, line := f.quoteWithLine(t, "")
		if got := f.unitPrice(t, line); got != 100 {
			t.Fatalf("before: %v", got)
		}
		f.setListActive(t, true)
		rec := serveAs(t, f.w.RepriceQuote, http.MethodPost, "", f.me, q.String())
		if rec.Code != http.StatusOK {
			t.Fatalf("reprice: %d %s", rec.Code, rec.Body.String())
		}
		if got := f.unitPrice(t, line); got != 70 {
			t.Errorf("after: %v, want 70", got)
		}
		if got := f.total(t, q); got != 140 {
			t.Errorf("total: %v, want 140", got)
		}
	})

	t.Run("update prices on a confirmed quote is 409 NOT_DRAFT", func(t *testing.T) {
		f := newRepriceFixture(t)
		q, _ := f.quoteWithLine(t, "")
		_, _ = f.db.Exec(ctx, `UPDATE quote SET status = 'confirmed' WHERE id = $1`, q)
		rec := serveAs(t, f.w.RepriceQuote, http.MethodPost, "", f.me, q.String())
		if rec.Code != http.StatusConflict || !json.Valid(rec.Body.Bytes()) || !strings.Contains(rec.Body.String(), "NOT_DRAFT") {
			t.Errorf("got %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("update prices on another tenant's quote is 404", func(t *testing.T) {
		f := newRepriceFixture(t)
		q, _ := f.quoteWithLine(t, "")
		stranger := f.me
		stranger.TenantID, stranger.UserID = uuid.New(), uuid.New()
		if rec := serveAs(t, f.w.RepriceQuote, http.MethodPost, "", stranger, q.String()); rec.Code != http.StatusNotFound {
			t.Errorf("got %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("confirm re-prices", func(t *testing.T) {
		f := newRepriceFixture(t)
		q, line := f.quoteWithLine(t, "")
		f.setListActive(t, true)
		if rec := serveAs(t, f.w.ConfirmQuote, http.MethodPost, "", f.me, q.String()); rec.Code != http.StatusOK {
			t.Fatalf("confirm: %d %s", rec.Code, rec.Body.String())
		}
		if got := f.unitPrice(t, line); got != 70 {
			t.Errorf("confirmed at %v, want 70", got)
		}
	})

	t.Run("delivery pricing uses the delivery date's lists", func(t *testing.T) {
		f := newRepriceFixture(t)
		// A promotion valid only in July; today is outside it.
		var promo uuid.UUID
		must(t, f.db.QueryRow(ctx, `INSERT INTO price_list (tenant_id, name, priority, date_start, date_end) VALUES ($1, 'July', 30, '2099-07-01', '2099-07-31') RETURNING id`, f.in.TenantID).Scan(&promo))
		if _, err := f.db.Exec(ctx, `INSERT INTO price_list_item (tenant_id, price_list_id, product_id, min_quantity, kind, discount_percent) VALUES ($1, $2, $3, 0, 'discount', 50)`, f.in.TenantID, promo, f.product.ID); err != nil {
			t.Fatal(err)
		}
		q, line := f.quoteWithLine(t, "2099-07-14")
		if got := f.unitPrice(t, line); got != 50 {
			t.Errorf("line on a July delivery: %v, want 50", got)
		}
		if rec := serveAs(t, f.w.ConfirmQuote, http.MethodPost, "", f.me, q.String()); rec.Code != http.StatusOK {
			t.Fatalf("confirm: %d", rec.Code)
		}
		if got := f.unitPrice(t, line); got != 50 {
			t.Errorf("confirmed: %v, want 50", got)
		}
	})

	t.Run("a customer change re-prices a draft, not a confirmed quote", func(t *testing.T) {
		f := newRepriceFixture(t)
		f.setListActive(t, true)
		other := uuid.New()
		_, _ = f.db.Exec(ctx, `INSERT INTO contact (id, tenant_id, name) VALUES ($1, $2, 'Bob')`, other, f.in.TenantID)
		draft, draftLine := f.quoteWithLine(t, "")
		confirmed, confirmedLine := f.quoteWithLine(t, "")
		_, _ = f.db.Exec(ctx, `UPDATE quote SET status = 'confirmed' WHERE id = $1`, confirmed)
		for _, q := range []uuid.UUID{draft, confirmed} {
			// the generic update itself, stood in by a direct write
			updated := func(c *echo.Context) error {
				_, err := f.db.Exec(ctx, `UPDATE quote SET customer_id = $1 WHERE id = $2`, other, q)
				if err != nil {
					return err
				}
				return c.JSON(http.StatusOK, map[string]any{})
			}
			body := `{"customer_id":"` + other.String() + `"}`
			if rec := serveAs(t, f.w.GuardQuote(updated), http.MethodPut, body, f.me, q.String()); rec.Code != http.StatusOK {
				t.Fatalf("put: %d %s", rec.Code, rec.Body.String())
			}
		}
		if got := f.unitPrice(t, draftLine); got != 100 {
			t.Errorf("draft line after the customer left the list: %v, want 100", got)
		}
		if got := f.unitPrice(t, confirmedLine); got != 70 {
			t.Errorf("confirmed line: %v, want the kept 70", got)
		}
	})

	t.Run("a save that leaves customer and dates as they are does not re-price", func(t *testing.T) {
		f := newRepriceFixture(t)
		q, line := f.quoteWithLine(t, "")
		f.setListActive(t, true) // a list edit after the line was priced
		// The form sends the whole draft: same customer, a note changed.
		updated := func(c *echo.Context) error {
			_, err := f.db.Exec(ctx, `UPDATE quote SET payment_terms = 'net 30' WHERE id = $1`, q)
			if err != nil {
				return err
			}
			return c.JSON(http.StatusOK, map[string]any{})
		}
		body := `{"customer_id":"` + f.customer.String() + `","delivery_date":null,"pricing_date":null,"payment_terms":"net 30"}`
		if rec := serveAs(t, f.w.GuardQuote(updated), http.MethodPut, body, f.me, q.String()); rec.Code != http.StatusOK {
			t.Fatalf("put: %d %s", rec.Code, rec.Body.String())
		}
		if got := f.unitPrice(t, line); got != 100 {
			t.Errorf("re-priced to %v by an unrelated save, want 100", got)
		}
	})

	t.Run("pricing_date must be now or delivery", func(t *testing.T) {
		f := newRepriceFixture(t)
		q, _ := f.quoteWithLine(t, "")
		ok := func(c *echo.Context) error { return c.JSON(http.StatusOK, map[string]any{}) }
		if rec := serveAs(t, f.w.GuardQuote(ok), http.MethodPut, `{"pricing_date":"later"}`, f.me, q.String()); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("PUT: %d", rec.Code)
		}
		if rec := serveAs(t, f.w.NumberQuote(ok), http.MethodPost, `{"pricing_date":"later"}`, f.me, ""); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("POST: %d", rec.Code)
		}
	})
}

func TestAcceptLocks(t *testing.T) {
	ctx := context.Background()
	f := newRepriceFixture(t)
	f.setListActive(t, true)
	q, _ := f.quoteWithLine(t, "2099-07-14")
	_, _ = f.db.Exec(ctx, `UPDATE quote SET status = 'sent' WHERE id = $1`, q)
	rec := serveAs(t, f.w.AcceptQuote, http.MethodPost, "", f.me, q.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("accept: %d %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		InvoiceID uuid.UUID `json:"invoice_id"`
	}
	must(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	t.Cleanup(func() { _, _ = f.db.Exec(ctx, `DELETE FROM sale_sequence WHERE tenant_id = $1`, f.in.TenantID) })
	var price float64
	var list *uuid.UUID
	var locked *bool
	must(t, f.db.QueryRow(ctx, `SELECT unit_price, price_list_id, price_locked FROM sale_line WHERE invoice_id = $1`, resp.InvoiceID).Scan(&price, &list, &locked))
	if price != 70 || list == nil || *list != f.clientList || locked == nil || !*locked {
		t.Errorf("invoice line %v from %v locked %v", price, list, locked)
	}
	var mode *string
	var delivery *time.Time
	must(t, f.db.QueryRow(ctx, `SELECT pricing_date, delivery_date FROM invoice WHERE id = $1`, resp.InvoiceID).Scan(&mode, &delivery))
	if mode == nil || *mode != "delivery" || delivery == nil {
		t.Errorf("invoice pricing %v / %v, want the quote's", mode, delivery)
	}
	// Update prices on the draft invoice leaves the quoted line alone.
	_, _ = f.db.Exec(ctx, `UPDATE price_list SET active = false WHERE id = $1`, f.clientList)
	if rec := serveAs(t, f.w.RepriceInvoice, http.MethodPost, "", f.me, resp.InvoiceID.String()); rec.Code != http.StatusOK {
		t.Fatalf("reprice invoice: %d %s", rec.Code, rec.Body.String())
	}
	must(t, f.db.QueryRow(ctx, `SELECT unit_price FROM sale_line WHERE invoice_id = $1`, resp.InvoiceID).Scan(&price))
	if price != 70 {
		t.Errorf("locked line re-priced to %v", price)
	}
}
