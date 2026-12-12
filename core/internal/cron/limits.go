package cron

import (
	"context"
	"core/internal/httperr"
	"encoding/json"
	"fmt"
	"net/http"

	"core/internal/auth"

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

// LoadLimits reads a tenant's limits; absent or unreadable reads as the
// defaults rather than failing a run.
func LoadLimits(ctx context.Context, store SettingsStore, tenant uuid.UUID) (Limits, error) {
	raw, ok, err := store.Get(ctx, tenant, uuid.Nil, LimitsKey)
	if err != nil || !ok || raw == "" {
		return DefaultLimits(), err
	}
	var l Limits
	if json.Unmarshal([]byte(raw), &l) != nil || l.Validate() != nil {
		return DefaultLimits(), nil
	}
	return l, nil
}

// LimitsHandler serves GET|PUT /api/v1/settings/cron
// (settings:cron:read|write, route-derived).
type LimitsHandler struct{ store SettingsStore }

func NewLimitsHandler(store SettingsStore) *LimitsHandler { return &LimitsHandler{store: store} }

func (h *LimitsHandler) GetLimits(c *echo.Context) error {
	ctx := c.Request().Context()
	l, err := LoadLimits(ctx, h.store, auth.MustIdentity(ctx).TenantID)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, l)
}

func (h *LimitsHandler) PutLimits(c *echo.Context) error {
	ctx := c.Request().Context()
	var l Limits
	if err := json.NewDecoder(c.Request().Body).Decode(&l); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if err := l.Validate(); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
	}
	raw, _ := json.Marshal(l)
	if err := h.store.Set(ctx, auth.MustIdentity(ctx).TenantID, uuid.Nil, LimitsKey, string(raw)); err != nil {
		return err
	}
	return c.JSON(http.StatusOK, l)
}
