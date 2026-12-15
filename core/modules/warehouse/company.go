package warehouse

import (
	"context"

	"core/internal/auth"
	"core/orm"
)

// ActiveCompanySQL yields the caller's active company id: the user's pick,
// else the tenant's default company. Binds $1 = user, $2 = tenant.
const ActiveCompanySQL = `COALESCE((SELECT u.active_company_id FROM users u WHERE u.id = $1), (SELECT c.id FROM company c WHERE c.tenant_id = $2 AND c.is_default AND c.deleted_at IS NULL))`

// companyScope builds a row scope binding the caller's user ($1) and tenant
// ($2). No identity (a public website read) is unrestricted.
func companyScope(sql string) orm.RowScopeFunc {
	return func(ctx context.Context) (orm.Condition, bool, error) {
		id, ok := auth.IdentityFromContext(ctx)
		if !ok {
			return orm.Condition{}, false, nil
		}
		return orm.Cond(sql, id.UserID, id.TenantID), true, nil
	}
}

// ProductScope shows a product with no company link to everyone, else only to
// the linked companies.
var ProductScope = companyScope(`(NOT EXISTS (SELECT 1 FROM product_company pc WHERE pc.product_id = product.id AND pc.deleted_at IS NULL) OR EXISTS (SELECT 1 FROM product_company pc WHERE pc.product_id = product.id AND pc.deleted_at IS NULL AND pc.company_id = ` + ActiveCompanySQL + `))`)
