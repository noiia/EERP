// Package paymentsumup is the SumUp terminal provider (Point of Sale): card
// payments on a paired SumUp Solo reader over SumUp's Cloud API (no SDK). It
// counts as connected when this module is active (App Store) AND the tenant
// saved its API key, affiliate key, affiliate app id and merchant code.
package paymentsumup

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"core/internal/module"
	"core/internal/payment"

	"github.com/google/uuid"
)

// Name is the module and provider name.
const Name = "payment_sumup"

// SettingsKey holds the tenant's SumUp settings (JSON) in app_settings'
// tenant-wide slot. The keys never leave Go: the settings GET only says
// whether each is set.
const SettingsKey = "integrations.sumup"

// Settings are a tenant's SumUp connection.
type Settings struct {
	Enabled        bool   `json:"enabled"`
	APIKey         string `json:"api_key"`
	AffiliateKey   string `json:"affiliate_key"`
	AffiliateAppID string `json:"affiliate_app_id"`
	MerchantCode   string `json:"merchant_code"`
}

// Store is the app_settings access the provider needs (internal/settings.Repository).
type Store interface {
	Get(ctx context.Context, tenantID, companyID uuid.UUID, key string) (string, bool, error)
	Set(ctx context.Context, tenantID, companyID uuid.UUID, key, value string) error
}

// Provider implements payment.TerminalProvider.
type Provider struct {
	store   Store
	baseURL string
	client  *http.Client
}

var instance = &Provider{baseURL: "https://api.sumup.com", client: &http.Client{Timeout: 20 * time.Second}}

func init() {
	module.RegisterGoModule(sumupModule{})
	payment.RegisterTerminal(Name, instance)
}

// Use gives the provider its settings store; called once at boot (internal/app).
func Use(store Store) *Provider {
	instance.store = store
	return instance
}

type sumupModule struct{}

func (sumupModule) Name() string    { return Name }
func (sumupModule) Register() error { return nil } // no table: settings live in app_settings

func (p *Provider) load(ctx context.Context, tenant uuid.UUID) (Settings, error) {
	var s Settings
	if p.store == nil {
		return s, nil
	}
	raw, ok, err := p.store.Get(ctx, tenant, uuid.Nil, SettingsKey)
	if err != nil || !ok || raw == "" {
		return s, err
	}
	return s, json.Unmarshal([]byte(raw), &s)
}

// Configured: enabled, with every key saved.
func (p *Provider) Configured(ctx context.Context, tenant uuid.UUID) (bool, error) {
	s, err := p.load(ctx, tenant)
	return s.Enabled && s.APIKey != "" && s.AffiliateKey != "" && s.AffiliateAppID != "" && s.MerchantCode != "", err
}
