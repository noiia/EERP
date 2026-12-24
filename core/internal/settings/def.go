package settings

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/httperr"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// A typed setting definition (#120): one app_settings key stored as JSON, its scope,
// its default and its validation — and, through Mount, its GET/PUT routes. Every
// setting defined this way behaves the same:
//
//   - Load: absent reads as Default(); stored keys are decoded onto it, so a key
//     missing from the stored JSON keeps its default; a corrupt or invalid stored
//     value reads as the default too (never fails a business write).
//   - GET answers the loaded value; PUT decodes the body onto Default(), validates
//     (Validate may normalize), stores it and answers 200 with the stored value.
//     A malformed body or a Validate error is a 400 VALIDATION_ERROR.
//
// Settings with side effects (secrets, host checks) keep a thin handler of their own.

type Scope int

const (
	// TenantWide stores the setting in the tenant's company_id = uuid.Nil slot.
	TenantWide Scope = iota
	// ActiveCompany stores it per company: the caller's active company.
	ActiveCompany
)

type Def[T any] struct {
	Key   string
	Scope Scope
	// Default returns a fresh default value.
	Default func() T
	// Validate checks (and may normalize) a value; nil accepts anything. Its error
	// message is shown to the user.
	Validate func(*T) error
	// Encode/Decode, both set, store the value as a raw string instead of JSON —
	// for the settings stored that way before Def existed (tax, units), so their
	// rows need no conversion. Decode's error reads as the default.
	Encode func(T) string
	Decode func(raw string) (T, error)
}

func (d Def[T]) decode(raw string) (T, bool) {
	if d.Decode != nil {
		v, err := d.Decode(raw)
		return v, err == nil
	}
	v := d.Default()
	return v, json.Unmarshal([]byte(raw), &v) == nil
}

func (d Def[T]) encode(v T) (string, error) {
	if d.Encode != nil {
		return d.Encode(v), nil
	}
	raw, err := json.Marshal(v)
	return string(raw), err
}

// Source is where settings live; Companies is only needed for ActiveCompany scope.
type Source struct {
	Store interface {
		Get(ctx context.Context, tenantID, companyID uuid.UUID, key string) (string, bool, error)
		Set(ctx context.Context, tenantID, companyID uuid.UUID, key, value string) error
	}
	Companies interface {
		ResolveActive(ctx context.Context, tenantID, userID uuid.UUID) (company.Company, error)
	}
}

func (d Def[T]) slot(ctx context.Context, src Source, tenant, user uuid.UUID) (uuid.UUID, error) {
	if d.Scope == TenantWide {
		return uuid.Nil, nil
	}
	co, err := src.Companies.ResolveActive(ctx, tenant, user)
	if err != nil {
		return uuid.Nil, fmt.Errorf("settings: resolve active company: %w", err)
	}
	return co.ID, nil
}

// Load reads the setting for tenant (and, for ActiveCompany, user's active company).
func (d Def[T]) Load(ctx context.Context, src Source, tenant, user uuid.UUID) (T, error) {
	slot, err := d.slot(ctx, src, tenant, user)
	if err != nil {
		return d.Default(), err
	}
	raw, ok, err := src.Store.Get(ctx, tenant, slot, d.Key)
	if err != nil {
		return d.Default(), fmt.Errorf("settings: get %s: %w", d.Key, err)
	}
	if !ok || raw == "" {
		return d.Default(), nil
	}
	v, decoded := d.decode(raw)
	if !decoded || (d.Validate != nil && d.Validate(&v) != nil) {
		return d.Default(), nil
	}
	return v, nil
}

// Mount serves GET and PUT path on g; permissions stay route-derived.
func Mount[T any](g *echo.Group, path string, d Def[T], src Source) {
	g.GET(path, d.Get(src))
	g.PUT(path, d.Put(src))
}

func (d Def[T]) Get(src Source) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		id := auth.MustIdentity(ctx)
		v, err := d.Load(ctx, src, id.TenantID, id.UserID)
		if err != nil {
			return err
		}
		return c.JSON(http.StatusOK, v)
	}
}

func (d Def[T]) Put(src Source) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		id := auth.MustIdentity(ctx)
		v := d.Default()
		if err := json.NewDecoder(c.Request().Body).Decode(&v); err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
		if d.Validate != nil {
			if err := d.Validate(&v); err != nil {
				return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
			}
		}
		slot, err := d.slot(ctx, src, id.TenantID, id.UserID)
		if err != nil {
			return err
		}
		raw, err := d.encode(v)
		if err != nil {
			return err
		}
		if err := src.Store.Set(ctx, id.TenantID, slot, d.Key, raw); err != nil {
			return fmt.Errorf("settings: set %s: %w", d.Key, err)
		}
		return c.JSON(http.StatusOK, v)
	}
}
