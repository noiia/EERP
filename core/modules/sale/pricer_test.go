package sale

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestLinePricerFromPriceLists(t *testing.T) {
	f := newLinePricingFixture(t)
	ctx := context.Background()
	tenant := f.me.TenantID
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	future := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	var listID uuid.UUID
	must(t, f.db.QueryRow(ctx, `INSERT INTO price_list (tenant_id, name, active, priority, date_start)
		VALUES ($1, 'General', true, 10, $2) RETURNING id`, tenant, start).Scan(&listID))
	if _, err := f.db.Exec(ctx, `INSERT INTO price_list_item (tenant_id, price_list_id, product_id, min_quantity, kind, price)
		VALUES ($1, $2, $3, 0, 'fixed', 85)`, tenant, listID, f.product.ID); err != nil {
		t.Fatal(err)
	}
	var futureList uuid.UUID
	must(t, f.db.QueryRow(ctx, `INSERT INTO price_list (tenant_id, name, active, priority, date_start)
		VALUES ($1, 'Future', true, 30, $2) RETURNING id`, tenant, future).Scan(&futureList))
	if _, err := f.db.Exec(ctx, `INSERT INTO price_list_item (tenant_id, price_list_id, product_id, min_quantity, kind, price)
		VALUES ($1, $2, $3, 0, 'fixed', 50)`, tenant, futureList, f.product.ID); err != nil {
		t.Fatal(err)
	}

	p := NewLinePricer()
	if got, ok := p.PriceLine(ctx, f.db, tenant, f.variant.ID, time.Date(2026, 6, 10, 0, 0, 0, 0, time.UTC)); !ok || got != 85 {
		t.Errorf("PriceLine on a dated general list = %v, %v, want 85, true", got, ok)
	}
	if _, ok := p.PriceLine(ctx, f.db, tenant, f.variant.ID, time.Date(2026, 5, 31, 0, 0, 0, 0, time.UTC)); ok {
		t.Error("PriceLine before date_start = ok, want no match")
	}
	if _, ok := p.PriceLine(ctx, f.db, tenant, uuid.New(), time.Date(2026, 6, 10, 0, 0, 0, 0, time.UTC)); ok {
		t.Error("PriceLine for an unknown variant = ok, want no match")
	}
}
