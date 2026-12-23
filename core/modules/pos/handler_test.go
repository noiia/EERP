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
	h := NewHandler(app.DB, "master", "")
	h.Mount(e, asCaller)
	h.MountAdmin(e, asCaller)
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
	// Exact keys (Go's decoder matches case-insensitively, the till doesn't): the till keys
	// its catalog cache on market.id, so "ID" made every till fail to set up.
	var raw struct {
		Market map[string]any `json:"market"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &raw)
	for _, k := range []string{"id", "name", "company_id", "reader_id", "header", "footer", "allow_cash", "allow_card", "allow_check"} {
		if _, ok := raw.Market[k]; !ok {
			t.Errorf("market lacks %q: %v", k, raw.Market)
		}
	}
	if raw.Market["id"] != m.String() {
		t.Errorf("market.id = %v, want %s", raw.Market["id"], m)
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

func TestRegisterDevice_AfterHardDelete(t *testing.T) {
	app, tenant := setup(t)
	k := `{"name":"till","public_key":"` + pubKey(t, elliptic.P256()) + `"}`
	call(t, app, tenant, "POST", "/api/v1/pos/devices", k)
	call(t, app, tenant, "POST", "/api/v1/pos/devices", k)
	if _, err := app.DB.Exec(context.Background(), `DELETE FROM pos_device WHERE tenant_id=$1 AND code='T01'`, tenant); err != nil {
		t.Fatal(err)
	}
	rec := call(t, app, tenant, "POST", "/api/v1/pos/devices", k)
	if rec.Code != 201 || !strings.Contains(rec.Body.String(), `"T03"`) {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

func TestRegisterDevice_NameTooLong(t *testing.T) {
	app, tenant := setup(t)
	rec := call(t, app, tenant, "POST", "/api/v1/pos/devices", `{"name":"`+strings.Repeat("a", 101)+`","public_key":"`+pubKey(t, elliptic.P256())+`"}`)
	if rec.Code != 422 {
		t.Errorf("%d", rec.Code)
	}
}

func TestBootstrap_MapsCatalogAndIssuer(t *testing.T) {
	app, tenant := setup(t)
	ctx := context.Background()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := app.DB.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	co, uom, pid, vid, t1, t2 := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	t.Cleanup(func() {
		for _, tbl := range []string{"picture", "app_settings", "product_tax", "variant_tax", "sale_tax", "product_variant", "product", "product_uoms", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+tbl+` WHERE tenant_id=$1`, tenant)
		}
	})
	exec(`INSERT INTO company (id, tenant_id, name, currency, is_default, siret, vat, address_number, address_street, address_zip_code, address_city)
		VALUES ($1,$2,'Acme','USD',true,'12345678900011','FR123',5,'rue X','31000','Toulouse')`, co, tenant)
	exec(`INSERT INTO app_settings (tenant_id, company_id, key, value) VALUES ($1,$2,'tax.price_mode','tax_included')`, tenant, co)
	logo := uuid.New()
	exec(`UPDATE company SET logo=true WHERE id=$1`, co)
	exec(`INSERT INTO picture (id, tenant_id, table_name, record_id, field, object_key, mime, size) VALUES ($1,$2,'company',$3,'logo','k','image/png',1)`, logo, tenant, co)
	exec(`INSERT INTO product_uoms (id, tenant_id, name, type, symbol) VALUES ($1,$2,'Kilogram','weight','kg')`, uom, tenant)
	exec(`INSERT INTO product (id, tenant_id, name, reference, unit_price, uom_id) VALUES ($1,$2,'Apple','PRD-1',2.5,$3)`, pid, tenant, uom)
	exec(`INSERT INTO product_variant (id, tenant_id, product_id, name, unit_price) VALUES ($1,$2,$3,'Big',3.5)`, vid, tenant, pid)
	exec(`INSERT INTO sale_tax (id, tenant_id, name, kind, rate, amount) VALUES ($1,$3,'VAT','percentage',0.2,0),($2,$3,'Eco','fixed',0,0.05)`, t1, t2, tenant)
	exec(`INSERT INTO product_tax (tenant_id, product_id, sale_tax_id) VALUES ($1,$2,$3),($1,$2,$4)`, tenant, pid, t1, t2)
	t3 := uuid.New()
	exec(`INSERT INTO sale_tax (id, tenant_id, name, kind, rate, amount) VALUES ($1,$2,'Extra','percentage',0.1,0)`, t3, tenant)
	exec(`INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id) VALUES ($1,$2,$3)`, tenant, vid, t3)
	m := seedMarket(t, app, tenant)
	call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"1234"}`)

	rec := call(t, app, tenant, "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap", "")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var got struct {
		Company     map[string]string
		Database    string
		Currency    string
		TaxIncluded bool `json:"tax_included"`
		Products    []struct {
			Name, Reference, UOM string
			UnitPrice            float64 `json:"unit_price"`
			Taxes                []bootTax
			Variants             []bootVariant
		}
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got.Company["name"] != "Acme" || got.Company["siret"] != "12345678900011" || got.Company["vat"] != "FR123" ||
		!strings.Contains(got.Company["address"], "Toulouse") || got.Currency != "USD" || !got.TaxIncluded {
		t.Errorf("issuer = %+v %q %v", got.Company, got.Currency, got.TaxIncluded)
	}
	if got.Company["logo_id"] != logo.String() || got.Company["logo_version"] == "" || got.Database == "" {
		t.Errorf("logo = %q %q, database = %q", got.Company["logo_id"], got.Company["logo_version"], got.Database)
	}
	if len(got.Products) != 1 {
		t.Fatalf("products = %+v", got.Products)
	}
	p := got.Products[0]
	if p.Name != "Apple" || p.Reference != "PRD-1" || p.UOM != "kg" || p.UnitPrice != 2.5 || len(p.Taxes) != 2 {
		t.Errorf("product = %+v", p)
	}
	kinds := map[string]bootTax{}
	for _, x := range p.Taxes {
		kinds[x.Kind] = x
	}
	if kinds["percentage"].Rate != 0.2 || kinds["fixed"].Amount != 0.05 {
		t.Errorf("taxes = %+v", p.Taxes)
	}
	if len(p.Variants) != 1 || *p.Variants[0].UnitPrice != 3.5 || len(p.Variants[0].Taxes) != 1 || p.Variants[0].Taxes[0].ID != t3 || p.Variants[0].Taxes[0].Rate != 0.1 || p.Variants[0].ID != vid {
		t.Errorf("variants = %+v", p.Variants)
	}
}

