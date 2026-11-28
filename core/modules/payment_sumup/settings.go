package paymentsumup

import (
	"encoding/json"
	"net/http"
	"strings"

	"core/internal/auth"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// settingsView is what the settings GET returns: never the keys themselves.
// The merchant code and affiliate app id aren't secrets, so they're shown.
type settingsView struct {
	Enabled         bool   `json:"enabled"`
	APIKeySet       bool   `json:"api_key_set"`
	AffiliateKeySet bool   `json:"affiliate_key_set"`
	AffiliateAppID  string `json:"affiliate_app_id"`
	MerchantCode    string `json:"merchant_code"`
	// Active: the module is on (App Store); keys alone don't connect SumUp.
	Active bool `json:"active"`
}

// GetSettings handles GET /api/v1/settings/integrations/sumup
// (settings:integrations:read, route-derived).
func (p *Provider) GetSettings(isActive func(string) bool) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		s, err := p.load(ctx, auth.MustIdentity(ctx).TenantID)
		if err != nil {
			return err
		}
		return c.JSON(http.StatusOK, settingsView{Enabled: s.Enabled, APIKeySet: s.APIKey != "", AffiliateKeySet: s.AffiliateKey != "",
			AffiliateAppID: s.AffiliateAppID, MerchantCode: s.MerchantCode, Active: isActive(Name)})
	}
}

// PutSettings handles PUT /api/v1/settings/integrations/sumup
// (settings:integrations:write): {enabled, api_key?, affiliate_key?,
// affiliate_app_id?, merchant_code?} — an empty or absent value keeps the
// saved one, so the form never needs to show a key. SumUp documents no key
// prefix, so keys are only trimmed.
func (p *Provider) PutSettings(c *echo.Context) error {
	ctx := c.Request().Context()
	tenant := auth.MustIdentity(ctx).TenantID
	var in Settings
	if err := json.NewDecoder(c.Request().Body).Decode(&in); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	s, err := p.load(ctx, tenant)
	if err != nil {
		return err
	}
	s.Enabled = in.Enabled
	for _, f := range []struct{ in, saved *string }{
		{&in.APIKey, &s.APIKey}, {&in.AffiliateKey, &s.AffiliateKey},
		{&in.AffiliateAppID, &s.AffiliateAppID}, {&in.MerchantCode, &s.MerchantCode},
	} {
		if v := strings.TrimSpace(*f.in); v != "" {
			*f.saved = v
		}
	}
	raw, _ := json.Marshal(s)
	if err := p.store.Set(ctx, tenant, uuid.Nil, SettingsKey, string(raw)); err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}
