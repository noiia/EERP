package sale

import (
	"context"
	"errors"

	"core/internal/settings"
	"core/modules/accounting"
	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
)

// Helpers for other modules (event bookings, the line pricer) that price a
// product variant without writing a document themselves. Invoices are
// accounting.CreateMove calls; this file only reads variant prices.

// ErrNoVariant: the variant (or its product) doesn't exist in the tenant.
var ErrNoVariant = errors.New("sale: no such product variant")

// VariantPrice is the price a line on variantID would carry: the variant's
// own unit price, else its product's (excl. tax, like every stored price).
func VariantPrice(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID) (float64, error) {
	_, product, variant, err := loadVariant(ctx, ex, tenant, variantID)
	if err != nil {
		return 0, err
	}
	return resolveUnitPrice(product, variant), nil
}

func loadVariant(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID) (string, warehouse.Product, warehouse.ProductVariant, error) {
	var v warehouse.ProductVariant
	var p warehouse.Product
	err := ex.QueryRow(ctx, `
		SELECT v.id, v.name, v.unit_price, p.id, p.unit_price
		FROM product_variant v JOIN product p ON p.id = v.product_id
		WHERE v.id = $1 AND v.tenant_id = $2 AND p.tenant_id = $2 AND v.deleted_at IS NULL AND p.deleted_at IS NULL`, variantID, tenant).
		Scan(&v.ID, &v.Name, &v.UnitPrice, &p.ID, &p.UnitPrice)
	if errors.Is(err, orm.ErrNotFound) {
		return "", p, v, ErrNoVariant
	}
	return v.Name, p, v, err
}

// workspaceTaxIncluded is the tenant's tax price mode with no user to resolve
// an active company from: the first company's setting stands for the workspace.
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

// WorkspaceCurrency is the tenant's first company's currency ("" if none).
func WorkspaceCurrency(ctx context.Context, ex orm.Executor, tenant uuid.UUID) (string, error) {
	var cur string
	err := ex.QueryRow(ctx, `SELECT currency FROM company WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, tenant).Scan(&cur)
	if errors.Is(err, orm.ErrNotFound) {
		return "", nil
	}
	return cur, err
}

// PriceDisplay converts a unit price (as stored: excl. tax unless the workspace
// prices tax-included) into what a customer pays per unit, tax included.
type PriceDisplay func(unit float64) float64

// VariantPricing returns variantID's own unit price and the function turning
// any unit price on it (the variant's, or an override) into a tax-included
// amount for display. Taxes fold from the product's account_product_tax
// links plus the variant's extra taxes.
func VariantPricing(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID) (float64, PriceDisplay, error) {
	_, product, variant, err := loadVariant(ctx, ex, tenant, variantID)
	if err != nil {
		return 0, nil, err
	}
	included, err := workspaceTaxIncluded(ctx, ex, tenant)
	if err != nil {
		return 0, nil, err
	}
	taxes, err := variantLineTaxes(ctx, ex, tenant, product.ID, variant.ID)
	if err != nil {
		return 0, nil, err
	}
	return resolveUnitPrice(product, variant), func(unit float64) float64 {
		_, total := accounting.ComputeLineTotal(unit, taxes, included)
		return total
	}, nil
}
