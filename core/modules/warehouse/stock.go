package warehouse

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"slices"
	"time"

	"core/internal/auth"
	"core/internal/httperr"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// nilVariantSQL is the variant part of the unique live quant/cost keys (no
// variant = the zero uuid); an ON CONFLICT must name exactly this expression.
const nilVariantSQL = `COALESCE(variant_id, '00000000-0000-0000-0000-000000000000')`

// ErrNotPlanned: only a planned move is validated or cancelled (HTTP 409 NOT_PLANNED).
var ErrNotPlanned = errors.New("warehouse: move is not planned")

// ErrInvalidMove: the stored move breaks its type's location rules (HTTP 422).
var ErrInvalidMove = errors.New("warehouse: invalid stored move")

// ErrCrossCompany: a restocking between two companies' locations, the
// destination not shared with the source's owner (HTTP 422).
var ErrCrossCompany = errors.New("warehouse: restocking between companies that don't share the destination")

// QuantKey names one quant: a product (variant) at a location.
type QuantKey struct {
	LocationID uuid.UUID  `json:"location_id"`
	ProductID  uuid.UUID  `json:"product_id"`
	VariantID  *uuid.UUID `json:"variant_id"`
}

// ValidateResult lists the quants the move left negative, each once.
type ValidateResult struct {
	Negative []QuantKey
}

// stockKey is a comparable quant (owner = location) or cost (owner = company)
// key; variant uuid.Nil = none, as in the unique indexes.
type stockKey struct{ owner, product, variant uuid.UUID }

func (k stockKey) compare(o stockKey) int {
	if c := bytes.Compare(k.owner[:], o.owner[:]); c != 0 {
		return c
	}
	if c := bytes.Compare(k.product[:], o.product[:]); c != 0 {
		return c
	}
	return bytes.Compare(k.variant[:], o.variant[:])
}

func (k stockKey) variantPtr() *uuid.UUID {
	if k.variant == uuid.Nil {
		return nil
	}
	v := k.variant
	return &v
}

// sortedKeys returns the set's keys in (owner, product, variant) order: every
// transaction locks rows in this order, so two validations never deadlock.
func sortedKeys[V any](m map[stockKey]V) []stockKey {
	keys := make([]stockKey, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, stockKey.compare)
	return keys
}

// lockMove locks the move row — the first statement of validate and cancel,
// so concurrent calls on one move serialise and the later sees it not planned.
func lockMove(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID) (typ string, src, dst *uuid.UUID, err error) {
	var status string
	err = tx.QueryRow(ctx, `SELECT move_type, status, source_location_id, destination_location_id FROM stock_move
		WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL FOR UPDATE`, moveID, tenant).Scan(&typ, &status, &src, &dst)
	if err != nil {
		return "", nil, nil, fmt.Errorf("warehouse: lock move %s: %w", moveID, err)
	}
	if status != MovePlanned {
		return "", nil, nil, ErrNotPlanned
	}
	return typ, src, dst, nil
}

type moveLine struct {
	id, product, variant uuid.UUID
	done                 float64
	unitCost             *float64
	typ                  string
}

