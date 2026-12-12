package cron

import (
	"context"
	"fmt"

	"core/internal/settings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// LimitsKey holds a workspace's per-run limits for code crons, as JSON, in
// app_settings' tenant-wide slot (company_id = uuid.Nil).
const LimitsKey = "cron.limits"

// Limits caps one code cron run (ADR-046). The ranges in Validate are hard
// ceilings: a workspace admin must not be able to let one cron exhaust a
// server other workspaces share.
type Limits struct {
	MemoryMB       int `json:"memory_mb"`
	TimeoutSeconds int `json:"timeout_seconds"`
	MaxAPICalls    int `json:"max_api_calls"`
}

// DefaultLimits are what a workspace that never saved limits gets.
func DefaultLimits() Limits { return Limits{MemoryMB: 64, TimeoutSeconds: 60, MaxAPICalls: 1000} }

// Validate refuses values outside the hard ceilings.
func (l Limits) Validate() error {
	for _, r := range []struct {
		name        string
		v, min, max int
	}{
		{"memory_mb", l.MemoryMB, 16, 512},
		{"timeout_seconds", l.TimeoutSeconds, 5, 900},
		{"max_api_calls", l.MaxAPICalls, 1, 100000},
	} {
		if r.v < r.min || r.v > r.max {
			return fmt.Errorf("%s must be between %d and %d", r.name, r.min, r.max)
		}
	}
	return nil
}

// SettingsStore is what limits need from internal/settings.Repository.
type SettingsStore interface {
	Get(ctx context.Context, tenantID, companyID uuid.UUID, key string) (string, bool, error)
	Set(ctx context.Context, tenantID, companyID uuid.UUID, key, value string) error
}

// LimitsDef is the setting's definition: tenant-wide, DefaultLimits, Validate's ceilings.
var LimitsDef = settings.Def[Limits]{Key: LimitsKey, Default: DefaultLimits, Validate: func(l *Limits) error { return l.Validate() }}

// LoadLimits reads a tenant's limits; absent or unreadable reads as the
// defaults rather than failing a run.
func LoadLimits(ctx context.Context, store SettingsStore, tenant uuid.UUID) (Limits, error) {
	return LimitsDef.Load(ctx, settings.Source{Store: store}, tenant, uuid.Nil)
}

// MountLimits serves GET|PUT /settings/cron (settings:cron:read|write, route-derived).
func MountLimits(g *echo.Group, store SettingsStore) {
	settings.Mount(g, "/cron", LimitsDef, settings.Source{Store: store})
}
