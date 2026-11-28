package paymentsumup

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func serve(p *Provider, method, body string) *httptest.ResponseRecorder {
	e := echo.New()
	e.GET("/s", p.GetSettings(func(name string) bool { return name == Name }))
	e.PUT("/s", p.PutSettings)
	req := httptest.NewRequest(method, "/s", strings.NewReader(body))
	req = req.WithContext(auth.SetIdentity(context.Background(), auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestSettings_WriteOnlyKeys(t *testing.T) {
	store := memStore{}
	p := &Provider{store: store}
	if rec := serve(p, "PUT", configured); rec.Code != 204 {
		t.Fatalf("put %d %s", rec.Code, rec.Body)
	}
	rec := serve(p, "GET", "")
	if strings.Contains(rec.Body.String(), "sup_sk_x") || strings.Contains(rec.Body.String(), "sup_afk_y") {
		t.Fatalf("GET leaks a key: %s", rec.Body)
	}
	var v map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &v)
	if v["api_key_set"] != true || v["affiliate_key_set"] != true || v["merchant_code"] != "MC1" ||
		v["affiliate_app_id"] != "com.eerp.pos" || v["active"] != true || v["enabled"] != true {
		t.Errorf("view %v", v)
	}

	// An empty PUT keeps every saved value.
	if rec := serve(p, "PUT", `{"enabled":false,"api_key":"  "}`); rec.Code != 204 {
		t.Fatalf("put %d", rec.Code)
	}
	var s Settings
	_ = json.Unmarshal([]byte(store[SettingsKey]), &s)
	if s.Enabled || s.APIKey != "sup_sk_x" || s.AffiliateKey != "sup_afk_y" || s.MerchantCode != "MC1" || s.AffiliateAppID != "com.eerp.pos" {
		t.Errorf("stored %+v", s)
	}
	if rec := serve(p, "PUT", `{`); rec.Code != 400 {
		t.Errorf("malformed body %d", rec.Code)
	}
}