func loadLines(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID) ([]moveLine, error) {
	rows, err := tx.Query(ctx, `SELECT l.id, l.product_id, l.variant_id, COALESCE(l.done_qty, l.asked_qty), l.unit_cost, COALESCE(p.type, '`+ProductStocked+`')
		FROM stock_move_line l LEFT JOIN product p ON p.id = l.product_id
		WHERE l.move_id = $1 AND l.tenant_id = $2 AND l.deleted_at IS NULL ORDER BY l.created_at, l.id`, moveID, tenant)
	if err != nil {
		return nil, fmt.Errorf("warehouse: move lines: %w", err)
	}
	defer rows.Close()
	var out []moveLine
	for rows.Next() {
		var l moveLine
		var variant *uuid.UUID
		if err := rows.Scan(&l.id, &l.product, &variant, &l.done, &l.unitCost, &l.typ); err != nil {
			return nil, fmt.Errorf("warehouse: scan move line: %w", err)
		}
		if variant != nil {
			l.variant = *variant
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("warehouse: move lines: %w", err)
	}
	return out, nil
}

// ownerOf is the company owning a location for cost purposes: its own, else
// (a market) the tenant's default company. Binds $1 = location, $2 = tenant.
func ownerOf(ctx context.Context, tx *orm.Tx, tenant, loc uuid.UUID) (uuid.UUID, error) {
	var c *uuid.UUID
	err := tx.QueryRow(ctx, `SELECT COALESCE(l.company_id, `+defaultCompanySQL+`) FROM stock_location l WHERE l.id = $1 AND l.tenant_id = $2`,
		loc, tenant).Scan(&c)
	if err != nil {
		return uuid.Nil, fmt.Errorf("warehouse: location %s owner: %w", loc, err)
	}
	if c == nil {
		return uuid.Nil, fmt.Errorf("warehouse: location %s has no owner company", loc)
	}
	return *c, nil
}

// restockAllowed: the destination has the source's owner, or is shared with
// it (owner = the location's company, else the tenant's default company).
// Unknown locations are refused.
func restockAllowed(ctx context.Context, ex orm.Executor, tenant, src, dst uuid.UUID) (bool, error) {
	const owner = `COALESCE(%s.company_id, ` + defaultCompanySQL + `)`
	var ok bool
	err := ex.QueryRow(ctx, fmt.Sprintf(`SELECT `+owner+` = `+owner+` OR EXISTS (SELECT 1 FROM stock_location_company x
		WHERE x.location_id = d.id AND x.deleted_at IS NULL AND x.company_id = `+owner+`)
		FROM stock_location s, stock_location d WHERE s.id = $1 AND d.id = $3 AND s.tenant_id = $2 AND d.tenant_id = $2`, "d", "s", "s"),
		src, tenant, dst).Scan(&ok)
	if errors.Is(err, orm.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("warehouse: restocking owners: %w", err)
	}
	return ok, nil
}

// ownedBySQL matches quant q of key ($3 product, $4 variant) at a location
// owned by company $1 in tenant $2.
const ownedBySQL = `q.tenant_id = $2 AND q.deleted_at IS NULL AND q.product_id = $3
	AND COALESCE(q.variant_id, '00000000-0000-0000-0000-000000000000') = $4
	AND q.location_id IN (SELECT l.id FROM stock_location l WHERE l.tenant_id = $2 AND COALESCE(l.company_id, ` + defaultCompanySQL + `) = $1)`

// ValidateMove applies a planned move to stock in tx: quantities on the
// quants, the weighted average cost on a reception, every touched key
// revalued at its owner's cost. Only path that writes stock_quant/stock_cost.
func ValidateMove(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID, at time.Time) (ValidateResult, error) {
	res := ValidateResult{Negative: []QuantKey{}}
	typ, src, dst, err := lockMove(ctx, tx, tenant, moveID)
	if err != nil {
		return res, err
	}
	// Never trust stored data: a raw write or another module may skip the guard.
	if errs := CheckMove(StockMove{MoveType: typ, SourceLocationID: src, DestinationLocationID: dst}, func(uuid.UUID) bool { return true }); len(errs) > 0 {
		return res, fmt.Errorf("%w: %v", ErrInvalidMove, errs)
	}
	if typ == MoveRestocking {
		ok, err := restockAllowed(ctx, tx, tenant, *src, *dst)
		if err != nil {
			return res, err
		}
		if !ok {
			return res, ErrCrossCompany
		}
	}
	lines, err := loadLines(ctx, tx, tenant, moveID)
	if err != nil {
		return res, err
	}
	owners := map[uuid.UUID]uuid.UUID{}
	for _, loc := range []*uuid.UUID{src, dst} {
		if loc != nil {
			if owners[*loc], err = ownerOf(ctx, tx, tenant, *loc); err != nil {
				return res, err
			}
		}
	}
	quantIDs, costs, costIDs := map[stockKey]uuid.UUID{}, map[stockKey]float64{}, map[stockKey]uuid.UUID{}
	var stocked []moveLine
	var stamped []uuid.UUID
	for _, l := range lines {
		if l.typ == ProductService {
			continue
		}
		if l.done < 0 { // never trust stored data: the guard refuses it, a raw write might not
			return res, fmt.Errorf("warehouse: line %s has a negative done quantity", l.id)
		}
		stamped = append(stamped, l.id)
		if l.typ != ProductStocked {
			continue // consumable: stamped, never quantified
		}
		stocked = append(stocked, l)
		for _, loc := range []*uuid.UUID{src, dst} {
			if loc != nil {
				quantIDs[stockKey{*loc, l.product, l.variant}] = uuid.Nil
				costs[stockKey{owners[*loc], l.product, l.variant}] = 0
			}
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE stock_move_line SET done_qty = COALESCE(done_qty, asked_qty), updated_at = now() WHERE id = ANY($1)`, stamped); err != nil {
		return res, fmt.Errorf("warehouse: stamp done_qty: %w", err)
	}
	// Costs are locked before quants: a cost row guards every quant of its
	// company and key, including the other locations the revaluation updates.
	for _, k := range sortedKeys(costs) {
		if _, err := tx.Exec(ctx, `INSERT INTO stock_cost (tenant_id, company_id, product_id, variant_id, average_cost) VALUES ($1,$2,$3,$4,0)
			ON CONFLICT (tenant_id, company_id, product_id, `+nilVariantSQL+`) WHERE deleted_at IS NULL DO NOTHING`,
			tenant, k.owner, k.product, k.variantPtr()); err != nil {
			return res, fmt.Errorf("warehouse: ensure cost: %w", err)
		}
		var id uuid.UUID
		var c float64
		if err := tx.QueryRow(ctx, `SELECT id, average_cost FROM stock_cost WHERE tenant_id = $1 AND company_id = $2 AND product_id = $3
			AND `+nilVariantSQL+` = $4 AND deleted_at IS NULL FOR UPDATE`, tenant, k.owner, k.product, k.variant).Scan(&id, &c); err != nil {
			return res, fmt.Errorf("warehouse: lock cost: %w", err)
		}
		costIDs[k], costs[k] = id, c
	}
	for _, k := range sortedKeys(quantIDs) {
		if _, err := tx.Exec(ctx, `INSERT INTO stock_quant (tenant_id, location_id, product_id, variant_id, quantity, value, negative) VALUES ($1,$2,$3,$4,0,0,false)
			ON CONFLICT (tenant_id, location_id, product_id, `+nilVariantSQL+`) WHERE deleted_at IS NULL DO NOTHING`,
			tenant, k.owner, k.product, k.variantPtr()); err != nil {
			return res, fmt.Errorf("warehouse: ensure quant: %w", err)
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM stock_quant WHERE tenant_id = $1 AND location_id = $2 AND product_id = $3
			AND `+nilVariantSQL+` = $4 AND deleted_at IS NULL FOR UPDATE`, tenant, k.owner, k.product, k.variant).Scan(&id); err != nil {
			return res, fmt.Errorf("warehouse: lock quant: %w", err)
		}
		quantIDs[k] = id
	}
	addQuant := func(loc uuid.UUID, l moveLine, qty float64) error {
		_, err := tx.Exec(ctx, `UPDATE stock_quant SET quantity = quantity + $1, updated_at = now() WHERE id = $2`,
			qty, quantIDs[stockKey{loc, l.product, l.variant}])
		return err
	}
	// blend folds qty at unit into the destination owner's weighted average,
	// before the quantity lands. On-hand is clamped at 0: a negative stock must
	// not skew the average.
	blend := func(l moveLine, unit float64) error {
		ck := stockKey{owners[*dst], l.product, l.variant}
		var onhand float64
		if err := tx.QueryRow(ctx, `SELECT GREATEST(0, COALESCE(SUM(q.quantity), 0)) FROM stock_quant q WHERE `+ownedBySQL,
			ck.owner, tenant, l.product, l.variant).Scan(&onhand); err != nil {
			return fmt.Errorf("warehouse: on-hand: %w", err)
		}
		next := unit
		if onhand+l.done != 0 {
			next = (onhand*costs[ck] + l.done*unit) / (onhand + l.done)
		}
		costs[ck] = math.Round(next*1e4) / 1e4 // numeric(14,4), so later lines use the stored value
		if _, err := tx.Exec(ctx, `UPDATE stock_cost SET average_cost = $1, updated_at = now() WHERE id = $2`, costs[ck], costIDs[ck]); err != nil {
			return fmt.Errorf("warehouse: update cost: %w", err)
		}
		return nil
	}
	for _, l := range stocked {
		var unit float64
		if typ == MoveReception {
			unit = costs[stockKey{owners[*dst], l.product, l.variant}]
			if l.unitCost != nil {
				unit = *l.unitCost
			}
			if err := blend(l, unit); err != nil {
				return res, err
			}
			if err := addQuant(*dst, l, l.done); err != nil {
				return res, fmt.Errorf("warehouse: update quant: %w", err)
			}
		} else {
			unit = costs[stockKey{owners[*src], l.product, l.variant}]
			if err := addQuant(*src, l, -l.done); err != nil {
				return res, fmt.Errorf("warehouse: update quant: %w", err)
			}
			if typ == MoveRestocking {
				// Into another owner's (shared) location: the goods arrive at the source owner's cost.
				if owners[*src] != owners[*dst] {
					if err := blend(l, unit); err != nil {
						return res, err
					}
				}
				if err := addQuant(*dst, l, l.done); err != nil {
					return res, fmt.Errorf("warehouse: update quant: %w", err)
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE stock_move_line SET unit_cost = $1, updated_at = now() WHERE id = $2`, unit, l.id); err != nil {
			return res, fmt.Errorf("warehouse: stamp unit_cost: %w", err)
		}
	}
	// Revalue every quant of each touched (company, key) at the company's cost.
	for _, k := range sortedKeys(costs) {
		if _, err := tx.Exec(ctx, `UPDATE stock_quant q SET value = q.quantity * $5, negative = q.quantity < 0, updated_at = now() WHERE `+ownedBySQL,
			k.owner, tenant, k.product, k.variant, costs[k]); err != nil {
			return res, fmt.Errorf("warehouse: revalue: %w", err)
		}
	}
	negative, err := negativeQuants(ctx, tx, slices.Collect(maps.Values(quantIDs)))
	if err != nil {
		return res, err
	}
	for _, k := range sortedKeys(quantIDs) {
		if negative[quantIDs[k]] {
			res.Negative = append(res.Negative, QuantKey{LocationID: k.owner, ProductID: k.product, VariantID: k.variantPtr()})
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE stock_move SET status = $1, effective_date = COALESCE(effective_date, $2), updated_at = now() WHERE id = $3`,
		MoveDone, at, moveID); err != nil {
		return res, fmt.Errorf("warehouse: close move: %w", err)
	}
	return res, nil
}

// negativeQuants is the ids whose quant is negative.
func negativeQuants(ctx context.Context, tx *orm.Tx, ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM stock_quant WHERE id = ANY($1) AND negative`, ids)
	if err != nil {
		return nil, fmt.Errorf("warehouse: read quants: %w", err)
	}
	defer rows.Close()
	out := map[uuid.UUID]bool{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("warehouse: read quants: %w", err)
		}
		out[id] = true
	}
	return out, rows.Err()
}

// CancelMove cancels a planned move; stock is untouched.
func CancelMove(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID) error {
	if _, _, _, err := lockMove(ctx, tx, tenant, moveID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE stock_move SET status = $1, updated_at = now() WHERE id = $2`, MoveCancelled, moveID); err != nil {
		return fmt.Errorf("warehouse: cancel move: %w", err)
	}
	return nil
}

// MoveHandler serves POST /api/v1/stock_move/:id/validate|cancel.
type MoveHandler struct{ db *orm.DB }

func NewMoveHandler(db *orm.DB) *MoveHandler { return &MoveHandler{db: db} }

// Validate answers {record, negative}: the done move and the quants it left negative.
func (h *MoveHandler) Validate(c *echo.Context) error {
	var res ValidateResult
	return h.run(c, func(ctx context.Context, tx *orm.Tx, tenant, id uuid.UUID) error {
		var err error
		res, err = ValidateMove(ctx, tx, tenant, id, time.Now())
		return err
	}, func(out map[string]any) { out["negative"] = res.Negative })
}

// Cancel answers {record}: the cancelled move.
func (h *MoveHandler) Cancel(c *echo.Context) error {
	return h.run(c, CancelMove, nil)
}

func (h *MoveHandler) run(c *echo.Context, fn func(context.Context, *orm.Tx, uuid.UUID, uuid.UUID) error, extra func(map[string]any)) error {
	ctx := c.Request().Context()
	tenant := auth.MustIdentity(ctx).TenantID
	notFound := func() error { return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Movement not found.") }
	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return notFound()
	}
	visible, err := orm.CanSeeRecord(ctx, h.db, "stock_move", id)
	if err != nil {
		return err
	}
	if !visible {
		return notFound()
	}
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error { return fn(ctx, tx, tenant, id) })
	switch {
	case errors.Is(err, ErrNotPlanned):
		return httperr.Write(c, http.StatusConflict, "NOT_PLANNED", "Only a planned movement can be validated or cancelled.")
	case errors.Is(err, ErrInvalidMove):
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid movement: check its type and locations.", []string{"move_type"})
	case errors.Is(err, ErrCrossCompany):
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "The destination is neither owned by nor shared with the source's company.", []string{"destination_location_id"})
	case errors.Is(err, orm.ErrNotFound):
		return notFound()
	case err != nil:
		return err
	}
	m, err := orm.MustRepo[StockMove](h.db).FindOne(ctx, orm.Cond("id = $1 AND tenant_id = $2", id, tenant))
	if err != nil {
		return err
	}
	out := map[string]any{"record": m}
	if extra != nil {
		extra(out)
	}
	return c.JSON(http.StatusOK, out)
}
