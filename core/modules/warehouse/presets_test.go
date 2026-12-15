package warehouse

import (
	"context"
	"strings"
	"testing"

	"core/internal/settings"

	"github.com/google/uuid"
)

func TestSeedGraphPreset_PerCompanyOnceAndKeepsExisting(t *testing.T) {
	ctx := context.Background()
	app, tenant := setup(t)
	key := settings.ViewGraphKey("stock_quant")
	fresh, kept := uuid.New(), uuid.New()
	for _, id := range []uuid.UUID{fresh, kept} {
		if _, err := app.DB.Exec(ctx, `INSERT INTO company (id, tenant_id, name) VALUES ($1,$2,'C')`, id, tenant); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := app.DB.Exec(ctx, `INSERT INTO app_settings (tenant_id, company_id, key, value) VALUES ($1,$2,$3,'{"tiles":[]}')`, tenant, kept, key); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // idempotent
		if err := seedGraphPresets(ctx, app.DB); err != nil {
			t.Fatal(err)
		}
	}
	read := func(company uuid.UUID) string {
		var v string
		if err := app.DB.QueryRow(ctx, `SELECT value FROM app_settings WHERE tenant_id=$1 AND company_id=$2 AND key=$3`, tenant, company, key).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, id := range []string{"stk-value", "stk-by-loc", "stk-qty-product"} {
		if !strings.Contains(read(fresh), `"`+id+`"`) {
			t.Fatalf("fresh company layout lacks tile %s", id)
		}
	}
	if read(kept) != `{"tiles":[]}` {
		t.Fatalf("existing layout was touched: %s", read(kept))
	}
}
