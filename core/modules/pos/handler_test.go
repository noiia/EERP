package pos

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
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

func posHidden(t *testing.T, app *orm.App, id uuid.UUID) *bool {
	t.Helper()
	var h *bool
	if err := app.DB.QueryRow(context.Background(), `SELECT pos_hidden FROM product WHERE id=$1`, id).Scan(&h); err != nil {
		t.Fatal(err)
	}
	return h
}

func bulkCall(t *testing.T, app *orm.App, tenant uuid.UUID, body any) *httptest.ResponseRecorder {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	return call(t, app, tenant, "PUT", "/api/v1/pos/products/visibility", string(b))
}

func expectBulkUpdated(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var got struct {
		Updated int `json:"updated"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Updated != want {
		t.Errorf("updated = %d, want %d", got.Updated, want)
	}
}

func TestSetVisibilityBulk_Ids(t *testing.T) {
	app, tenant := setup(t)
	a := seedProduct(t, app, tenant, "a", "NULL")
	b := seedProduct(t, app, tenant, "b", "false")
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "ids": []string{a.String(), b.String()}}), 2)
	if h := posHidden(t, app, a); h == nil || !*h {
		t.Error("a must be hidden")
	}
	if h := posHidden(t, app, b); h == nil || !*h {
		t.Error("b must be hidden")
	}
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": false, "ids": []string{a.String()}}), 1)
	if h := posHidden(t, app, a); h == nil || *h {
		t.Error("a must be shown again")
	}

	// A foreign tenant's id in the list is skipped, not counted.
	other := uuid.New()
	foreign := uuid.New()
	if _, err := app.DB.Exec(context.Background(), `INSERT INTO product (id, tenant_id, name, unit_price, pos_hidden) VALUES ($1,$2,'foreign',10,NULL)`, foreign, other); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = app.DB.Exec(context.Background(), `DELETE FROM product WHERE id=$1`, foreign) })
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "ids": []string{b.String(), foreign.String()}}), 1)
	if h := posHidden(t, app, foreign); h != nil {
		t.Error("foreign tenant's product must stay untouched")
	}
}

func TestSetVisibilityBulk_All(t *testing.T) {
	app, tenant := setup(t)
	apple := seedProduct(t, app, tenant, "Apple", "NULL")
	apricot := seedProduct(t, app, tenant, "Apricot", "false")
	banana := seedProduct(t, app, tenant, "Banana", "NULL")
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "all": true, "search": "ap"}), 2)
	if h := posHidden(t, app, apple); h == nil || !*h {
		t.Error("Apple must be hidden")
	}
	if h := posHidden(t, app, banana); h != nil {
		t.Error("Banana must stay untouched")
	}
	// Case-insensitive, and empty search matches every live product.
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": false, "all": true, "search": "AP"}), 2)
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "all": true, "search": ""}), 3)
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": false, "all": true}), 3)
	if h := posHidden(t, app, apricot); h == nil || *h {
		t.Error("Apricot must be shown again")
	}

	// Wildcards in the search text are literals, not ILIKE patterns.
	pct := seedProduct(t, app, tenant, "100% Juice", "NULL")
	thousand := seedProduct(t, app, tenant, "1000 Juice", "NULL")
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "all": true, "search": "100%"}), 1)
	if h := posHidden(t, app, pct); h == nil || !*h {
		t.Error("100% Juice must be hidden")
	}
	if h := posHidden(t, app, thousand); h != nil {
		t.Error("1000 Juice must stay untouched")
	}
	under := seedProduct(t, app, tenant, "a_b", "NULL")
	axb := seedProduct(t, app, tenant, "axb", "NULL")
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "all": true, "search": "a_b"}), 1)
	if h := posHidden(t, app, under); h == nil || !*h {
		t.Error("a_b must be hidden")
	}
	if h := posHidden(t, app, axb); h != nil {
		t.Error("axb must stay untouched")
	}
	slash := seedProduct(t, app, tenant, `back\slash`, "NULL")
	plain := seedProduct(t, app, tenant, "backslash", "NULL")
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "all": true, "search": `back\slash`}), 1)
	if h := posHidden(t, app, slash); h == nil || !*h {
		t.Error("back\\slash must be hidden")
	}
	if h := posHidden(t, app, plain); h != nil {
		t.Error("backslash must stay untouched")
	}
}

func TestSetVisibilityBulk_SoftDeletedUntouched(t *testing.T) {
	app, tenant := setup(t)
	p := seedProduct(t, app, tenant, "gone", "false")
	if _, err := app.DB.Exec(context.Background(), `UPDATE product SET deleted_at=now() WHERE id=$1`, p); err != nil {
		t.Fatal(err)
	}
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "ids": []string{p.String()}}), 0)
	expectBulkUpdated(t, bulkCall(t, app, tenant, map[string]any{"hidden": true, "all": true, "search": "gone"}), 0)
	if h := posHidden(t, app, p); h == nil || *h {
		t.Error("soft-deleted product must stay shown")
	}
}

func TestSetVisibilityBulk_Validation(t *testing.T) {
	app, tenant := setup(t)
	p := seedProduct(t, app, tenant, "p", "NULL")
	tooMany := make([]string, 501)
	for i := range tooMany {
		tooMany[i] = uuid.NewString()
	}
	cases := map[string]string{
		"empty ids":      `{"hidden":true,"ids":[]}`,
		"too many ids":   `{"hidden":true,"ids":[` + strings.Join(quoted(tooMany), ",") + `]}`,
		"both selectors": `{"hidden":true,"all":true,"ids":["` + p.String() + `"]}`,
		"neither":        `{}`,
		"no selector":    `{"hidden":true}`,
		"all false":      `{"hidden":true,"all":false}`,
		"malformed uuid": `{"hidden":true,"ids":["not-a-uuid"]}`,
		"malformed json": `{`,
	}
	for name, body := range cases {
		if rec := call(t, app, tenant, "PUT", "/api/v1/pos/products/visibility", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400: %s", name, rec.Code, rec.Body)
		}
	}
}

func quoted(items []string) []string {
	out := make([]string, len(items))
	for i, s := range items {
		out[i] = `"` + s + `"`
	}
	return out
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
		for _, tbl := range []string{"picture", "app_settings", "account_product_tax", "variant_tax", "account_tax", "product_variant", "product", "product_uoms", "company"} {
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
	exec(`INSERT INTO account_tax (id, tenant_id, name, kind, rate, amount) VALUES ($1,$3,'VAT','percentage',0.2,0),($2,$3,'Eco','fixed',0,0.05)`, t1, t2, tenant)
	exec(`INSERT INTO account_product_tax (tenant_id, product_id, tax_id) VALUES ($1,$2,$3),($1,$2,$4)`, tenant, pid, t1, t2)
	t3 := uuid.New()
	exec(`INSERT INTO account_tax (id, tenant_id, name, kind, rate, amount) VALUES ($1,$2,'Extra','percentage',0.1,0)`, t3, tenant)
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
		for _, tbl := range []string{"picture", "account_product_tax", "variant_tax", "account_tax", "product_variant", "product", "product_uoms", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+tbl+` WHERE tenant_id=$1`, tenant)
		}
	})
	same := seedProduct(t, app, tenant, "same", "NULL")
	edited := seedProduct(t, app, tenant, "edited", "NULL")
	hidden := seedProduct(t, app, tenant, "hidden", "NULL")
	gone := seedProduct(t, app, tenant, "gone", "NULL")
	varied := seedProduct(t, app, tenant, "varied", "NULL")
	pictured := seedProduct(t, app, tenant, "pictured", "NULL")
	taxed := seedProduct(t, app, tenant, "taxed", "NULL")
	measured := seedProduct(t, app, tenant, "measured", "NULL")
	extra := seedProduct(t, app, tenant, "extra", "NULL")
	tax, uom := uuid.New().String(), uuid.New().String()
	extraTax, variant := uuid.New().String(), uuid.New().String()
	for _, sql := range []string{
		`INSERT INTO account_tax (id, tenant_id, name, kind, rate, amount) VALUES ('` + tax + `','` + tenant.String() + `','VAT','percentage',0.2,0)`,
		`INSERT INTO account_product_tax (tenant_id, product_id, tax_id) VALUES ('` + tenant.String() + `','` + taxed.String() + `','` + tax + `')`,
		`INSERT INTO product_uoms (id, tenant_id, name, type, symbol) VALUES ('` + uom + `','` + tenant.String() + `','Kilogram','weight','kg')`,
		`UPDATE product SET uom_id='` + uom + `' WHERE id='` + measured.String() + `'`,
		`INSERT INTO account_tax (id, tenant_id, name, kind, rate, amount) VALUES ('` + extraTax + `','` + tenant.String() + `','Extra','percentage',0.1,0)`,
		`INSERT INTO product_variant (id, tenant_id, product_id, name) VALUES ('` + variant + `','` + tenant.String() + `','` + extra.String() + `','Big')`,
		`INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id) VALUES ('` + tenant.String() + `','` + variant + `','` + extraTax + `')`,
	} {
		if _, err := app.DB.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}

	type answer struct {
		Products []struct {
			ID             uuid.UUID
			PictureID      *uuid.UUID `json:"picture_id"`
			PictureVersion string     `json:"picture_version"`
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
	if len(full.Products) != 9 || len(full.Removed) != 0 || full.SyncedAt == "" {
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
		`UPDATE account_tax SET rate=0.1, updated_at=now() WHERE id='` + tax + `'`,
		`UPDATE account_tax SET rate=0.05, updated_at=now() WHERE id='` + extraTax + `'`,
		`UPDATE product_uoms SET symbol='kilo', updated_at=now() WHERE id='` + uom + `'`,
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
		if (p.PictureVersion != "") != (p.PictureID != nil) {
			t.Errorf("%s: picture %v, version %q", p.ID, p.PictureID, p.PictureVersion)
		}
	}
	if _, ok := ids[same]; ok || len(ids) != 6 {
		t.Errorf("changed = %v, want edited, varied, pictured, taxed, measured, extra", ids)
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
	for _, q := range []string{"since=yesterday", "limit=0", "limit=5001", "limit=x", "after=x"} {
		if rec := call(t, app, tenant, "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap?"+q, ""); rec.Code != 400 {
			t.Errorf("%s: %d", q, rec.Code)
		}
	}
}

func TestBootstrap_PagesAndSearch(t *testing.T) {
	app, tenant := setup(t)
	ctx := context.Background()
	m := seedMarket(t, app, tenant)
	call(t, app, tenant, "PUT", "/api/v1/pos/markets/"+m.String()+"/password", `{"password":"1234"}`)
	want := map[uuid.UUID]bool{}
	for _, n := range []string{"Miel", "Pain", "50% off", "500 off", "Cidre"} {
		want[seedProduct(t, app, tenant, n, "NULL")] = true
	}
	seedProduct(t, app, tenant, "Miel hidden", "true")
	other := uuid.New()
	seedProduct(t, app, other, "Miel elsewhere", "NULL")
	t.Cleanup(func() { _, _ = app.DB.Exec(ctx, `DELETE FROM product WHERE tenant_id=$1`, other) })

	type answer struct {
		Products []struct {
			ID   uuid.UUID
			Name string
		}
		Removed  []uuid.UUID
		Next     *uuid.UUID
		SyncedAt string `json:"synced_at"`
	}
	get := func(q url.Values) answer {
		t.Helper()
		rec := call(t, app, tenant, "GET", "/api/v1/pos/markets/"+m.String()+"/bootstrap?"+q.Encode(), "")
		if rec.Code != 200 {
			t.Fatalf("%v: %d %s", q, rec.Code, rec.Body)
		}
		var a answer
		if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	// walk follows next until the last page and returns every product and removed id once.
	walk := func(q url.Values) (products, removed map[uuid.UUID]bool, first string) {
		t.Helper()
		products, removed = map[uuid.UUID]bool{}, map[uuid.UUID]bool{}
		q.Set("limit", "2")
		for range 10 {
			a := get(q)
			if first == "" {
				first = a.SyncedAt
			}
			for _, p := range a.Products {
				if products[p.ID] {
					t.Errorf("%s sent twice", p.Name)
				}
				products[p.ID] = true
			}
			for _, id := range a.Removed {
				removed[id] = true
			}
			if a.Next == nil {
				return products, removed, first
			}
			q.Set("after", a.Next.String())
		}
		t.Fatal("the pages never end")
		return
	}
	got, removed, since := walk(url.Values{})
	if !maps.Equal(got, want) || len(removed) != 0 {
		t.Errorf("pages = %v removed %v, want %v", got, removed, want)
	}
	if _, err := app.DB.Exec(ctx, `UPDATE product SET pos_hidden = (name = 'Pain' OR name = 'Miel hidden'), updated_at=now() WHERE tenant_id=$1`, tenant); err != nil {
		t.Fatal(err)
	}
	if got, removed, _ = walk(url.Values{"since": {since}}); len(got) != 4 || len(removed) != 2 {
		t.Errorf("paged changes = %v removed %v, want 4 and 2", got, removed)
	}

	for search, names := range map[string][]string{"MIEL": {"Miel"}, "0% o": {"50% off"}, "off": {"50% off", "500 off"}, "pain": nil, "zzz": nil} {
		a := get(url.Values{"search": {search}, "limit": {"2"}})
		var found []string
		for _, p := range a.Products {
			found = append(found, p.Name)
		}
		slices.Sort(found)
		slices.Sort(names)
		if !slices.Equal(found, names) || a.Next != nil {
			t.Errorf("search %q = %v next %v, want %v", search, found, a.Next, names)
		}
	}
}
