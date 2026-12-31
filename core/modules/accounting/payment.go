package accounting

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"core/internal/auth"
	"core/internal/httperr"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
)

// Payments against posted moves. POST /api/v1/account_payment is hand-mounted
// (the generic create would skip the posted/residual checks); PUT is always
// refused and DELETE soft-deletes and recomputes the move in the same
// transaction. RegisterPayment is the exported twin for other modules, run
// on the caller's executor/transaction.

var paymentMethods = map[string]bool{
	"cash": true, "card": true, "transfer": true, "cheque": true, "online": true,
}

// lockMoveRow takes a row lock on the move (id + tenant) for the duration
// of the caller's transaction, serializing payment creation/deletion
// against each other. A missing move is not an error here: loadMove
// answers the 404 right after.
func lockMoveRow(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error {
	var id uuid.UUID
	err := ex.QueryRow(ctx, `SELECT id FROM account_move
		WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL FOR UPDATE`, moveID, tenant).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}

// registerPayment inserts one payment on a posted move and recomputes the
// move's payment rollup, on ex. company_id is copied from the move, never
// taken from the caller; a nil date defaults to today.
func registerPayment(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID, amount float64, method, reference string, date *time.Time) (AccountPayment, error) {
	if err := lockMoveRow(ctx, ex, tenant, moveID); err != nil {
		return AccountPayment{}, err
	}
	move, err := loadMove(ctx, ex, tenant, moveID)
	if err != nil {
		return AccountPayment{}, err
	}
	if move.State != "posted" {
		return AccountPayment{}, refuse(http.StatusConflict, "NOT_POSTED", "Only a posted move can be paid.")
	}
	if !paymentMethods[method] {
		return AccountPayment{}, refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", "method must be one of cash, card, transfer, cheque, online.")
	}
	if amount <= 0 {
		return AccountPayment{}, refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Payment amount must be greater than zero.")
	}
	residual := 0.0
	if move.AmountResidual != nil {
		residual = *move.AmountResidual
	}
	if amount > residual {
		return AccountPayment{}, refuse(http.StatusUnprocessableEntity, "OVERPAYMENT", "Payment exceeds the move's remaining amount.")
	}
	if date == nil {
		now := time.Now()
		date = &now
	}
	created, err := orm.MustRepo[AccountPayment](ex).Create(ctx, AccountPayment{
		MoveID:    moveID,
		CompanyID: move.CompanyID,
		Date:      date,
		Amount:    amount,
		Method:    method,
		Reference: reference,
		TenantID:  tenant,
	})
	if err != nil {
		return AccountPayment{}, fmt.Errorf("accounting: create payment: %w", err)
	}
	if err := recomputePaymentState(ctx, ex, tenant, moveID); err != nil {
		return AccountPayment{}, err
	}
	return created, nil
}

// RegisterPayment records a payment against a posted move through ex (the
// caller's transaction), recomputing amount_paid, amount_residual and
// payment_state. method must be cash, card, transfer, cheque or online; a
// nil date defaults to today.
func RegisterPayment(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID, amount float64, method, reference string, date *time.Time) error {
	_, err := registerPayment(ctx, ex, tenant, moveID, amount, method, reference, date)
	return err
}

// recomputePaymentState sums the move's live payments only and rewrites
// amount_paid, amount_residual = amount_total - amount_paid and
// payment_state (not_paid / partial / paid).
func recomputePaymentState(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error {
	move, err := findOwned(ctx, orm.MustRepo[AccountMove](ex), moveID, tenant)
	if err != nil {
		return err
	}
	var paid float64
	if err := ex.QueryRow(ctx, `SELECT COALESCE(SUM(amount), 0) FROM account_payment
		WHERE move_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, moveID, tenant).Scan(&paid); err != nil {
		return err
	}
	total := 0.0
	if move.AmountTotal != nil {
		total = *move.AmountTotal
	}
	residual := total - paid
	state := "not_paid"
	switch {
	case paid > 0 && residual > 1e-9:
		state = "partial"
	case paid > 0:
		state = "paid"
	}
	move.AmountPaid = &paid
	move.AmountResidual = &residual
	move.PaymentState = state
	_, err = orm.MustRepo[AccountMove](ex).Update(ctx, move, moveID)
	return err
}

// CreatePayment handles POST /api/v1/account_payment.
func (h *Handler) CreatePayment(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	var body AccountPayment
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}

	var created AccountPayment
	err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		var err error
		created, err = registerPayment(ctx, tx, identity.TenantID, body.MoveID, body.Amount, body.Method, body.Reference, body.Date)
		return err
	})
	if err != nil {
		return reply(c, err)
	}
	return c.JSON(http.StatusCreated, toColumnMap(orm.MustRepo[AccountPayment](h.db), created))
}

// DeletePayment handles DELETE /api/v1/account_payment/:id: soft-delete the
// payment and recompute the move in the same transaction.
func (h *Handler) DeletePayment(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	existing, err := findOwned(ctx, orm.MustRepo[AccountPayment](h.db), id, identity.TenantID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Payment not found.")
		}
		return err
	}

	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		if err := lockMoveRow(ctx, tx, identity.TenantID, existing.MoveID); err != nil {
			return err
		}
		if _, err := orm.MustRepo[AccountPayment](tx).Delete(ctx, id); err != nil {
			return err
		}
		return recomputePaymentState(ctx, tx, identity.TenantID, existing.MoveID)
	})
	if err != nil {
		return reply(c, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// RejectPaymentUpdate handles PUT /api/v1/account_payment/:id: payments are
// immutable once recorded; remove and re-record instead.
func (h *Handler) RejectPaymentUpdate(c *echo.Context) error {
	return httperr.Write(c, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Payments cannot be updated; delete and re-record the payment instead.")
}
