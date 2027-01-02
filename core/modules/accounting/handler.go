package accounting

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/httperr"
	"core/internal/settings"
	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
)

// Handler serves the overridden routes for account_move and its lines:
// move-line create/update/delete, move-line-tax create/delete and move
// delete. Move create/update go through the generic CRUD wrapped by
// InitializeOnCreate/GuardOnUpdate (guards.go); GET stays generic.
//
// Every line mutation resolves the line's variant into a product-price/tax/
// unit snapshot and rolls the move's amount_* totals back up, in one
// transaction, then notifies OnLinesChanged callbacks. A line write on a
// non-draft move is refused before any snapshot/tax side effects.
type Handler struct {
	db            *orm.DB
	settingsStore *settings.Repository
	companies     *company.Repository
}

func NewHandler(db *orm.DB, settingsStore *settings.Repository, companies *company.Repository) *Handler {
	return &Handler{db: db, settingsStore: settingsStore, companies: companies}
}

func (h *Handler) taxIncluded(ctx context.Context, identity auth.Identity) (bool, error) {
	return settings.ResolveTaxIncluded(ctx, h.settingsStore, h.companies, identity.TenantID, identity.UserID)
}

// workflowError is a refusal with its HTTP status and code (ported from sale).
type workflowError struct {
	status int
	code   string
	msg    string
	fields []string
}

func (e *workflowError) Error() string { return e.msg }

func refuse(status int, code, msg string) error {
	return &workflowError{status: status, code: code, msg: msg}
}

// refuseFields is refuse with the offending field names for the envelope.
func refuseFields(status int, code, msg string, fields []string) error {
	return &workflowError{status: status, code: code, msg: msg, fields: fields}
}

// reply turns a workflow error into its envelope; any other error propagates.
func reply(c *echo.Context, err error) error {
	if we, ok := errors.AsType[*workflowError](err); ok {
		if len(we.fields) > 0 {
			return httperr.WriteFields(c, we.status, we.code, we.msg, we.fields)
		}
		return httperr.Write(c, we.status, we.code, we.msg)
	}
	return err
}

func pathID(c *echo.Context) (uuid.UUID, error) {
	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return uuid.Nil, refuse(http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	return id, nil
}

func findOwned[T any](ctx context.Context, repo *orm.Repository[T], id, tenant uuid.UUID) (T, error) {
	return repo.FindOne(ctx, orm.Cond("id = $1 AND tenant_id = $2", id, tenant))
}

// toColumnMap mirrors the generic CRUD handler's JSON shape — snake_case db
// column names, not Go field names.
func toColumnMap[T any](repo *orm.Repository[T], entity T) map[string]any {
	meta := repo.Meta()
	v := reflect.ValueOf(entity)
	out := make(map[string]any, len(meta.Fields))
	for _, f := range meta.Fields {
		out[f.Column] = f.FieldValue(v).Interface()
	}
	return out
}

// requireDraftMove loads the move within the tenant (404 when absent) and
// refuses unless it is a draft.
func requireDraftMove(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) (AccountMove, error) {
	move, err := findOwned(ctx, orm.MustRepo[AccountMove](ex), id, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return AccountMove{}, refuse(http.StatusNotFound, "NOT_FOUND", "Move not found.")
		}
		return AccountMove{}, err
	}
	if move.State != "draft" {
		return AccountMove{}, refuse(http.StatusConflict, "NOT_DRAFT", "Only a draft move can be edited.")
	}
	return move, nil
}

