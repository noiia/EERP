package sale

import (
	"context"
	"fmt"

	"core/orm"
)

// migrateProductTaxRates turns the products' former single tax_rate into
// product_tax links — to a percentage tax of that rate, created ("VAT n%")
// when the tenant has none — then zeroes the old column, so it runs once per
// product and a tax the user later removes never comes back. Set-based and
// idempotent; a database created after the column left the model has none,
// and nothing to convert.
//
// Guarded by the existence of both legacy tables: a database that booted
// sale before accounting already converted its rates, and on an
// accounting-first database the legacy tables are dropped with the
// migration, so any residual unconverted product.tax_rate values are
// dropped with them.
func migrateProductTaxRates(ctx context.Context, db *orm.DB) error {
	for _, table := range []string{"sale_tax", "product_tax"} {
		ok, err := saleTableExists(ctx, db, table)
		if err != nil {
			return fmt.Errorf("sale: look for %s: %w", table, err)
		}
		if !ok {
			return nil
		}
	}
	var legacy bool
	if err := db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = 'product' AND column_name = 'tax_rate')`).Scan(&legacy); err != nil {
		return fmt.Errorf("sale: look for product.tax_rate: %w", err)
	}
	if !legacy {
		return nil
	}
	return orm.Transact(ctx, db, func(tx *orm.Tx) error {
		for _, stmt := range []string{
			`INSERT INTO sale_tax (tenant_id, name, kind, rate, amount)
			 SELECT DISTINCT p.tenant_id, 'VAT ' || trim(trailing '.' from trim(trailing '0' from to_char(p.tax_rate * 100, 'FM990.999'))) || '%',
					 'percentage', p.tax_rate, 0
			   FROM product p
			  WHERE p.tax_rate > 0 AND p.deleted_at IS NULL
			    AND NOT EXISTS (SELECT 1 FROM sale_tax t WHERE t.tenant_id = p.tenant_id AND t.kind = 'percentage'
						      AND t.rate = p.tax_rate AND t.deleted_at IS NULL)`,
			`INSERT INTO product_tax (tenant_id, product_id, sale_tax_id)
			 SELECT p.tenant_id, p.id,
					 (SELECT t.id FROM sale_tax t WHERE t.tenant_id = p.tenant_id AND t.kind = 'percentage'
					   AND t.rate = p.tax_rate AND t.deleted_at IS NULL ORDER BY t.created_at, t.id LIMIT 1)
			   FROM product p
			  WHERE p.tax_rate > 0 AND p.deleted_at IS NULL
			    AND NOT EXISTS (SELECT 1 FROM product_tax pt WHERE pt.product_id = p.id AND pt.deleted_at IS NULL)`,
			`UPDATE product SET tax_rate = 0 WHERE tax_rate <> 0`,
		} {
			if _, err := tx.Exec(ctx, stmt); err != nil {
				return fmt.Errorf("sale: migrate product tax rates: %w", err)
			}
		}
		return nil
	})
}
