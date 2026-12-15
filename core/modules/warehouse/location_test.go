package warehouse

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/company"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func locSetup(t *testing.T) (*orm.App, uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID, func(string, ...any)) {
	t.Helper()
	ctx := context.Background()
	app, tenant := setup(t)
	t.Cleanup(func() {
		for _, table := range []string{"stock_location_company", "stock_location"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := app.DB.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	a, b, user := uuid.New(), uuid.New(), uuid.New()
	exec(`INSERT INTO company (id, tenant_id, name, is_default) VALUES ($1,$2,'A',true)`, a, tenant)
	exec(`INSERT INTO company (id, tenant_id, name) VALUES ($1,$2,'B')`, b, tenant)
	exec(`INSERT INTO users (id, tenant_id, email, active_company_id) VALUES ($1,$2,$3,$4)`, user, tenant, user.String()+"@w.test", a)
	return app, tenant, a, b, user, exec
}

func TestLocation_CreateWarehouse(t *testing.T) {
	app, tenant, a, _, user, _ := locSetup(t)
	g := NewGuard(app.DB, company.NewRepository(app.DB))
	var got map[string]any
	h := g.OnLocationWrite(func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusCreated)
	})
	rec := serve(t, h, `{"name":"Main"}`, auth.Identity{TenantID: tenant, UserID: user})
	if rec.Code != http.StatusCreated || got["kind"] != LocationWarehouse || got["company_id"] != a.String() {
		t.Fatalf("code %d body %v, want warehouse owned by %s", rec.Code, got, a)
	}
}

func TestLocation_RefuseMarket(t *testing.T) {
	app, tenant, _, _, user, exec := locSetup(t)
	g := NewGuard(app.DB, company.NewRepository(app.DB))
	h := g.OnLocationWrite(func(c *echo.Context) error { return c.NoContent(http.StatusOK) })
	me := auth.Identity{TenantID: tenant, UserID: user}
	if rec := serve(t, h, `{"name":"M","kind":"market"}`, me); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("create market: %d %s", rec.Code, rec.Body)
	}
	// PUT (serve uses POST, so go through CreateMarketLocation + a PUT request).
	id, err := CreateMarketLocation(context.Background(), app.DB, tenant, nil, "Till")
	if err != nil {
		t.Fatal(err)
	}
	_ = exec
	e := echo.New()
	req := newReq(http.MethodPut, `{"name":"X","kind":"warehouse"}`, me)
	rec := newRec()
	c := e.NewContext(req, rec)
	c.SetPathValues(echo.PathValues{{Name: "id", Value: id.String()}})
	if err := h(c); err != nil || rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("put kind change: %d %v", rec.Code, err)
	}
}

func TestScope_SwitchCompany(t *testing.T) {
	ctx := context.Background()
	app, tenant, a, b, user, exec := locSetup(t)
	mk := func(name string, owner uuid.UUID) uuid.UUID {
		id := uuid.New()
		exec(`INSERT INTO stock_location (id, tenant_id, name, kind, company_id, active) VALUES ($1,$2,$3,'warehouse',$4,true)`, id, tenant, name, owner)
		return id
	}
	wa, wb, ws := mk("WA", a), mk("WB", b), mk("WS", b)
	exec(`INSERT INTO stock_location_company (tenant_id, location_id, company_id) VALUES ($1,$2,$3)`, tenant, ws, a)
	locs := orm.MustRepo[StockLocation](app.DB)
	visible := func() map[uuid.UUID]bool {
		cond, ok, err := LocationScope(auth.SetIdentity(ctx, auth.Identity{UserID: user, TenantID: tenant}))
		if err != nil || !ok {
			t.Fatalf("scope: %v %v", ok, err)
		}
		rows, err := locs.FindAll(ctx, orm.Cond("tenant_id = $1", tenant), cond)
		if err != nil {
			t.Fatal(err)
		}
		out := map[uuid.UUID]bool{}
		for _, r := range rows {
			out[r.ID] = true
		}
		return out
	}
	if v := visible(); len(v) != 2 || !v[wa] || !v[ws] {
		t.Errorf("company A sees %v, want WA and WS", v)
	}
	exec(`UPDATE users SET active_company_id = $1 WHERE id = $2`, b, user)
	if v := visible(); len(v) != 2 || !v[wb] || !v[ws] {
		t.Errorf("company B sees %v, want WB and WS", v)
	}
}

func TestCreateMarketLocation(t *testing.T) {
	app, tenant, _, _, _, _ := locSetup(t)
	id, err := CreateMarketLocation(context.Background(), app.DB, tenant, nil, "Till")
	if err != nil {
		t.Fatal(err)
	}
	l, err := orm.MustRepo[StockLocation](app.DB).FindByID(context.Background(), id)
	if err != nil || l.Kind != LocationMarket {
		t.Fatalf("%+v %v", l, err)
	}
}

func newReq(method, body string, id auth.Identity) *http.Request {
	req := httptest.NewRequest(method, "/", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	return req.WithContext(auth.SetIdentity(req.Context(), id))
}

func newRec() *httptest.ResponseRecorder { return httptest.NewRecorder() }
