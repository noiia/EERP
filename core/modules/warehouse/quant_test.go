package warehouse

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func TestQuant_RefuseWrites(t *testing.T) {
	e := echo.New()
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		rec := httptest.NewRecorder()
		if err := RefuseWrite(e.NewContext(httptest.NewRequest(m, "/", nil), rec)); err != nil || rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s: %d %v", m, rec.Code, err)
		}
		if !strings.Contains(rec.Body.String(), "IMMUTABLE") {
			t.Fatalf("%s body %s", m, rec.Body)
		}
	}
}

func TestQuant_UniqueKey(t *testing.T) {
	app, tenant, a, _, _, exec := locSetup(t)
	t.Cleanup(func() {
		_, _ = app.DB.Exec(context.Background(), `DELETE FROM stock_quant WHERE tenant_id = $1`, tenant)
	})
	loc, prod := uuid.New(), uuid.New()
	exec(`INSERT INTO stock_location (id, tenant_id, name, kind, company_id, active) VALUES ($1,$2,'W','warehouse',$3,true)`, loc, tenant, a)
	ins := `INSERT INTO stock_quant (tenant_id, location_id, product_id, quantity, value, negative) VALUES ($1,$2,$3,1,1,false)`
	exec(ins, tenant, loc, prod)
	if _, err := app.DB.Exec(context.Background(), ins, tenant, loc, prod); err == nil {
		t.Fatal("second live quant with the same key and NULL variant must violate uq_stock_quant_key")
	}
}

func TestQuant_Scope(t *testing.T) {
	ctx := context.Background()
	app, tenant, a, b, user, exec := locSetup(t)
	t.Cleanup(func() {
		_, _ = app.DB.Exec(ctx, `DELETE FROM stock_quant WHERE tenant_id = $1`, tenant)
		_, _ = app.DB.Exec(ctx, `DELETE FROM stock_cost WHERE tenant_id = $1`, tenant)
	})
	la, lb, prod := uuid.New(), uuid.New(), uuid.New()
	exec(`INSERT INTO stock_location (id, tenant_id, name, kind, company_id, active) VALUES ($1,$2,'WA','warehouse',$3,true),($4,$2,'WB','warehouse',$5,true)`, la, tenant, a, lb, b)
	qa, qb := uuid.New(), uuid.New()
	exec(`INSERT INTO stock_quant (id, tenant_id, location_id, product_id, quantity, value, negative) VALUES ($1,$2,$3,$4,1,1,false),($5,$2,$6,$4,1,1,false)`, qa, tenant, la, prod, qb, lb)
	exec(`INSERT INTO stock_cost (tenant_id, company_id, product_id, average_cost) VALUES ($1,$2,$4,1),($1,$3,$4,2)`, tenant, a, b, prod)

	me := auth.SetIdentity(ctx, auth.Identity{UserID: user, TenantID: tenant})
	qc, ok, err := quantScope(me)
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	quants, err := orm.MustRepo[StockQuant](app.DB).FindAll(ctx, orm.Cond("tenant_id = $1", tenant), qc)
	if err != nil || len(quants) != 1 || quants[0].ID != qa {
		t.Errorf("company A quants %v %v, want only its own", quants, err)
	}
	cc, ok, err := costScope(me)
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	costs, err := orm.MustRepo[StockCost](app.DB).FindAll(ctx, orm.Cond("tenant_id = $1", tenant), cc)
	if err != nil || len(costs) != 1 || costs[0].CompanyID != a {
		t.Errorf("company A costs %v %v, want only its own", costs, err)
	}
}
