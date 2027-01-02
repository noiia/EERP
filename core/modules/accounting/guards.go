package accounting

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"core/internal/auth"
	"core/orm"

	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
)

// The move create/update middlewares in front of the generic account_move
// CRUD: create always starts as a draft with no number and zeroed amounts
// in the caller's active company; update restores every server-owned field
// from the stored row and refuses a move_type change. The generic handler
// answers the 404 when the row is absent (the body is put back first).

func readBody(c *echo.Context) (map[string]any, error) {
	raw, err := io.ReadAll(c.Request().Body)
	if err != nil {
		return nil, refuse(http.StatusBadRequest, "VALIDATION_ERROR", "Unreadable request body.")
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil || body == nil {
		return nil, refuse(http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	return body, nil
}

func writeBody(c *echo.Context, body map[string]any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	c.Request().Body = io.NopCloser(bytes.NewReader(raw))
	c.Request().ContentLength = int64(len(raw))
	return nil
}

func floatPtr(v *float64) any {
	if v == nil {
		return 0.0
	}
	return *v
}

func boolPtr(v *bool) any {
	if v == nil {
		return false
	}
	return *v
}

var moveTypes = map[string]bool{
	"out_invoice": true, "out_refund": true, "in_invoice": true, "in_refund": true,
}

// InitializeOnCreate wraps the generic POST /api/v1/account_move.
func (h *Handler) InitializeOnCreate(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		body, err := readBody(c)
		if err != nil {
			return reply(c, err)
		}
		mt, _ := body["move_type"].(string)
		if !moveTypes[mt] {
			return reply(c, refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR",
				"move_type must be one of out_invoice, out_refund, in_invoice, in_refund."))
		}
		co, err := h.companies.ResolveActive(ctx, identity.TenantID, identity.UserID)
		if err != nil {
			return err
		}
		body["state"] = "draft"
		body["payment_state"] = "not_paid"
		body["number"] = ""
		body["is_sent"] = false
		body["amount_untaxed"] = 0.0
		body["amount_tax"] = 0.0
		body["amount_total"] = 0.0
		body["amount_paid"] = 0.0
		body["amount_residual"] = 0.0
		body["company_id"] = co.ID.String()
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}

// GuardOnUpdate wraps the generic PUT /api/v1/account_move/:id.
func (h *Handler) GuardOnUpdate(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := c.Request().Context()
		identity := auth.MustIdentity(ctx)
		id, err := pathID(c)
		if err != nil {
			return reply(c, err)
		}
		body, err := readBody(c)
		if err != nil {
			return reply(c, err)
		}
		stored, err := findOwned(ctx, orm.MustRepo[AccountMove](h.db), id, identity.TenantID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				// The generic handler answers the 404 — with the body put back.
				if err := writeBody(c, body); err != nil {
					return err
				}
				return next(c)
			}
			return err
		}
		if mt, ok := body["move_type"].(string); ok && mt != "" && mt != stored.MoveType {
			return reply(c, refuse(http.StatusConflict, "CONFLICT", "move_type cannot be changed."))
		}
		body["move_type"] = stored.MoveType
		body["company_id"] = stored.CompanyID.String()
		body["number"] = stored.Number
		body["state"] = stored.State
		body["is_sent"] = boolPtr(stored.IsSent)
		body["payment_state"] = stored.PaymentState
		body["amount_untaxed"] = floatPtr(stored.AmountUntaxed)
		body["amount_tax"] = floatPtr(stored.AmountTax)
		body["amount_total"] = floatPtr(stored.AmountTotal)
		body["amount_paid"] = floatPtr(stored.AmountPaid)
		body["amount_residual"] = floatPtr(stored.AmountResidual)
		if err := writeBody(c, body); err != nil {
			return err
		}
		return next(c)
	}
}
