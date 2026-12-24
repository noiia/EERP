package propertymanagement

import (
	"context"
	"core/internal/httperr"
	"net/http"

	"core/internal/auth"
	"core/internal/settings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// SettingsKey holds the Property management app's workspace settings as JSON,
// in app_settings' tenant-wide slot (company_id = uuid.Nil). Edited in
// Settings -> Apps -> Property management.
const SettingsKey = "propertymanagement.settings"

// Settings are the Property management app's workspace settings. The zero
// value is the default — a tenant that never saved any reads as all false.
type Settings struct {
	// DisplayTaxesOnReport prints the Tax column on rent receipt PDFs.
	DisplayTaxesOnReport bool `json:"display_taxes_on_report"`
}

// SettingsDef is the setting's definition: tenant-wide, zero value by default.
var SettingsDef = settings.Def[Settings]{Key: SettingsKey, Default: func() Settings { return Settings{} }}

// LoadSettings reads the tenant's settings; absent reads as the zero value.
func LoadSettings(ctx context.Context, store *settings.Repository, tenant uuid.UUID) (Settings, error) {
	return SettingsDef.Load(ctx, settings.Source{Store: store}, tenant, uuid.Nil)
}

// MountSettings serves GET|PUT /settings/propertymanagement
// (settings:propertymanagement:*, route-derived).
func (h *Handler) MountSettings(g *echo.Group) {
	settings.Mount(g, "/propertymanagement", SettingsDef, settings.Source{Store: h.settingsStore})
}

// GetRentReceipt handles GET /api/v1/property_management_rent_receipt/:id:
// the generic read plus a computed, non-stored display_taxes key — the
// workspace's DisplayTaxesOnReport as it is NOW, which the rent receipt
// report's Tax column reads (rent_receipt_report.ts). The PDF is rendered at
// (re)generation, so it follows the setting at that moment.
func (h *Handler) GetRentReceipt(c *echo.Context) error {
	ctx := c.Request().Context()
	identity, ok := auth.IdentityFromContext(ctx)
	if !ok {
		return echo.NewHTTPError(http.StatusUnauthorized, "authentication required")
	}
	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	receipt, err := findOwned(ctx, h.rentReceipts, id, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Rent receipt not found.")
	}
	s, err := LoadSettings(ctx, h.settingsStore, identity.TenantID)
	if err != nil {
		return err
	}
	out := toColumnMap(h.rentReceipts, receipt)
	out["display_taxes"] = s.DisplayTaxesOnReport
	return c.JSON(http.StatusOK, out)
}
