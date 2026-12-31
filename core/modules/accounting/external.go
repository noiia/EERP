package accounting

import (
	"context"
	"errors"
	"fmt"

	"core/internal/settings"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Moves raised by other modules (event bookings, purchase orders) inside
// their own transaction, with no logged-in user: the draft is built through
// the same variant snapshot / product-tax / recompute path as a line typed
// in the move form, and Post/Cancel run the same internal helpers as the
// HTTP routes, taking the tenant explicitly.

// MoveRequest describes a draft move to create. CompanyID is the numbering
// company and also determines the tenant; state, number, payment state and
// amounts are server-set.
type MoveRequest struct {
	MoveType        string
	CompanyID       uuid.UUID
	PartnerID       *uuid.UUID
	PartnerName     string
	PartnerEmail    string
	Subject         string
	Reference       string
	VendorReference string
	OriginTable     string
	OriginID        *uuid.UUID
	OriginRef       string
	Lines           []MoveRequestLine
}

// MoveRequestLine is one line of a MoveRequest. UnitPrice, when set,
// overrides the variant's base price.
type MoveRequestLine struct {
	VariantID uuid.UUID
	Quantity  float64
	UomID     *uuid.UUID
	UnitPrice *float64
}

// workspaceTaxIncluded is the tenant's tax price mode with no user to
// resolve an active company from: the first company's setting stands for
// the workspace (ported from sale).
func workspaceTaxIncluded(ctx context.Context, ex orm.Executor, tenant uuid.UUID) (bool, error) {
	var mode string
	err := ex.QueryRow(ctx, `SELECT s.value FROM app_settings s JOIN company c ON c.id = s.company_id
		WHERE s.tenant_id = $1 AND s.key = $2 AND s.deleted_at IS NULL ORDER BY c.created_at LIMIT 1`,
		tenant, settings.TaxPriceModeKey).Scan(&mode)
	if errors.Is(err, orm.ErrNotFound) {
		return false, nil
	}
	return mode == settings.TaxPriceModeIncluded, err
}

// CreateMove inserts a draft move with one line per MoveRequestLine through
// ex (the caller's transaction) and returns the new move's id.
func CreateMove(ctx context.Context, ex orm.Executor, req MoveRequest) (uuid.UUID, error) {
	if !moveTypes[req.MoveType] {
		return uuid.Nil, fmt.Errorf("accounting: invalid move_type %q", req.MoveType)
	}
	var tenant uuid.UUID
	err := ex.QueryRow(ctx, `SELECT tenant_id FROM company WHERE id = $1 AND deleted_at IS NULL`, req.CompanyID).Scan(&tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, fmt.Errorf("accounting: no such company %v", req.CompanyID)
		}
		return uuid.Nil, err
	}
	included, err := workspaceTaxIncluded(ctx, ex, tenant)
	if err != nil {
		return uuid.Nil, err
	}
	zero := 0.0
	isSent := false
	move := AccountMove{
		MoveType: req.MoveType, CompanyID: req.CompanyID, PartnerID: req.PartnerID,
		PartnerName: req.PartnerName, PartnerEmail: req.PartnerEmail,
		Subject: req.Subject, Reference: req.Reference, VendorReference: req.VendorReference,
		OriginTable: req.OriginTable, OriginID: req.OriginID, OriginRef: req.OriginRef,
		State: "draft", IsSent: &isSent, PaymentState: "not_paid",
		AmountUntaxed: &zero, AmountTax: &zero, AmountTotal: &zero, AmountPaid: &zero, AmountResidual: &zero,
		TenantID: tenant,
	}
	created, err := orm.MustRepo[AccountMove](ex).Create(ctx, move)
	if err != nil {
		return uuid.Nil, fmt.Errorf("accounting: create move: %w", err)
	}
	for _, rl := range req.Lines {
		line := AccountMoveLine{VariantID: rl.VariantID, Quantity: rl.Quantity, UomID: rl.UomID, TenantID: tenant}
		productID, err := snapshotFromVariant(ctx, ex, tenant, &line)
		if err != nil {
			return uuid.Nil, fmt.Errorf("accounting: move line variant: %w", err)
		}
		if rl.UnitPrice != nil {
			line.UnitPrice = *rl.UnitPrice
		}
		taxes, err := ProductTaxes(ctx, ex, tenant, productID, req.MoveType)
		if err != nil {
			return uuid.Nil, err
		}
		line.Subtotal, line.Total = ComputeLineTotal(line.Quantity*line.UnitPrice, taxes, included)
		line.MoveID = created.ID
		createdLine, err := orm.MustRepo[AccountMoveLine](ex).Create(ctx, line)
		if err != nil {
			return uuid.Nil, fmt.Errorf("accounting: create move line: %w", err)
		}
		if err := linkLineTaxes(ctx, ex, tenant, createdLine.ID, taxes); err != nil {
			return uuid.Nil, err
		}
	}
	if err := recomputeTotals(ctx, ex, tenant, created.ID); err != nil {
		return uuid.Nil, err
	}
	if err := notifyLinesChanged(ctx, ex, tenant, created.ID); err != nil {
		return uuid.Nil, err
	}
	return created.ID, nil
}

// Post posts a draft move through ex (the caller's transaction), numbering
// it from the move's stored company's sequence — the exported twin of the
// HTTP Post route, which does the same.
func Post(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error {
	included, err := workspaceTaxIncluded(ctx, ex, tenant)
	if err != nil {
		return err
	}
	return doPost(ctx, ex, tenant, id, included)
}

// Cancel cancels a draft move, or a posted move with no live payment,
// through ex (the caller's transaction) — the exported twin of the HTTP
// Cancel route.
func Cancel(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error {
	return doCancel(ctx, ex, tenant, id)
}
