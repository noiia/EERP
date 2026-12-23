package settings

import (
	"context"
	"errors"
	"math"
	"regexp"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// Decimals per currency (Settings → Formats): how many digits a price, a tax
// amount or a total shows in that currency. Values are stored exact; only their
// display (forms, lists, PDFs) and a card charge round to these digits. Without
// an override a currency uses its ISO 4217 minor units (EUR 2, JPY 0, KWD 3).
// Workspace-wide, since a currency's digits don't depend on the company.

// CurrencyDecimalsKey is the app_settings key of the per-currency overrides.
const CurrencyDecimalsKey = "format.currency_decimals"

// CurrencyDecimals is the stored value: currency code → digits (0..6).
type CurrencyDecimals struct {
	Decimals map[string]int `json:"decimals"`
}

// isoMinorUnits lists the ISO 4217 currencies whose minor unit isn't 2.
var isoMinorUnits = map[string]int{
	"BIF": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "JPY": 0, "KMF": 0, "KRW": 0,
	"PYG": 0, "RWF": 0, "UGX": 0, "UYI": 0, "VND": 0, "VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
	"BHD": 3, "IQD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3,
	"CLF": 4, "UYW": 4,
}

// ISODecimals is a currency's ISO 4217 minor units (2 when unknown).
func ISODecimals(code string) int {
	if d, ok := isoMinorUnits[code]; ok {
		return d
	}
	return 2
}

// For answers the digits of code: the override, else its ISO minor units.
func (c CurrencyDecimals) For(code string) int {
	if d, ok := c.Decimals[code]; ok {
		return d
	}
	return ISODecimals(code)
}

var currencyCode = regexp.MustCompile(`^[A-Z]{3}$`)

var currencyDecimalsDef = Def[CurrencyDecimals]{
	Key:     CurrencyDecimalsKey,
	Scope:   TenantWide,
	Default: func() CurrencyDecimals { return CurrencyDecimals{Decimals: map[string]int{}} },
	Validate: func(v *CurrencyDecimals) error {
		if v.Decimals == nil {
			v.Decimals = map[string]int{}
		}
		for code, d := range v.Decimals {
			if !currencyCode.MatchString(code) {
				return errors.New("a currency is a three-letter ISO code, e.g. EUR")
			}
			if d < 0 || d > 6 {
				return errors.New("a currency shows 0 to 6 decimals")
			}
		}
		return nil
	},
}

// ResolveCurrencyDecimals reads the digits of code for tenant — for Go code
// that rounds money (card charges), without going through HTTP.
func ResolveCurrencyDecimals(ctx context.Context, store Source, tenant uuid.UUID, code string) (int, error) {
	v, err := currencyDecimalsDef.Load(ctx, store, tenant, uuid.Nil)
	return v.For(code), err
}

// GetCurrencyDecimals handles GET /api/v1/settings/format/currencies
// (settings:format:read, route-derived): the overrides only.
func (h *Handler) GetCurrencyDecimals(c *echo.Context) error {
	return currencyDecimalsDef.Get(h.source())(c)
}

// PutCurrencyDecimals handles PUT /api/v1/settings/format/currencies
// (settings:format:write): replaces the overrides.
func (h *Handler) PutCurrencyDecimals(c *echo.Context) error {
	return currencyDecimalsDef.Put(h.source())(c)
}

// RoundMoney rounds amount to decimals digits, half away from zero — what a
// display shows and a card is charged.
func RoundMoney(amount float64, decimals int) float64 {
	p := math.Pow10(decimals)
	return math.Round(amount*p) / p
}
