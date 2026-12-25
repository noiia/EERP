package sale

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"testing"

	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
)

// A document's lines are read together: each must still get its own product's
// price, its own quantity break and its own taxes, on every whole-document action.
func TestDocumentLinesKeepTheirOwnFigures(t *testing.T) {
	ctx := context.Background()
	f := newRepriceFixture(t)
	f.setListActive(t, true) // f.product: 70 from 1, 60 from 10
	tenant := f.in.TenantID
	t.Cleanup(func() {
		for _, table := range []string{"sale_sequence", "chatter_message", "quote_line_tax", "product_tax", "variant_tax", "sale_tax"} {
			_, _ = f.db.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := f.db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	tax := func(rate float64) uuid.UUID {
		row, err := orm.MustRepo[SaleTax](f.db).Create(ctx, SaleTax{TenantID: tenant, Name: "T", Kind: "percentage", Rate: rate})
		must(t, err)
		return row.ID
	}
	chair, err := orm.MustRepo[warehouse.Product](f.db).Create(ctx, warehouse.Product{BaseModel: f.in, Name: "Chair", UnitPrice: 40})
	must(t, err)
	variant := func(product uuid.UUID, name string) uuid.UUID {
		v, err := orm.MustRepo[warehouse.ProductVariant](f.db).Create(ctx, warehouse.ProductVariant{BaseModel: f.in, ProductID: product, Name: name})
		must(t, err)
		return v.ID
	}
	red, gone := variant(chair.ID, "Red"), variant(chair.ID, "Gone")
	vat, eco, late := tax(0.2), tax(0.1), tax(0.5)
	exec(`INSERT INTO product_tax (tenant_id, product_id, sale_tax_id) VALUES ($1, $2, $3)`, tenant, f.product.ID, vat)
	exec(`INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id) VALUES ($1, $2, $3)`, tenant, red, eco)
	// The desk's variant repeats its product's tax: it counts once.
	exec(`INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id) VALUES ($1, $2, $3)`, tenant, f.variant.ID, vat)

	q, first := f.quoteWithLine(t, "") // 2 desks
	ids := []uuid.UUID{first}
	for _, l := range []struct {
		variant uuid.UUID
		qty     int
	}{{f.variant.ID, 10}, {red, 3}, {gone, 1}} {
		rec := serveAs(t, f.qh.Create, http.MethodPost, fmt.Sprintf(`{"quote_id":%q,"variant_id":%q,"quantity":%d}`, q, l.variant, l.qty), f.me, "")
		var line struct{ ID uuid.UUID }
		must(t, json.Unmarshal(rec.Body.Bytes(), &line))
		ids = append(ids, line.ID)
	}
	// Every price is out of date, and one variant is gone: its line keeps 40.
	exec(`UPDATE quote_line SET unit_price = 1, subtotal = 1, total = 1 WHERE quote_id = $1 AND id <> $2`, q, ids[3])
	exec(`UPDATE product_variant SET deleted_at = now() WHERE id = $1`, gone)

	check := func(step, table, doc string, id uuid.UUID, want [][3]float64) {
		t.Helper()
		// Quantity tells the four lines apart, on the quote and on the invoice alike.
		rows, err := f.db.Query(ctx, `SELECT unit_price, subtotal, total FROM `+table+` WHERE `+doc+`_id = $1 AND deleted_at IS NULL
			ORDER BY array_position(ARRAY[2, 10, 3, 1]::float8[], quantity::float8)`, id)
		must(t, err)
		defer rows.Close()
		var sum float64
		for i := 0; rows.Next(); i++ {
			var got [3]float64
			must(t, rows.Scan(&got[0], &got[1], &got[2]))
			for j := range got {
				if math.Abs(got[j]-want[i][j]) > 0.001 {
					t.Errorf("%s: line %d = %v, want %v", step, i, got, want[i])
					break
				}
			}
			sum += want[i][2]
		}
		must(t, rows.Err())
		var total float64
		must(t, f.db.QueryRow(ctx, `SELECT total FROM `+doc+` WHERE id = $1`, id).Scan(&total))
		if math.Abs(total-sum) > 0.001 {
			t.Errorf("%s: total %v, want %v", step, total, sum)
		}
	}
	post := func(step string, rec interface{ Result() *http.Response }) {
		t.Helper()
		if code := rec.Result().StatusCode; code != http.StatusOK {
			t.Fatalf("%s: %d", step, code)
		}
	}

	post("reprice", serveAs(t, f.w.RepriceQuote, http.MethodPost, "", f.me, q.String()))
	check("reprice", "quote_line", "quote", q, [][3]float64{{70, 140, 168}, {60, 600, 720}, {40, 120, 132}, {40, 40, 40}})

	exec(`INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id) VALUES ($1, $2, $3)`, tenant, red, late)
	exec(`UPDATE quote SET status = 'sent' WHERE id = $1`, q)
	rec := serveAs(t, f.w.TaxCheckQuote, http.MethodPost, "", f.me, q.String())
	var answer struct {
		Changed   []string
		InvoiceID uuid.UUID `json:"invoice_id"`
	}
	must(t, json.Unmarshal(rec.Body.Bytes(), &answer))
	if len(answer.Changed) != 1 || answer.Changed[0] != "Red" {
		t.Errorf("tax check: %v, want [Red]", answer.Changed)
	}
	post("recalculate", serveAs(t, f.w.RecalculateQuote, http.MethodPost, "", f.me, q.String()))
	recalculated := [][3]float64{{70, 140, 168}, {60, 600, 720}, {40, 120, 192}, {40, 40, 40}}
	check("recalculate", "quote_line", "quote", q, recalculated)

	exec(`UPDATE product_tax SET deleted_at = now() WHERE tenant_id = $1`, tenant)
	rec = serveAs(t, f.w.AcceptQuote, http.MethodPost, "", f.me, q.String())
	must(t, json.Unmarshal(rec.Body.Bytes(), &answer))
	check("accept", "sale_line", "invoice", answer.InvoiceID, recalculated)

	// The invoice's lines follow today's prices once unlocked, but the locked one.
	exec(`UPDATE sale_line SET unit_price = 1, price_locked = (quantity = 3) WHERE invoice_id = $1`, answer.InvoiceID)
	post("reprice invoice", serveAs(t, f.w.RepriceInvoice, http.MethodPost, "", f.me, answer.InvoiceID.String()))
	check("reprice invoice", "sale_line", "invoice", answer.InvoiceID, [][3]float64{{70, 140, 168}, {60, 600, 720}, {1, 120, 192}, {1, 40, 40}})

	// Nothing forbids linking a tax twice on an invoice line: it then counts twice, as when the line is saved.
	exec(`INSERT INTO sale_line_tax (tenant_id, sale_line_id, sale_tax_id) SELECT $1, id, $3 FROM sale_line WHERE invoice_id = $2 AND quantity = 10`,
		tenant, answer.InvoiceID, vat)
	post("reprice twice taxed", serveAs(t, f.w.RepriceInvoice, http.MethodPost, "", f.me, answer.InvoiceID.String()))
	check("reprice twice taxed", "sale_line", "invoice", answer.InvoiceID, [][3]float64{{70, 140, 168}, {60, 600, 840}, {1, 120, 192}, {1, 40, 40}})
}
