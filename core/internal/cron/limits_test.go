package cron

import (
	"context"
	"core/internal/settings"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type memSettings map[string]string

func (m memSettings) k(tenant, company uuid.UUID, key string) string {
	return tenant.String() + "/" + company.String() + "/" + key
}
func (m memSettings) Get(_ context.Context, tenant, company uuid.UUID, key string) (string, bool, error) {
	v, ok := m[m.k(tenant, company, key)]
	return v, ok, nil
}
func (m memSettings) Set(_ context.Context, tenant, company uuid.UUID, key, value string) error {
	m[m.k(tenant, company, key)] = value
	return nil
}

func TestLimits_Validate(t *testing.T) {
	cases := []struct {
		name string
		l    Limits
		ok   bool
	}{
		{"defaults", DefaultLimits(), true},
		{"maxima", Limits{512, 900, 100000}, true},
		{"minima", Limits{16, 5, 1}, true},
		{"memory too high", Limits{600, 60, 1000}, false},
		{"memory too low", Limits{8, 60, 1000}, false},
		{"timeout too high", Limits{64, 901, 1000}, false},
		{"no calls", Limits{64, 60, 0}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if err := c.l.Validate(); (err == nil) != c.ok {
				t.Errorf("Validate(%+v) = %v, want ok=%v", c.l, err, c.ok)
			}
		})
	}
}

func TestLoadLimits(t *testing.T) {
	store := memSettings{}
	tenant := uuid.New()
	ctx := context.Background()
	if got, _ := LoadLimits(ctx, store, tenant); got != (Limits{64, 60, 1000}) {
		t.Errorf("absent = %+v, want defaults", got)
	}
	_ = store.Set(ctx, tenant, uuid.Nil, LimitsKey, "{not json")
	if got, _ := LoadLimits(ctx, store, tenant); got != DefaultLimits() {
		t.Errorf("unreadable = %+v, want defaults", got)
	}
}

func limitsRequest(store SettingsStore, tenant uuid.UUID, method, body string) *httptest.ResponseRecorder {
	e := echo.New()
	req := httptest.NewRequest(method, "/api/v1/settings/cron", strings.NewReader(body))
	rec := httptest.NewRecorder()
	c := withIdentity(e.NewContext(req, rec), tenant)
	if method == http.MethodGet {
		_ = LimitsDef.Get(settings.Source{Store: store})(c)
	} else {
		_ = LimitsDef.Put(settings.Source{Store: store})(c)
	}
	return rec
}

func TestLimitsHandler(t *testing.T) {
	store := memSettings{}
	h := SettingsStore(store)
	tenant, other := uuid.New(), uuid.New()

	if rec := limitsRequest(h, tenant, http.MethodPut, `{"memory_mb":600,"timeout_seconds":60,"max_api_calls":1000}`); rec.Code != http.StatusBadRequest {
		t.Errorf("out of range PUT = %d, want 400", rec.Code)
	}
	if rec := limitsRequest(h, tenant, http.MethodPut, `{"memory_mb":128,"timeout_seconds":300,"max_api_calls":5000}`); rec.Code != http.StatusOK {
		t.Fatalf("PUT = %d, want 200: %s", rec.Code, rec.Body)
	}
	var got Limits
	_ = json.Unmarshal(limitsRequest(h, tenant, http.MethodGet, "").Body.Bytes(), &got)
	if got != (Limits{128, 300, 5000}) {
		t.Errorf("GET after PUT = %+v", got)
	}
	_ = json.Unmarshal(limitsRequest(h, other, http.MethodGet, "").Body.Bytes(), &got)
	if got != DefaultLimits() {
		t.Errorf("other tenant = %+v, want defaults", got)
	}
}
