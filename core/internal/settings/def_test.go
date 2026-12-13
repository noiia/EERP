package settings

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/company"

	"github.com/google/uuid"
)

type demo struct {
	Hours int  `json:"hours"`
	On    bool `json:"on"`
}

var demoDef = Def[demo]{
	Key:     "demo.settings",
	Default: func() demo { return demo{Hours: 24, On: true} },
	Validate: func(d *demo) error {
		if d.Hours < 0 || d.Hours > 100 {
			return errors.New("hours must be 0 to 100")
		}
		return nil
	},
}

func TestDef_Load(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		name   string
		stored *string
		want   demo
	}{
		{"absent reads as the default", nil, demo{24, true}},
		{"absent keys keep their default", ptr(`{"hours":5}`), demo{5, true}},
		{"a stored false wins over a true default", ptr(`{"hours":5,"on":false}`), demo{5, false}},
		{"corrupt reads as the default", ptr(`{nope`), demo{24, true}},
		{"invalid reads as the default", ptr(`{"hours":500}`), demo{24, true}},
	} {
		t.Run(c.name, func(t *testing.T) {
			store := &stubStore{values: map[string]string{}}
			if c.stored != nil {
				store.values[demoDef.Key] = *c.stored
			}
			got, err := demoDef.Load(ctx, Source{Store: store}, uuid.New(), uuid.New())
			if err != nil || got != c.want {
				t.Fatalf("got %+v, %v; want %+v", got, err, c.want)
			}
		})
	}
	store := &stubStore{getErr: errors.New("db down")}
	if _, err := demoDef.Load(ctx, Source{Store: store}, uuid.New(), uuid.New()); err == nil {
		t.Fatal("a store error must surface")
	}
}

func TestDef_Scope(t *testing.T) {
	co := company.Company{ID: uuid.New()}
	store := &stubStore{values: map[string]string{}}
	src := Source{Store: store, Companies: &stubCompanies{active: co}}
	tenant := uuid.New()
	id := auth.Identity{TenantID: tenant, UserID: uuid.New()}

	tenantWide := demoDef
	if rec := serve(t, tenantWide.Put(src), "PUT", "/", `{"hours":3,"on":false}`, id); rec.Code != 200 || store.gotCompany != uuid.Nil {
		t.Fatalf("tenant-wide put: %d company %s", rec.Code, store.gotCompany)
	}
	perCompany := demoDef
	perCompany.Scope = ActiveCompany
	if rec := serve(t, perCompany.Put(src), "PUT", "/", `{"hours":3}`, id); rec.Code != 200 || store.gotCompany != co.ID || store.gotTenant != tenant {
		t.Fatalf("company put: %d company %s", rec.Code, store.gotCompany)
	}
}

func TestDef_Handlers(t *testing.T) {
	store := &stubStore{values: map[string]string{"demo.settings": `{"hours":7}`}}
	src := Source{Store: store}
	id := auth.Identity{TenantID: uuid.New(), UserID: uuid.New()}

	if rec := serve(t, demoDef.Get(src), "GET", "/", "", id); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"hours":7,"on":true}` {
		t.Fatalf("get: %d %s", rec.Code, rec.Body)
	}
	// The PUT answers the stored value (200), the one decision for every setting.
	rec := serve(t, demoDef.Put(src), "PUT", "/", `{"hours":9}`, id)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"hours":9,"on":true}` || store.gotValue != `{"hours":9,"on":true}` {
		t.Fatalf("put: %d %s stored %s", rec.Code, rec.Body, store.gotValue)
	}
	for body, msg := range map[string]string{`{nope`: "Malformed request body.", `{"hours":101}`: "hours must be 0 to 100"} {
		store.setCalled = false
		rec := serve(t, demoDef.Put(src), "PUT", "/", body, id)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"code":"VALIDATION_ERROR"`) ||
			!strings.Contains(rec.Body.String(), msg) || store.setCalled {
			t.Fatalf("put %s: %d %s", body, rec.Code, rec.Body)
		}
	}
	store.setErr = errors.New("db down")
	if rec := serve(t, demoDef.Put(src), "PUT", "/", `{"hours":1}`, id); rec.Code != 500 {
		t.Fatalf("store failure: %d", rec.Code)
	}
}

func ptr(s string) *string { return &s }

// A raw-string codec keeps a pre-Def row's format: stored bare, read back bare.
func TestDef_Codec(t *testing.T) {
	ctx := context.Background()
	co := company.Company{ID: uuid.New()}
	store := &stubStore{values: map[string]string{TaxPriceModeKey: TaxPriceModeIncluded}}
	src := Source{Store: store, Companies: &stubCompanies{active: co}}
	if got, err := taxDef.Load(ctx, src, uuid.New(), uuid.New()); err != nil || got.PriceMode != TaxPriceModeIncluded {
		t.Fatalf("load bare: %+v %v", got, err)
	}
	store.values[TaxPriceModeKey] = "bogus"
	if got, _ := taxDef.Load(ctx, src, uuid.New(), uuid.New()); got.PriceMode != TaxPriceModeExcluded {
		t.Fatalf("unknown stored value must read as the default, got %+v", got)
	}
	id := auth.Identity{TenantID: uuid.New(), UserID: uuid.New()}
	rec := serve(t, unitDef.Put(src), "PUT", "/", `{"system":"imperial"}`, id)
	if rec.Code != 200 || store.gotValue != UnitSystemImperial {
		t.Fatalf("put: %d stored %q", rec.Code, store.gotValue)
	}
	failing := Def[demo]{Key: "x", Default: demoDef.Default,
		Encode: func(demo) string { return "" }, Decode: func(string) (demo, error) { return demo{}, errors.New("bad") }}
	if got, _ := failing.Load(ctx, Source{Store: &stubStore{values: map[string]string{"x": "y"}}}, uuid.New(), uuid.New()); got != (demo{24, true}) {
		t.Fatalf("decode error must read as the default, got %+v", got)
	}
}
