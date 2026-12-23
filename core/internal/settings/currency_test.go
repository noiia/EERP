package settings

import (
	"net/http"
	"testing"

	"core/internal/auth"

	"github.com/google/uuid"
)

func TestCurrencyDecimals(t *testing.T) {
	c := CurrencyDecimals{Decimals: map[string]int{"EUR": 3}}
	for code, want := range map[string]int{"EUR": 3, "USD": 2, "JPY": 0, "KWD": 3, "XYZ": 2} {
		if got := c.For(code); got != want {
			t.Errorf("For(%s) = %d, want %d", code, got, want)
		}
	}
	for _, tt := range []struct {
		in map[string]int
		ok bool
	}{
		{map[string]int{"EUR": 0, "JPY": 6}, true},
		{nil, true},
		{map[string]int{"eur": 2}, false},
		{map[string]int{"EURO": 2}, false},
		{map[string]int{"EUR": 7}, false},
		{map[string]int{"EUR": -1}, false},
	} {
		v := CurrencyDecimals{Decimals: tt.in}
		if err := currencyDecimalsDef.Validate(&v); (err == nil) != tt.ok {
			t.Errorf("Validate(%v) = %v, want ok %v", tt.in, err, tt.ok)
		}
	}
}

func TestRoundMoney(t *testing.T) {
	for _, tt := range []struct {
		in   float64
		d    int
		want float64
	}{{12.345, 2, 12.35}, {12.344, 2, 12.34}, {1234.5, 0, 1235}, {-2.5, 0, -3}, {1.23456, 3, 1.235}} {
		if got := RoundMoney(tt.in, tt.d); got != tt.want {
			t.Errorf("RoundMoney(%v, %d) = %v, want %v", tt.in, tt.d, got, tt.want)
		}
	}
}

func TestCurrencyDecimalsRoutes(t *testing.T) {
	identity := auth.Identity{UserID: uuid.New(), TenantID: uuid.New()}
	store := &stubStore{values: map[string]string{}}
	h := NewHandler(&stubUsers{}, store, &stubCompanies{}, "development")
	if rec := serve(t, h.GetCurrencyDecimals, http.MethodGet, "/settings/format/currencies", "", identity); rec.Code != http.StatusOK || rec.Body.String() != "{\"decimals\":{}}\n" {
		t.Errorf("GET unset = %d %q", rec.Code, rec.Body.String())
	}
	if rec := serve(t, h.PutCurrencyDecimals, http.MethodPut, "/settings/format/currencies", `{"decimals":{"EUR":3}}`, identity); rec.Code != http.StatusOK {
		t.Fatalf("PUT = %d %s", rec.Code, rec.Body.String())
	}
	if store.gotKey != CurrencyDecimalsKey || store.gotValue != `{"decimals":{"EUR":3}}` {
		t.Errorf("stored %s = %s", store.gotKey, store.gotValue)
	}
	if rec := serve(t, h.PutCurrencyDecimals, http.MethodPut, "/settings/format/currencies", `{"decimals":{"EUR":9}}`, identity); rec.Code != http.StatusBadRequest {
		t.Errorf("PUT 9 decimals = %d, want 400", rec.Code)
	}
	store.values[CurrencyDecimalsKey] = `{"decimals":{"JPY":2}}`
	if d, err := ResolveCurrencyDecimals(t.Context(), Source{Store: store}, identity.TenantID, "JPY"); err != nil || d != 2 {
		t.Errorf("Resolve JPY = %d %v, want the override 2", d, err)
	}
}
