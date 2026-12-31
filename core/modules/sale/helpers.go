package sale

import (
	"context"
	"errors"
	"fmt"
	"reflect"

	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Shared helpers for the quote handlers (quote_handler.go, workflow.go,
// reprice.go). Invoice lines live on account_move now; sale keeps only
// quotes.

// findOwned reads one row by id within the caller's tenant. Every lookup in
// quote_handler.go and workflow.go goes through it (and every FindAll
// carries a tenant_id condition): the typed repositories don't scope by
// tenant the way the generic CRUD layer does, so an id alone — from the
// path or a request body — would reach, and for the writes modify, another
// workspace's row. A row of another tenant reads as not found
// (pgx.ErrNoRows, like a missing one).
func findOwned[T any](ctx context.Context, repo *orm.Repository[T], id, tenant uuid.UUID) (T, error) {
	return repo.FindOne(ctx, orm.Cond("id = $1 AND tenant_id = $2", id, tenant))
}

// toColumnMap mirrors the generic CRUD handler's JSON shape — snake_case db
// column names, not Go field names — using the same public metadata the
// query builders already reflect over (Repository.Meta()).
func toColumnMap[T any](repo *orm.Repository[T], entity T) map[string]any {
	meta := repo.Meta()
	v := reflect.ValueOf(entity)
	out := make(map[string]any, len(meta.Fields))
	for _, f := range meta.Fields {
		out[f.Column] = f.FieldValue(v).Interface()
	}
	return out
}

// resolveLineUnit picks a line's unit of measure — the one it names, else its
// product's — and the label the line items table and the PDF print for it
// (the symbol, else the name). A unit the line names must exist (a client
// error otherwise); a product's unit that no longer does is just dropped, so
// a deleted unit never blocks selling the product.
func resolveLineUnit(
	ctx context.Context,
	uoms *orm.Repository[warehouse.ProductUoms],
	tenant uuid.UUID,
	lineUom, productUom *uuid.UUID,
) (*uuid.UUID, string, error) {
	id := lineUom
	if id == nil {
		id = productUom
	}
	if id == nil {
		return nil, "", nil
	}
	uom, err := findOwned(ctx, uoms, *id, tenant)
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

// resolveUnitPrice is pulled out as a pure function (no DB, no HTTP) so the
// override precedence is testable on its own. The variant's own UnitPrice,
// when set, wins over the product's.
func resolveUnitPrice(product warehouse.Product, variant warehouse.ProductVariant) float64 {
	if variant.UnitPrice != nil {
		return *variant.UnitPrice
	}
	return product.UnitPrice
}
