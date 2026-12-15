package warehouse

import (
	"context"
	"fmt"
	"net/http"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/httperr"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// Guard holds the write rules of the stock tables.
type Guard struct {
	db        *orm.DB
	companies *company.Repository
}

func NewGuard(db *orm.DB, companies *company.Repository) *Guard {
	return &Guard{db: db, companies: companies}
}

func badKind(c *echo.Context) error {
	return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
		"Kind must be warehouse (markets are created by the point of sale).", []string{"kind"})
}

// OnLocationWrite wraps POST/PUT /api/v1/stock_location: kind is always
// warehouse and immutable; a create defaults company_id to the active company.
func (g *Guard) OnLocationWrite(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		body, err := readBody(c)
		if err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
		}
		if c.Request().Method == http.MethodPost {
			if v, ok := body["kind"]; !ok || v == nil || v == "" {
				body["kind"] = LocationWarehouse
			}
			if v, ok := body["company_id"]; !ok || v == nil || v == "" {
				active, err := g.companies.ResolveActive(ctx, identity.TenantID, identity.UserID)
				if err != nil {
					return err
				}
				body["company_id"] = active.ID
			}
		}
		if v, ok := body["kind"]; ok && v != LocationWarehouse {
			return badKind(c)
		}
		if c.Request().Method == http.MethodPut {
			if id, err := echo.PathParam[uuid.UUID](c, "id"); err == nil {
				var kind string
				err := g.db.QueryRow(ctx, `SELECT kind FROM stock_location WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
					id, identity.TenantID).Scan(&kind)
				if err == nil && kind != LocationWarehouse {
					return badKind(c) // a market's kind (and row) is never edited here
				}
			}
		}
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

// CreateMarketLocation creates the market location of a point of sale — the
// only path that makes kind = market.
func CreateMarketLocation(ctx context.Context, ex orm.Executor, tenant uuid.UUID, company *uuid.UUID, name string) (uuid.UUID, error) {
	var id uuid.UUID
	err := ex.QueryRow(ctx, `INSERT INTO stock_location (tenant_id, name, kind, company_id, active) VALUES ($1,$2,$3,$4,true) RETURNING id`,
		tenant, name, LocationMarket, company).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("warehouse: create market location: %w", err)
	}
	return id, nil
}

// RefuseWrite answers 405 on the generic write verbs of the stock tables,
// which only validated movements may change.
func RefuseWrite(c *echo.Context) error {
	return httperr.Write(c, http.StatusMethodNotAllowed, "IMMUTABLE", "Stock changes only through validated movements.")
}
