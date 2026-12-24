package warehouse

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/testdb"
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
	g := NewGuard(app.DB, company.NewRepository(app.DB), nil)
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
	g := NewGuard(app.DB, company.NewRepository(app.DB), nil)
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

// ownerFix: company A (default, active) owns WA; B owns WB, shared with A, and
// WH, not shared. S1 shares WA with B, S2 shares WB with A.
type ownerFix struct {
	g                  *Guard
	me                 auth.Identity
	a, b               uuid.UUID
	wa, wb, wh, s1, s2 uuid.UUID
	exec               func(string, ...any)
}

func ownerSetup(t *testing.T) *ownerFix {
	t.Helper()
	app, tenant, a, b, user, exec := locSetup(t)
	t.Cleanup(func() {
		_, _ = app.DB.Exec(context.Background(), `DELETE FROM stock_quant WHERE tenant_id = $1`, tenant)
	})
	f := &ownerFix{g: NewGuard(app.DB, company.NewRepository(app.DB), nil), me: auth.Identity{TenantID: tenant, UserID: user}, a: a, b: b,
		wa: uuid.New(), wb: uuid.New(), wh: uuid.New(), s1: uuid.New(), s2: uuid.New(), exec: exec}
	exec(`INSERT INTO stock_location (id, tenant_id, name, kind, company_id, active) VALUES ($1,$2,'WA','warehouse',$3,true),($4,$2,'WB','warehouse',$5,true),($6,$2,'WH','warehouse',$5,true)`,
		f.wa, tenant, a, f.wb, b, f.wh)
	exec(`INSERT INTO stock_location_company (id, tenant_id, location_id, company_id) VALUES ($1,$2,$3,$4),($5,$2,$6,$7)`, f.s1, tenant, f.wa, b, f.s2, f.wb, a)
	return f
}

func TestLocation_OwnerOnly(t *testing.T) {
	f := ownerSetup(t)
	put := f.g.OnLocationWrite(okNext(http.StatusOK))
	for _, tt := range []struct {
		name string
		h    echo.HandlerFunc
		verb string
		loc  uuid.UUID
		want int
	}{
		{"rename own", put, http.MethodPut, f.wa, http.StatusOK},
		{"rename a shared one", put, http.MethodPut, f.wb, http.StatusForbidden},
		{"rename an invisible one", put, http.MethodPut, f.wh, http.StatusNotFound},
		{"delete a shared one", f.g.OnLocationDelete(okNext(http.StatusOK)), http.MethodDelete, f.wb, http.StatusForbidden},
		{"restore a shared one", f.g.OnLocationRestore(okNext(http.StatusOK)), http.MethodPost, f.wb, http.StatusForbidden},
		{"restore own", f.g.OnLocationRestore(okNext(http.StatusOK)), http.MethodPost, f.wa, http.StatusOK},
		{"delete unknown", f.g.OnLocationDelete(okNext(http.StatusOK)), http.MethodDelete, uuid.New(), http.StatusNotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if rec := serveAt(t, tt.h, tt.verb, tt.loc, `{"name":"X"}`, f.me); rec.Code != tt.want {
				t.Errorf("%d %s, want %d", rec.Code, rec.Body, tt.want)
			}
		})
	}
	broken := NewGuard(testdb.Closed(t).DB, nil, nil)
	if rec := serveAt(t, broken.OnLocationDelete(okNext(http.StatusOK)), http.MethodDelete, f.wa, ``, f.me); rec.Code != http.StatusInternalServerError {
		t.Errorf("closed pool: %d, want 500", rec.Code)
	}
}

func TestLocation_DeleteRules(t *testing.T) {
	f := ownerSetup(t)
	del := f.g.OnLocationDelete(okNext(http.StatusOK))
	market, err := CreateMarketLocation(context.Background(), f.g.db, f.me.TenantID, &f.a, "Till")
	if err != nil {
		t.Fatal(err)
	}
	if rec := serveAt(t, del, http.MethodDelete, market, ``, f.me); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "MARKET_LOCATION") {
		t.Errorf("delete a market: %d %s, want 409 MARKET_LOCATION", rec.Code, rec.Body)
	}
	p := mkProduct(f.exec, f.me, ProductStocked)
	f.exec(`INSERT INTO stock_quant (tenant_id, location_id, product_id, quantity, value, negative) VALUES ($1,$2,$3,-2,0,true)`, f.me.TenantID, f.wa, p)
	if rec := serveAt(t, del, http.MethodDelete, f.wa, ``, f.me); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "LOCATION_NOT_EMPTY") {
		t.Errorf("delete with stock: %d %s, want 409 LOCATION_NOT_EMPTY", rec.Code, rec.Body)
	}
	f.exec(`UPDATE stock_quant SET quantity = 0 WHERE location_id = $1`, f.wa)
	if rec := serveAt(t, del, http.MethodDelete, f.wa, ``, f.me); rec.Code != http.StatusOK {
		t.Errorf("delete an empty location: %d %s", rec.Code, rec.Body)
	}
}

func TestLocationShare_Guard(t *testing.T) {
	f := ownerSetup(t)
	write := f.g.OnShareWrite(okNext(http.StatusOK))
	post := func(loc, comp uuid.UUID) string {
		return fmt.Sprintf(`{"location_id":%q,"company_id":%q}`, loc, comp)
	}
	for _, tt := range []struct {
		name, verb, body string
		id               uuid.UUID
		h                echo.HandlerFunc
		want             int
		field            string
	}{
		{"share own", http.MethodPost, post(f.wa, f.b), uuid.Nil, write, http.StatusOK, ""},
		{"share an invisible one", http.MethodPost, post(f.wh, f.a), uuid.Nil, write, http.StatusUnprocessableEntity, "location_id"},
		{"share a location shared with me", http.MethodPost, post(f.wb, f.b), uuid.Nil, write, http.StatusForbidden, ""},
		{"share with an unknown company", http.MethodPost, post(f.wa, uuid.New()), uuid.Nil, write, http.StatusUnprocessableEntity, "company_id"},
		{"move a share to another location", http.MethodPut, fmt.Sprintf(`{"location_id":%q}`, f.wb), f.s1, write, http.StatusUnprocessableEntity, "location_id"},
		{"put own share", http.MethodPut, fmt.Sprintf(`{"location_id":%q,"company_id":%q}`, f.wa, f.b), f.s1, write, http.StatusOK, ""},
		{"redirect another's share", http.MethodPut, fmt.Sprintf(`{"company_id":%q}`, f.a), f.s2, write, http.StatusForbidden, ""},
		{"delete another's share", http.MethodDelete, ``, f.s2, write, http.StatusForbidden, ""},
		{"restore another's share", http.MethodPost, ``, f.s2, f.g.OnShareRestore(okNext(http.StatusOK)), http.StatusForbidden, ""},
		{"delete own share", http.MethodDelete, ``, f.s1, write, http.StatusOK, ""},
		{"put unknown share", http.MethodPut, `{}`, uuid.New(), write, http.StatusNotFound, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := serveAt(t, tt.h, tt.verb, tt.id, tt.body, f.me)
			if rec.Code != tt.want {
				t.Fatalf("%d %s, want %d", rec.Code, rec.Body, tt.want)
			}
			if _, fields := errFields(t, rec); tt.field != "" && !slices.Equal(fields, []string{tt.field}) {
				t.Errorf("fields %v, want %s", fields, tt.field)
			}
		})
	}
}
