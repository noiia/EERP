package accounting

import (
	"context"
	"errors"
	"fmt"
	"math"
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
// (the generic create would skip the posted/residual checks); PUT and
// restore are always refused as immutable, and DELETE soft-deletes and
// recomputes the move in the same transaction, refused on a cancelled
// move. RegisterPayment is the exported twin for other modules, run on the
// caller's executor/transaction.

var paymentMethods = map[string]bool{
	"cash": true, "card": true, "transfer": true, "cheque": true, "online": true,
}

// paymentTolerance is the slack allowed around a move's residual: a payment
// up to residual+paymentTolerance is accepted, and a residual at or below
// paymentTolerance counts as paid.
const paymentTolerance = 0.005

// Sentinels returned by RegisterPayment; the HTTP handler maps them onto
// workflowError statuses/codes.
var (
	ErrNotPosted     = errors.New("accounting: only a posted move can be paid")
	ErrOverpayment   = errors.New("accounting: payment exceeds the move's remaining amount")
	ErrBadMethod     = errors.New("accounting: method must be one of cash, card, transfer, cheque, online")
	ErrInvalidAmount = errors.New("accounting: payment amount must be greater than zero")
)

// Payment is one payment to record against a posted move. A zero Date
// defaults to today; Provider (e.g. "payment_stripe") is stored as-is.
type Payment struct {
	Date      time.Time
	Amount    float64
	Method    string
	Reference string
	Provider  *string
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
// taken from the caller; a zero date defaults to today.
func registerPayment(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID, p Payment) (uuid.UUID, error) {
	if err := lockMoveRow(ctx, ex, tenant, moveID); err != nil {
		return uuid.Nil, err
	}
	move, err := loadMove(ctx, ex, tenant, moveID)
	if err != nil {
		return uuid.Nil, err
	}
	if move.State != "posted" {
		return uuid.Nil, ErrNotPosted
	}
	if !paymentMethods[p.Method] {
		return uuid.Nil, ErrBadMethod
	}
	if p.Amount <= 0 {
		return uuid.Nil, ErrInvalidAmount
	}
	residual := 0.0
	if move.AmountResidual != nil {
		residual = *move.AmountResidual
	}
	if p.Amount > residual+paymentTolerance {
		return uuid.Nil, ErrOverpayment
	}
	date := p.Date
	if date.IsZero() {
		date = time.Now()
	}
	created, err := orm.MustRepo[AccountPayment](ex).Create(ctx, AccountPayment{
		MoveID:    moveID,
		CompanyID: move.CompanyID,
		Date:      &date,
		Amount:    p.Amount,
		Method:    p.Method,
		Reference: p.Reference,
		Provider:  p.Provider,
		TenantID:  tenant,
	})
	if err != nil {
		return uuid.Nil, fmt.Errorf("accounting: create payment: %w", err)
	}
	if err := recomputePaymentState(ctx, ex, tenant, moveID); err != nil {
		return uuid.Nil, err
	}
	return created.ID, nil
}

// RegisterPayment records a payment against a posted move inside tx (the
// caller's transaction), recomputing amount_paid, amount_residual and
// payment_state, and returns the new payment's id. Method must be cash,
// card, transfer, cheque or online; a zero Date defaults to today. A
// payment up to paymentTolerance over the residual is accepted. Refusals
// answer ErrNotPosted, ErrBadMethod, ErrInvalidAmount or ErrOverpayment.
func RegisterPayment(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID, p Payment) (uuid.UUID, error) {
	return registerPayment(ctx, tx, tenant, moveID, p)
}

// paymentRefusal maps RegisterPayment's sentinels onto the HTTP
// statuses/codes CreatePayment answers; any other error passes through.
func paymentRefusal(err error) error {
	switch {
	case errors.Is(err, ErrNotPosted):
		return refuse(http.StatusConflict, "NOT_POSTED", "Only a posted move can be paid.")
	case errors.Is(err, ErrOverpayment):
		return refuse(http.StatusUnprocessableEntity, "OVERPAYMENT", "Payment exceeds the move's remaining amount.")
	case errors.Is(err, ErrBadMethod):
		return refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", "method must be one of cash, card, transfer, cheque, online.")
	case errors.Is(err, ErrInvalidAmount):
		return refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Payment amount must be greater than zero.")
	}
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
	residual := math.Round((total-paid)*100) / 100
	state := "not_paid"
	switch {
	case paid > 0 && residual > paymentTolerance:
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
		date := time.Time{}
		if body.Date != nil {
			date = *body.Date
		}
		id, err := RegisterPayment(ctx, tx, identity.TenantID, body.MoveID, Payment{
			Date: date, Amount: body.Amount, Method: body.Method,
			Reference: body.Reference, Provider: body.Provider,
		})
		if err != nil {
			return paymentRefusal(err)
		}
		created, err = orm.MustRepo[AccountPayment](tx).FindOne(ctx,
			orm.Cond("id = $1 AND tenant_id = $2", id, identity.TenantID))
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
		move, err := loadMove(ctx, tx, identity.TenantID, existing.MoveID)
		if err != nil {
			return err
		}
		if move.State == "cancelled" {
			return refuse(http.StatusConflict, "NOT_POSTED", "Payments on a cancelled move cannot be deleted.")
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
	return httperr.Write(c, http.StatusMethodNotAllowed, "IMMUTABLE", "Payments cannot be updated; delete and re-record the payment instead.")
}

// RejectPaymentRestore handles POST /api/v1/account_payment/:id/restore:
// payments are immutable once recorded, so a deleted payment is never
// restored; record it again instead.
func (h *Handler) RejectPaymentRestore(c *echo.Context) error {
	return httperr.Write(c, http.StatusMethodNotAllowed, "IMMUTABLE", "Payments cannot be restored; delete and re-record the payment instead.")
}
