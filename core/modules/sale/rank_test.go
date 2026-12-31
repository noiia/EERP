package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// addProductTax inserts an account_tax row and links it to the fixture product.
func (f linePricingFixture) addProductTax(t *testing.T, name, kind string, rate, amount float64, rank int) {
	t.Helper()
	ctx := context.Background()
	var taxID uuid.UUID
	must(t, f.db.QueryRow(ctx, `INSERT INTO account_tax (tenant_id, name, kind, rate, amount, rank)
		VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, f.in.TenantID, name, kind, rate, amount, rank).Scan(&taxID))
	if _, err := f.db.Exec(ctx, `INSERT INTO account_product_tax (tenant_id, product_id, tax_id) VALUES ($1, $2, $3)`,
		f.in.TenantID, f.product.ID, taxID); err != nil {
		t.Fatal(err)
	}
}

func TestQuoteLine_RankedTaxesCompound(t *testing.T) {
	f := newLinePricingFixture(t)
	ctx := context.Background()
	f.addProductTax(t, "10% rank 0", "percentage", 0.1, 0, 0)
	f.addProductTax(t, "5% rank 1", "percentage", 0.05, 0, 1)
	f.addProductTax(t, "fixed rank -1", "fixed", 0, 0.5, -1)
	q, err := f.quotes.Create(ctx, Quote{BaseModel: f.in, Status: "draft"})
	must(t, err)
	rec := serveAs(t, f.qh.Create, http.MethodPost, `{"quote_id":"`+q.ID.String()+`","variant_id":"`+f.variant.ID.String()+`","quantity":1}`, f.me, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var line map[string]any
	must(t, json.Unmarshal(rec.Body.Bytes(), &line))
	// Quote lines carry real tax links now: the fixed tax applies too, and
	// the ranks cascade — (price + 0.50) × 1.10 × 1.05.
	price := line["unit_price"].(float64)
	if got, want := line["total"].(float64), (price+0.5)*1.1*1.05; got < want-1e-9 || got > want+1e-9 {
		t.Errorf("total = %v, want %v", got, want)
	}
}
