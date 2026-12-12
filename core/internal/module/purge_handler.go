package module

import (
	"context"
	"core/internal/httperr"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// purgeService is the call-site view of *PurgeService.
type purgeService interface {
	Schedule(ctx context.Context, module string, tenant, user uuid.UUID) (ModulePurge, error)
	Rollback(ctx context.Context, id uuid.UUID) (ModulePurge, error)
	List(ctx context.Context) ([]PurgeView, error)
	DelayDays(ctx context.Context) (int, error)
	SetDelayDays(ctx context.Context, days int) error
}

// PurgeHandler serves /api/v1/module_purges. Purges span every tenant, so the
// permissions are held by *:*:* only by default (like backups).
type PurgeHandler struct {
	svc purgeService
	who func(ctx context.Context) (tenant, user uuid.UUID)
}

// NewPurgeHandler builds the handler over svc. who resolves the caller from the
// request (app.go passes auth.MustIdentity): importing internal/auth here would
// make an import cycle through the test helpers (auth -> mail -> testdb -> module).
func NewPurgeHandler(svc purgeService, who func(ctx context.Context) (tenant, user uuid.UUID)) *PurgeHandler {
	return &PurgeHandler{svc: svc, who: who}
}

// Mount registers the routes on g (behind JWT + permissions).
func (h *PurgeHandler) Mount(g *echo.Group) {
	g.GET("", h.List)
	g.POST("", h.Schedule)
	g.DELETE("/:id", h.Rollback)
	g.GET("/settings", h.GetSettings)
	g.PUT("/settings", h.PutSettings)
}

// fail maps a service sentinel to its status code; anything else is a 500.
func (h *PurgeHandler) fail(c *echo.Context, err error) error {
	for _, m := range []struct {
		err    error
		status int
		code   string
	}{
		{ErrModuleNotFound, http.StatusNotFound, "NOT_FOUND"},
		{ErrPurgeNotFound, http.StatusNotFound, "NOT_FOUND"},
		{ErrNotPurgeable, http.StatusUnprocessableEntity, "NOT_PURGEABLE"},
		{ErrModuleActive, http.StatusConflict, "MODULE_ACTIVE"},
		{ErrDependentActive, http.StatusConflict, "DEPENDENT_ACTIVE"},
		{ErrPurgePending, http.StatusConflict, "PURGE_PENDING"},
		{ErrPurgeNotPending, http.StatusConflict, "PURGE_NOT_PENDING"},
		{ErrInvalidDelay, http.StatusBadRequest, "VALIDATION_ERROR"},
	} {
		if errors.Is(err, m.err) {
			return httperr.Write(c, m.status, m.code, m.err.Error())
		}
	}
	return fmt.Errorf("module purges: %w", err)
}

// List handles GET /api/v1/module_purges.
func (h *PurgeHandler) List(c *echo.Context) error {
	rows, err := h.svc.List(c.Request().Context())
	if err != nil {
		return h.fail(c, err)
	}
	return c.JSON(http.StatusOK, map[string]any{"data": rows, "total": len(rows)})
}

// Schedule handles POST /api/v1/module_purges {module}.
func (h *PurgeHandler) Schedule(c *echo.Context) error {
	var body struct {
		Module string `json:"module"`
	}
	if err := json.NewDecoder(c.Request().Body).Decode(&body); err != nil || body.Module == "" {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", `"module" is required.`)
	}
	ctx := c.Request().Context()
	tenant, user := h.who(ctx)
	p, err := h.svc.Schedule(ctx, body.Module, tenant, user)
	if err != nil {
		return h.fail(c, err)
	}
	return c.JSON(http.StatusCreated, p)
}

// Rollback handles DELETE /api/v1/module_purges/:id.
func (h *PurgeHandler) Rollback(c *echo.Context) error {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", ErrPurgeNotFound.Error())
	}
	p, err := h.svc.Rollback(c.Request().Context(), id)
	if err != nil {
		return h.fail(c, err)
	}
	return c.JSON(http.StatusOK, p)
}

// GetSettings handles GET /api/v1/module_purges/settings.
func (h *PurgeHandler) GetSettings(c *echo.Context) error {
	d, err := h.svc.DelayDays(c.Request().Context())
	if err != nil {
		return h.fail(c, err)
	}
	return c.JSON(http.StatusOK, map[string]int{"delay_days": d})
}

// PutSettings handles PUT /api/v1/module_purges/settings {delay_days}.
func (h *PurgeHandler) PutSettings(c *echo.Context) error {
	var body struct {
		Days int `json:"delay_days"`
	}
	if err := json.NewDecoder(c.Request().Body).Decode(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if err := h.svc.SetDelayDays(c.Request().Context(), body.Days); err != nil {
		return h.fail(c, err)
	}
	return c.JSON(http.StatusOK, map[string]int{"delay_days": body.Days})
}
