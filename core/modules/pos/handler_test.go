package pos

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func TestPassword_RoundTrip(t *testing.T) {
	a, b := HashPassword("1234"), HashPassword("1234")
	if !CheckPassword(a, "1234") || CheckPassword(a, "1235") {
		t.Fatal("right password must pass and wrong must fail")
	}
	if a.Salt == b.Salt {
		t.Error("two hashes share a salt")
	}
	if a.Iterations != 210000 {
		t.Errorf("iterations = %d", a.Iterations)
	}
}

// call drives the mounted routes as a caller of tenant.
func call(t *testing.T, app *orm.App, tenant uuid.UUID, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	asCaller := func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			c.SetRequest(c.Request().WithContext(auth.SetIdentity(c.Request().Context(), auth.Identity{UserID: uuid.New(), TenantID: tenant})))
			return next(c)
		}
	}
	NewHandler(app.DB, "master").Mount(e, asCaller)
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func pubKey(t *testing.T, curve elliptic.Curve) string {
	t.Helper()
	k, err := ecdsa.GenerateKey(curve, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	return base64.StdEncoding.EncodeToString(der)
}

func TestRegisterDevice_SequentialCodes(t *testing.T) {
	app, tenant := setup(t)
	for _, want := range []string{"T01", "T02"} {
		rec := call(t, app, tenant, "POST", "/api/v1/pos/devices", `{"name":"till","public_key":"`+pubKey(t, elliptic.P256())+`"}`)
		if rec.Code != http.StatusCreated {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		var got struct{ ID, Code, Genesis string }
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		id, _ := uuid.Parse(got.ID)
		if got.Code != want || got.Genesis != Genesis(id) {
			t.Errorf("got %+v, want code %s and genesis of its id", got, want)
		}
		var lh, leh string
		_ = app.DB.QueryRow(context.Background(), `SELECT last_hash, last_event_hash FROM pos_device WHERE id=$1`, id).Scan(&lh, &leh)
		if lh != got.Genesis || leh != got.Genesis {
			t.Error("chain heads must start at genesis")
		}
	}
}

func TestRegisterDevice_BadKey(t *testing.T) {
	app, tenant := setup(t)
	for _, k := range []string{"nope", pubKey(t, elliptic.P384())} {
		if rec := call(t, app, tenant, "POST", "/api/v1/pos/devices", `{"name":"x","public_key":"`+k+`"}`); rec.Code != 422 {
			t.Errorf("status %d, want 422", rec.Code)
		}
	}
}

func TestPassword_Route(t *testing.T) {
	app, tenant := setup(t)
	m := seedMarket(t, app, tenant)
	if rec := call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"123"}`); rec.Code != 422 {
		t.Errorf("short password: %d", rec.Code)
	}
	if rec := call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"1234"}`); rec.Code != 204 {
		t.Fatalf("status %d", rec.Code)
	}
	if rec := call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"5678"}`); rec.Code != 204 {
		t.Fatalf("second set: %d", rec.Code)
	}
	if rec := call(t, app, uuid.New(), "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"5678"}`); rec.Code != 404 {
		t.Errorf("other tenant: %d", rec.Code)
	}
}

func seedMarket(t *testing.T, app *orm.App, tenant uuid.UUID) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := app.DB.Exec(context.Background(), `INSERT INTO pos_market (id, tenant_id, name, allow_cash) VALUES ($1,$2,'Stand',true)`, id, tenant); err != nil {
		t.Fatal(err)
	}
	return id
}

func seedProduct(t *testing.T, app *orm.App, tenant uuid.UUID, name, hidden string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := app.DB.Exec(context.Background(), `INSERT INTO product (id, tenant_id, name, unit_price, pos_hidden) VALUES ($1,$2,$3,10,`+hidden+`)`, id, tenant, name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = app.DB.Exec(context.Background(), `DELETE FROM product WHERE tenant_id=$1`, tenant) })
	return id
}

func TestBootstrap_HidesHiddenProducts(t *testing.T) {
	app, tenant := setup(t)
	m := seedMarket(t, app, tenant)
	if rec := call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"1234"}`); rec.Code != 204 {
		t.Fatal(rec.Body)
	}
	seedProduct(t, app, tenant, "visible-null", "NULL")
	seedProduct(t, app, tenant, "visible-false", "false")
	hid := seedProduct(t, app, tenant, "hidden", "true")
	t.Cleanup(func() { _, _ = app.DB.Exec(context.Background(), `DELETE FROM company WHERE tenant_id=$1`, tenant) })

	rec := call(t, app, tenant, "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap", "")
	if rec.Code != 200 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var got struct {
		Secret struct {
			Salt, Hash string
			Iterations int
		}
		Company  struct{ Name string }
		Currency string
		Products []struct {
			ID, Name string
			Taxes    []any
			Variants []any
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, p := range got.Products {
		names[p.Name] = true
		if p.ID == hid.String() || p.Taxes == nil || p.Variants == nil {
			t.Errorf("bad product %+v", p)
		}
	}
	if !names["visible-null"] || !names["visible-false"] || names["hidden"] {
		t.Errorf("products = %v", names)
	}
	if got.Secret.Iterations != 210000 || got.Secret.Hash == "" || got.Currency == "" {
		t.Errorf("secret/currency = %+v %q", got.Secret, got.Currency)
	}
}

func TestBootstrap_OtherTenant404(t *testing.T) {
	app, tenant := setup(t)
	m := seedMarket(t, app, tenant)
	if rec := call(t, app, uuid.New(), "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap", ""); rec.Code != 404 {
		t.Errorf("status %d, want 404", rec.Code)
	}
}

func TestVisibility(t *testing.T) {
	app, tenant := setup(t)
	p := seedProduct(t, app, tenant, "p", "NULL")
	if rec := call(t, app, tenant, "PUT", "/api/v1/pos/products/"+p.String()+"/visibility", `{"hidden":true}`); rec.Code != 204 {
		t.Fatalf("status %d", rec.Code)
	}
	var h *bool
	_ = app.DB.QueryRow(context.Background(), `SELECT pos_hidden FROM product WHERE id=$1`, p).Scan(&h)
	if h == nil || !*h {
		t.Error("not hidden")
	}
	if rec := call(t, app, uuid.New(), "PUT", "/api/v1/pos/products/"+p.String()+"/visibility", `{"hidden":false}`); rec.Code != 404 {
		t.Errorf("other tenant: %d", rec.Code)
	}
}

func TestRefuseWrite(t *testing.T) {
	e := echo.New()
	rec := httptest.NewRecorder()
	c := e.NewContext(httptest.NewRequest("PUT", "/", nil), rec)
	_ = (&Handler{}).RefuseWrite(c)
	if rec.Code != 405 || !strings.Contains(rec.Body.String(), `"IMMUTABLE"`) {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}