// snapshotFromVariant resolves line.VariantID -> ProductVariant -> Product
// and copies Name/Unit/UnitPrice onto the line, returning the product id.
// Wave 1 prices from the variant base price only (variant override, else
// product price); no price lists.
func snapshotFromVariant(ctx context.Context, ex orm.Executor, tenant uuid.UUID, line *AccountMoveLine) (uuid.UUID, error) {
	variant, err := findOwned(ctx, orm.MustRepo[warehouse.ProductVariant](ex), line.VariantID, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, fmt.Errorf("variant_id must reference an existing product variant")
		}
		return uuid.Nil, err
	}
	product, err := findOwned(ctx, orm.MustRepo[warehouse.Product](ex), variant.ProductID, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, fmt.Errorf("the variant's product no longer exists")
		}
		return uuid.Nil, err
	}
	if variant.Name != "" {
		line.Name = variant.Name
	} else {
		line.Name = product.Name
	}
	if line.UomID, line.Unit, err = resolveLineUnit(ctx, ex, tenant, line.UomID, product.UomID); err != nil {
		return uuid.Nil, err
	}
	if variant.UnitPrice != nil {
		line.UnitPrice = *variant.UnitPrice
	} else {
		line.UnitPrice = product.UnitPrice
	}
	return product.ID, nil
}

func resolveLineUnit(ctx context.Context, ex orm.Executor, tenant uuid.UUID, lineUom, productUom *uuid.UUID) (*uuid.UUID, string, error) {
	id := lineUom
	if id == nil {
		id = productUom
	}
	if id == nil {
		return nil, "", nil
	}
	uom, err := findOwned(ctx, orm.MustRepo[warehouse.ProductUoms](ex), *id, tenant)
	if errors.Is(err, pgx.ErrNoRows) {
		if lineUom != nil {
			return nil, "", fmt.Errorf("uom_id must reference an existing unit of measure")
		}
		return nil, "", nil
	}
	if err != nil {
		return nil, "", err
	}
	if uom.Symbol != "" {
		return id, uom.Symbol, nil
	}
	return id, uom.Name, nil
}

// taxRef is one tax_ids entry: an id, or a record carrying one (ported from sale).
type taxRef uuid.UUID

func (r *taxRef) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		id, err := uuid.Parse(s)
		*r = taxRef(id)
		return err
	}
	var rec struct {
		ID uuid.UUID `json:"id"`
	}
	if err := json.Unmarshal(b, &rec); err != nil {
		return err
	}
	*r = taxRef(rec.ID)
	return nil
}

// bindLine decodes a line body into line and its optional tax_ids (nil when absent).
func bindLine(c *echo.Context, line any) (*[]taxRef, error) {
	raw, err := io.ReadAll(c.Request().Body)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, line); err != nil {
		return nil, err
	}
	var choice struct {
		TaxIDs *[]taxRef `json:"tax_ids"`
	}
	if err := json.Unmarshal(raw, &choice); err != nil {
		return nil, err
	}
	return choice.TaxIDs, nil
}

// resolveLineTaxes resolves explicit tax_ids, else the product's taxes for
// the move's type (out_* customer taxes, in_* vendor taxes). Explicit ids
// keep their order and duplicates; an unknown or foreign id is a 422, as is
// a tax whose type_tax_use does not match the move's direction.
func resolveLineTaxes(ctx context.Context, ex orm.Executor, tenant, productID uuid.UUID, moveType string, chosen *[]taxRef) ([]AccountTax, error) {
	if chosen != nil {
		ids := make([]uuid.UUID, 0, len(*chosen))
		for _, r := range *chosen {
			ids = append(ids, uuid.UUID(r))
		}
		taxes, err := ResolveTaxes(ctx, ex, tenant, ids)
		if err != nil {
			return nil, err
		}
		if len(taxes) != len(ids) {
			return nil, refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", "tax_ids must reference existing taxes")
		}
		expected, ok := expectedTaxUse(moveType)
		if !ok {
			return nil, fmt.Errorf("accounting: unknown move type %q", moveType)
		}
		for _, tax := range taxes {
			if !taxUseMatches(tax, expected) {
				return nil, refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR",
					fmt.Sprintf("tax_ids must reference %q taxes for %s moves", expected, moveType))
			}
		}
		return taxes, nil
	}
	return ProductTaxes(ctx, ex, tenant, productID, moveType)
}

func linkLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID, taxes []AccountTax) error {
	repo := orm.MustRepo[AccountMoveLineTax](ex)
	for _, t := range taxes {
		if _, err := repo.Create(ctx, AccountMoveLineTax{MoveLineID: lineID, TaxID: t.ID, TenantID: tenant}); err != nil {
			return fmt.Errorf("accounting: link line tax: %w", err)
		}
	}
	return nil
}

func linkedTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID) ([]AccountTax, error) {
	links, err := orm.MustRepo[AccountMoveLineTax](ex).FindAll(ctx,
		orm.Cond("move_line_id = $1 AND tenant_id = $2", lineID, tenant))
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, len(links))
	for i, link := range links {
		ids[i] = link.TaxID
	}
	return ResolveTaxes(ctx, ex, tenant, ids)
}

func softDeleteLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID) error {
	_, err := ex.Exec(ctx, `UPDATE account_move_line_tax SET deleted_at = now()
		WHERE move_line_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, lineID, tenant)
	return err
}

// recomputeTotals rolls every live line of the move into its amount_*
// columns; amount_residual is the total minus what is already paid.
func recomputeTotals(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error {
	move, err := findOwned(ctx, orm.MustRepo[AccountMove](ex), moveID, tenant)
	if err != nil {
		return err
	}
	lines, err := orm.MustRepo[AccountMoveLine](ex).FindAll(ctx,
		orm.Cond("move_id = $1 AND tenant_id = $2", moveID, tenant))
	if err != nil {
		return err
	}
	var untaxed, total float64
	for _, l := range lines {
		untaxed += l.Subtotal
		total += l.Total
	}
	paid := 0.0
	if move.AmountPaid != nil {
		paid = *move.AmountPaid
	}
	tax := total - untaxed
	residual := total - paid
	move.AmountUntaxed = &untaxed
	move.AmountTax = &tax
	move.AmountTotal = &total
	move.AmountResidual = &residual
	_, err = orm.MustRepo[AccountMove](ex).Update(ctx, move, moveID)
	return err
}

// recomputeLineAndMove re-derives one line's Subtotal/Total from its current
// tax links, then rolls the parent move up.
func (h *Handler) recomputeLineAndMove(ctx context.Context, ex orm.Executor, tenant uuid.UUID, lineID uuid.UUID, identity auth.Identity) error {
	line, err := findOwned(ctx, orm.MustRepo[AccountMoveLine](ex), lineID, tenant)
	if err != nil {
		return err
	}
	taxes, err := linkedTaxes(ctx, ex, tenant, lineID)
	if err != nil {
		return err
	}
	included, err := h.taxIncluded(ctx, identity)
	if err != nil {
		return err
	}
	line.Subtotal, line.Total = ComputeLineTotal(line.Quantity*line.UnitPrice, taxes, included)
	if _, err := orm.MustRepo[AccountMoveLine](ex).Update(ctx, line, lineID); err != nil {
		return err
	}
	return recomputeTotals(ctx, ex, tenant, line.MoveID)
}

// CreateMoveLine handles POST /api/v1/account_move_line.
func (h *Handler) CreateMoveLine(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	var body AccountMoveLine
	chosen, err := bindLine(c, &body)
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	body.TenantID = identity.TenantID

	var created AccountMoveLine
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		move, err := requireDraftMove(ctx, tx, identity.TenantID, body.MoveID)
		if err != nil {
			return err
		}
		productID, err := snapshotFromVariant(ctx, tx, identity.TenantID, &body)
		if err != nil {
			return refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
		}
		taxes, err := resolveLineTaxes(ctx, tx, identity.TenantID, productID, move.MoveType, chosen)
		if err != nil {
			return err
		}
		included, err := h.taxIncluded(ctx, identity)
		if err != nil {
			return err
		}
		body.Subtotal, body.Total = ComputeLineTotal(body.Quantity*body.UnitPrice, taxes, included)
		body.PriceListID, body.PriceLocked = nil, nil
		created, err = orm.MustRepo[AccountMoveLine](tx).Create(ctx, body)
		if err != nil {
			return err
		}
		if err := linkLineTaxes(ctx, tx, identity.TenantID, created.ID, taxes); err != nil {
			return err
		}
		if err := recomputeTotals(ctx, tx, identity.TenantID, created.MoveID); err != nil {
			return err
		}
		return notifyLinesChanged(ctx, tx, identity.TenantID, created.MoveID)
	})
	if err != nil {
		return reply(c, err)
	}
	return c.JSON(http.StatusCreated, toColumnMap(orm.MustRepo[AccountMoveLine](h.db), created))
}

// UpdateMoveLine handles PUT /api/v1/account_move_line/:id. VariantID,
// Quantity and UomID are caller-editable; everything else is derived.
func (h *Handler) UpdateMoveLine(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	existing, err := findOwned(ctx, orm.MustRepo[AccountMoveLine](h.db), id, identity.TenantID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
		}
		return err
	}

	var body AccountMoveLine
	chosen, err := bindLine(c, &body)
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	merged := existing
	if body.VariantID != uuid.Nil {
		merged.VariantID = body.VariantID
	}
	if body.Quantity != 0 {
		merged.Quantity = body.Quantity
	}
	if body.UomID != nil {
		merged.UomID = body.UomID
	}

	var updated AccountMoveLine
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		move, err := requireDraftMove(ctx, tx, identity.TenantID, existing.MoveID)
		if err != nil {
			return err
		}
		productID, err := snapshotFromVariant(ctx, tx, identity.TenantID, &merged)
		if err != nil {
			return refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
		}
		variantChanged := merged.VariantID != existing.VariantID
		var taxes []AccountTax
		if chosen != nil {
			// Explicit tax_ids win (empty list = no taxes), like create.
			taxes, err = resolveLineTaxes(ctx, tx, identity.TenantID, productID, move.MoveType, chosen)
			if err != nil {
				return err
			}
			if err := softDeleteLineTaxes(ctx, tx, identity.TenantID, id); err != nil {
				return err
			}
			if err := linkLineTaxes(ctx, tx, identity.TenantID, id, taxes); err != nil {
				return err
			}
		} else if variantChanged {
			taxes, err = ProductTaxes(ctx, tx, identity.TenantID, productID, move.MoveType)
			if err != nil {
				return err
			}
			if err := softDeleteLineTaxes(ctx, tx, identity.TenantID, id); err != nil {
				return err
			}
			if err := linkLineTaxes(ctx, tx, identity.TenantID, id, taxes); err != nil {
				return err
			}
		} else if taxes, err = linkedTaxes(ctx, tx, identity.TenantID, id); err != nil {
			return err
		}
		included, err := h.taxIncluded(ctx, identity)
		if err != nil {
			return err
		}
		merged.Subtotal, merged.Total = ComputeLineTotal(merged.Quantity*merged.UnitPrice, taxes, included)
		updated, err = orm.MustRepo[AccountMoveLine](tx).Update(ctx, merged, id)
		if err != nil {
			return err
		}
		if err := recomputeTotals(ctx, tx, identity.TenantID, updated.MoveID); err != nil {
			return err
		}
		return notifyLinesChanged(ctx, tx, identity.TenantID, updated.MoveID)
	})
	if err != nil {
		return reply(c, err)
	}
	return c.JSON(http.StatusOK, toColumnMap(orm.MustRepo[AccountMoveLine](h.db), updated))
}

// DeleteMoveLine handles DELETE /api/v1/account_move_line/:id.
func (h *Handler) DeleteMoveLine(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	existing, err := findOwned(ctx, orm.MustRepo[AccountMoveLine](h.db), id, identity.TenantID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
		}
		return err
	}

	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		if _, err := requireDraftMove(ctx, tx, identity.TenantID, existing.MoveID); err != nil {
			return err
		}
		if _, err := orm.MustRepo[AccountMoveLine](tx).Delete(ctx, id); err != nil {
			return err
		}
		if err := softDeleteLineTaxes(ctx, tx, identity.TenantID, id); err != nil {
			return err
		}
		if err := recomputeTotals(ctx, tx, identity.TenantID, existing.MoveID); err != nil {
			return err
		}
		return notifyLinesChanged(ctx, tx, identity.TenantID, existing.MoveID)
	})
	if err != nil {
		return reply(c, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// CreateMoveLineTax handles POST /api/v1/account_move_line_tax.
func (h *Handler) CreateMoveLineTax(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	var body AccountMoveLineTax
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	body.TenantID = identity.TenantID

	var created AccountMoveLineTax
	err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		line, err := findOwned(ctx, orm.MustRepo[AccountMoveLine](tx), body.MoveLineID, identity.TenantID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return refuse(http.StatusNotFound, "NOT_FOUND", "Line not found.")
			}
			return err
		}
		move, err := requireDraftMove(ctx, tx, identity.TenantID, line.MoveID)
		if err != nil {
			return err
		}
		tax, err := findOwned(ctx, orm.MustRepo[AccountTax](tx), body.TaxID, identity.TenantID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return refuse(http.StatusNotFound, "NOT_FOUND", "Tax not found.")
			}
			return err
		}
		expected, ok := expectedTaxUse(move.MoveType)
		if !ok {
			return fmt.Errorf("accounting: unknown move type %q", move.MoveType)
		}
		if !taxUseMatches(tax, expected) {
			return refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR",
				fmt.Sprintf("tax type_tax_use %q does not match %s moves (expected %q)", tax.TypeTaxUse, move.MoveType, expected))
		}
		created, err = orm.MustRepo[AccountMoveLineTax](tx).Create(ctx, body)
		if err != nil {
			return err
		}
		if err := h.recomputeLineAndMove(ctx, tx, identity.TenantID, created.MoveLineID, identity); err != nil {
			return err
		}
		return notifyLinesChanged(ctx, tx, identity.TenantID, line.MoveID)
	})
	if err != nil {
		return reply(c, err)
	}
	return c.JSON(http.StatusCreated, toColumnMap(orm.MustRepo[AccountMoveLineTax](h.db), created))
}

// DeleteMoveLineTax handles DELETE /api/v1/account_move_line_tax/:id.
func (h *Handler) DeleteMoveLineTax(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	existing, err := findOwned(ctx, orm.MustRepo[AccountMoveLineTax](h.db), id, identity.TenantID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Tax link not found.")
		}
		return err
	}

	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		line, err := findOwned(ctx, orm.MustRepo[AccountMoveLine](tx), existing.MoveLineID, identity.TenantID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return refuse(http.StatusNotFound, "NOT_FOUND", "Line not found.")
			}
			return err
		}
		if _, err := requireDraftMove(ctx, tx, identity.TenantID, line.MoveID); err != nil {
			return err
		}
		if _, err := orm.MustRepo[AccountMoveLineTax](tx).Delete(ctx, id); err != nil {
			return err
		}
		if err := h.recomputeLineAndMove(ctx, tx, identity.TenantID, existing.MoveLineID, identity); err != nil {
			return err
		}
		return notifyLinesChanged(ctx, tx, identity.TenantID, line.MoveID)
	})
	if err != nil {
		return reply(c, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// DeleteMove handles DELETE /api/v1/account_move/:id — draft-only. The
// draft check and the soft-delete run in one transaction with the delete
// guarded by state = 'draft', so a concurrent post cannot be deleted.
func (h *Handler) DeleteMove(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		move, err := findOwned(ctx, orm.MustRepo[AccountMove](tx), id, identity.TenantID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return refuse(http.StatusNotFound, "NOT_FOUND", "Move not found.")
			}
			return err
		}
		if move.State != "draft" {
			return refuse(http.StatusConflict, "NOT_DRAFT", "Only a draft move can be deleted.")
		}
		tag, err := tx.Exec(ctx, `UPDATE account_move SET deleted_at = now(), updated_at = now()
			WHERE id = $1 AND tenant_id = $2 AND state = 'draft' AND deleted_at IS NULL`, id, identity.TenantID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return refuse(http.StatusConflict, "NOT_DRAFT", "The move changed meanwhile; reload it.")
		}
		return nil
	})
	if err != nil {
		return reply(c, err)
	}
	return c.NoContent(http.StatusNoContent)
}
