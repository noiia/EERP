package warehouse

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/settings"
	"core/internal/testdb"
	"core/orm"
	"core/orm/model"

	_ "core/modules/auth"
	_ "core/modules/company"
	_ "core/modules/settings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func setup(t *testing.T) (*orm.App, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "warehouse")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{"product_company", "product", "app_settings", "warehouse_sequence", "company", "users"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	return app, tenant
}

func TestProductType_DefaultStocked(t *testing.T) {
	ctx := context.Background()
	app, tenant := setup(t)
	h := NewProductHandler(app.DB, settings.NewRepository(app.DB))
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}

	// OnCreate rewrites the body; the next handler echoes what it received.
	var got map[string]any
	create := h.OnCreate(func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusCreated)
	})
	rec := serve(t, create, `{"name":"Bolt"}`, me)
	if rec.Code != http.StatusCreated || got["type"] != ProductStocked {
		t.Fatalf("create: code %d, body type %v, want stocked", rec.Code, got["type"])
	}

	// A legacy row (empty type: the column is NOT NULL, so that is what ADD COLUMN leaves) is backfilled by Migrate.
	id := uuid.New()
	if _, err := app.DB.Exec(ctx, `INSERT INTO product (id, tenant_id, name, reference, description, unit_price, type) VALUES ($1,$2,'Old','','',0,'')`, id, tenant); err != nil {
		t.Fatal(err)
	}
	if err := (&warehouseModule{}).Migrate(ctx, app.DB); err != nil {
		t.Fatal(err)
	}
	p, err := orm.MustRepo[Product](app.DB).FindByID(ctx, id)
	if err != nil || p.Type != ProductStocked {
		t.Fatalf("backfill: %+v, %v", p, err)
	}
}

func TestProductType_Validation(t *testing.T) {
	app, tenant := setup(t)
	h := NewProductHandler(app.DB, settings.NewRepository(app.DB))
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}
	next := func(c *echo.Context) error { return c.NoContent(http.StatusOK) }
	for name, handler := range map[string]echo.HandlerFunc{"create": h.OnCreate(next), "update": h.OnUpdate(next)} {
		rec := serve(t, handler, `{"name":"X","type":"gadget"}`, me)
		var out struct {
			Error struct {
				Fields []string `json:"fields"`
			} `json:"error"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if rec.Code != http.StatusUnprocessableEntity || len(out.Error.Fields) != 1 || out.Error.Fields[0] != "type" {
			t.Errorf("%s: code %d body %s", name, rec.Code, rec.Body)
		}
	}
}

func serve(t *testing.T, h echo.HandlerFunc, body string, id auth.Identity) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.SetIdentity(req.Context(), id))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.SetPathValues(echo.PathValues{{Name: "id", Value: uuid.NewString()}})
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

func TestProductScope(t *testing.T) {
	ctx := context.Background()
	app, tenant := setup(t)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := app.DB.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	companyA, companyB, userA, userB := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	for _, c := range []uuid.UUID{companyA, companyB} {
		exec(`INSERT INTO company (id, tenant_id, name) VALUES ($1,$2,'c')`, c, tenant)
	}
	for u, c := range map[uuid.UUID]uuid.UUID{userA: companyA, userB: companyB} {
		exec(`INSERT INTO users (id, tenant_id, email, active_company_id) VALUES ($1,$2,$3,$4)`, u, tenant, u.String()+"@w.test", c)
	}
	products := orm.MustRepo[Product](app.DB)
	in := model.BaseModel{TenantID: tenant}
	p1, err := products.Create(ctx, Product{BaseModel: in, Name: "P1", Type: ProductStocked})
	if err != nil {
		t.Fatal(err)
	}
	p2, err := products.Create(ctx, Product{BaseModel: in, Name: "P2", Type: ProductStocked})
	if err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO product_company (tenant_id, product_id, company_id) VALUES ($1,$2,$3)`, tenant, p2.ID, companyA)

	visible := func(user uuid.UUID) map[uuid.UUID]bool {
		cond, ok, err := ProductScope(auth.SetIdentity(ctx, auth.Identity{UserID: user, TenantID: tenant}))
		if err != nil || !ok {
			t.Fatalf("scope: ok=%v err=%v", ok, err)
		}
		rows, err := products.FindAll(ctx, orm.Cond("tenant_id = $1", tenant), cond)
		if err != nil {
			t.Fatal(err)
		}
		out := map[uuid.UUID]bool{}
		for _, r := range rows {
			out[r.ID] = true
		}
		return out
	}
	if b := visible(userB); len(b) != 1 || !b[p1.ID] {
		t.Errorf("company B sees %v, want only P1", b)
	}
	if a := visible(userA); len(a) != 2 || !a[p1.ID] || !a[p2.ID] {
		t.Errorf("company A sees %v, want P1 and P2", a)
	}
}

func TestProductScope_PublicUnrestricted(t *testing.T) {
	_, ok, err := ProductScope(context.Background())
	if ok || err != nil {
		t.Fatalf("no identity: ok=%v err=%v, want unrestricted", ok, err)
	}
}

// A raw insert (dev seed SQL) without a type is a stocked product, not NULL.
func TestProduct_TypeDefaultsToStocked(t *testing.T) {
	app, tenant := setup(t)
	var typ *string
	if err := app.DB.QueryRow(context.Background(), `INSERT INTO product (tenant_id, name, reference, description, unit_price) VALUES ($1,'P','','',0) RETURNING type`, tenant).Scan(&typ); err != nil {
		t.Fatal(err)
	}
	if typ == nil || *typ != ProductStocked {
		t.Errorf("type %v, want stocked", typ)
	}
}
