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

const defaultCompanySQL = `(SELECT c.id FROM company c WHERE c.tenant_id = $2 AND c.is_default AND c.deleted_at IS NULL)`

// visibleLocationsSQL selects the locations the active company owns or is
// shared with. Binds $1 = user, $2 = tenant.
const visibleLocationsSQL = `SELECT l.id FROM stock_location l WHERE l.tenant_id = $2 AND l.deleted_at IS NULL AND (COALESCE(l.company_id, ` + defaultCompanySQL + `) = ` + ActiveCompanySQL + ` OR EXISTS (SELECT 1 FROM stock_location_company s WHERE s.location_id = l.id AND s.deleted_at IS NULL AND s.company_id = ` + ActiveCompanySQL + `))`

// LocationScope shows the active company's own and shared locations.
var LocationScope = companyScope("stock_location.id IN (" + visibleLocationsSQL + ")")

// locationShareScope shows a share row only for a visible location.
var locationShareScope = companyScope("stock_location_company.location_id IN (" + visibleLocationsSQL + ")")

// quantScope shows the quants of the visible locations.
var quantScope = companyScope("stock_quant.location_id IN (" + visibleLocationsSQL + ")")

// costScope shows the active company's costs and those of the companies owning a visible location.
var costScope = companyScope("(stock_cost.company_id = " + ActiveCompanySQL + " OR stock_cost.company_id IN (SELECT COALESCE(l.company_id, " + defaultCompanySQL + ") FROM stock_location l WHERE l.id IN (" + visibleLocationsSQL + ")))")

// moveVisibleSQL: the active company's moves and those touching a visible
// location. Binds $1 = user, $2 = tenant; alias is the stock_move row.
func moveVisibleSQL(alias string) string {
	return "(" + alias + ".company_id = " + ActiveCompanySQL + " OR " + alias + ".source_location_id IN (" + visibleLocationsSQL + ") OR " + alias + ".destination_location_id IN (" + visibleLocationsSQL + "))"
}

// moveScope shows the visible moves; lineScope the lines of those moves.
var (
	moveScope = companyScope(moveVisibleSQL("stock_move"))
	lineScope = companyScope("stock_move_line.move_id IN (SELECT m.id FROM stock_move m WHERE " + moveVisibleSQL("m") + ")")
)
