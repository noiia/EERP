package accounting

import (
	"context"
	"strings"
	"testing"

	"core/internal/settings"

	"github.com/google/uuid"
)

func TestSeedGraphPreset_PerCompanyOnceAndKeepsExisting(t *testing.T) {
	ctx := context.Background()
	f := newAccountingFixture(t)
	key := settings.ViewGraphKey("account_move")
	fresh, kept := uuid.New(), uuid.New()
	for _, id := range []uuid.UUID{fresh, kept} {
		if _, err := f.app.DB.Exec(ctx, `INSERT INTO company (id, tenant_id, name) VALUES ($1,$2,'C')`, id, f.tenant); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.app.DB.Exec(ctx, `INSERT INTO app_settings (tenant_id, company_id, key, value) VALUES ($1,$2,$3,'{"tiles":[]}')`, f.tenant, kept, key); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // idempotent
		if err := seedGraphPresets(ctx, f.app.DB); err != nil {
			t.Fatal(err)
		}
	}
	read := func(company uuid.UUID) string {
		var v string
		if err := f.app.DB.QueryRow(ctx, `SELECT value FROM app_settings WHERE tenant_id=$1 AND company_id=$2 AND key=$3`, f.tenant, company, key).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, id := range []string{"acct-invoiced-by-month", "acct-bills-by-vendor"} {
		if !strings.Contains(read(fresh), `"`+id+`"`) {
			t.Fatalf("fresh company layout lacks tile %s", id)
		}
	}
	if read(kept) != `{"tiles":[]}` {
		t.Fatalf("existing layout was touched: %s", read(kept))
	}
}