func TestBootstrap_Since(t *testing.T) {
	app, tenant := setup(t)
	ctx := context.Background()
	m := seedMarket(t, app, tenant)
	call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"1234"}`)
	t.Cleanup(func() {
		for _, tbl := range []string{"picture", "product_variant", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+tbl+` WHERE tenant_id=$1`, tenant)
		}
	})
	same := seedProduct(t, app, tenant, "same", "NULL")
	edited := seedProduct(t, app, tenant, "edited", "NULL")
	hidden := seedProduct(t, app, tenant, "hidden", "NULL")
	gone := seedProduct(t, app, tenant, "gone", "NULL")
	varied := seedProduct(t, app, tenant, "varied", "NULL")
	pictured := seedProduct(t, app, tenant, "pictured", "NULL")

	type answer struct {
		Products []struct {
			ID        uuid.UUID
			PictureID *uuid.UUID `json:"picture_id"`
		}
		Removed  []uuid.UUID
		SyncedAt string `json:"synced_at"`
	}
	get := func(q string) answer {
		t.Helper()
		rec := call(t, app, tenant, "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap"+q, "")
		if rec.Code != 200 {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
		var a answer
		if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	full := get("")
	if len(full.Products) != 6 || len(full.Removed) != 0 || full.SyncedAt == "" {
		t.Fatalf("full = %+v", full)
	}

	pic := uuid.New()
	for _, sql := range []string{
		`UPDATE product SET name='edited2', updated_at=now() WHERE id='` + edited.String() + `'`,
		`UPDATE product SET pos_hidden=true, updated_at=now() WHERE id='` + hidden.String() + `'`,
		`UPDATE product SET deleted_at=now() WHERE id='` + gone.String() + `'`, // a soft delete need not bump updated_at
		`INSERT INTO product_variant (tenant_id, product_id, name) VALUES ('` + tenant.String() + `','` + varied.String() + `','Big')`,
		`UPDATE product SET picture=true WHERE id='` + pictured.String() + `'`,
		`INSERT INTO picture (id, tenant_id, table_name, record_id, field, object_key, mime, size)
			VALUES ('` + pic.String() + `','` + tenant.String() + `','product','` + pictured.String() + `','picture','k','image/png',1)`,
	} {
		// The setup above ran in an earlier statement, so its timestamps are before synced_at.
		if _, err := app.DB.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	delta := get("?since=" + full.SyncedAt)
	ids := map[uuid.UUID]*uuid.UUID{}
	for _, p := range delta.Products {
		ids[p.ID] = p.PictureID
	}
	if _, ok := ids[same]; ok || len(ids) != 3 {
		t.Errorf("changed = %v, want edited, varied, pictured", ids)
	}
	if p, ok := ids[pictured]; !ok || p == nil || *p != pic {
		t.Errorf("picture_id = %v, want %s", p, pic)
	}
	removed := map[uuid.UUID]bool{}
	for _, id := range delta.Removed {
		removed[id] = true
	}
	if len(removed) != 2 || !removed[hidden] || !removed[gone] {
		t.Errorf("removed = %v", delta.Removed)
	}
	if again := get("?since=" + delta.SyncedAt); len(again.Products) != 0 || len(again.Removed) != 0 {
		t.Errorf("nothing changed, got %+v", again)
	}
	if rec := call(t, app, tenant, "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap?since=yesterday", ""); rec.Code != 400 {
		t.Errorf("bad since: %d", rec.Code)
	}
}
