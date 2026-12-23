package crud

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"core/orm/access"
	"core/orm/internal/registry"
)

// orderClauses turns a ListFilter.Order into ORDER BY terms. Order is a
// comma-separated list of terms, each "[-]<column>" or "[-]<column>:<table>.<label>"
// — the latter sorts a many2one by its related record's label instead of its
// raw id. Every column goes through checkColumn (unknown, unpublished or gated
// → ErrUnknownColumn); a label whose table the caller can't read the way a list
// of it would allow (unregistered, excluded, row-scoped, unreadable, inactive,
// unknown or gated column, or a public read) falls back to the raw column, so
// the sort never leaks what the caller can't list. The primary key closes the
// list in the last term's direction, so pages are stable.
func (r *Repository) orderClauses(ctx context.Context, order string) ([]string, error) {
	var terms []string
	dir := "ASC"
	for _, raw := range strings.Split(order, ",") {
		term := strings.TrimSpace(raw)
		dir = "ASC"
		if strings.HasPrefix(term, "-") {
			term, dir = term[1:], "DESC"
		}
		col, label, hasLabel := strings.Cut(term, ":")
		if err := r.checkColumn(ctx, col); err != nil {
			return nil, err
		}
		expr := col
		if hasLabel {
			if sub, ok := labelSubquery(ctx, col, label); ok {
				expr = sub
			}
		}
		terms = append(terms, expr+" "+dir)
	}
	return append(terms, r.meta.PKField.Column+" "+dir), nil
}

// labelSubquery is the scalar subquery reading the label of the record col
// points at, or ok=false when the caller may not sort by it (see orderClauses).
// Identifiers come from the registry, never from the request; the tenant id is
// a parsed uuid, safe to inline.
func labelSubquery(ctx context.Context, col, ref string) (string, bool) {
	table, labelCol, ok := strings.Cut(ref, ".")
	if !ok {
		return "", false
	}
	if _, public := access.PublicScopeFromContext(ctx); public {
		return "", false
	}
	meta, ok := registry.Get(table)
	if !ok || meta.Excluded || meta.RowScope != nil || !access.CanRead(ctx, table) || (tableActive != nil && !tableActive(table)) {
		return "", false
	}
	fm, ok := meta.FieldByColumn(labelCol)
	if !ok {
		return "", false
	}
	if len(fm.Groups) > 0 {
		callerGroups, _ := access.GroupsFromContext(ctx)
		if !intersects(fm.Groups, callerGroups) {
			return "", false
		}
	}
	where := fmt.Sprintf("o.%s = %s", meta.PKField.Column, col)
	if meta.HasField(tenantColumn) {
		tid, ok := access.TenantFromContext(ctx)
		if !ok || tid == uuid.Nil {
			return "", false
		}
		where += fmt.Sprintf(" AND o.%s = '%s'", tenantColumn, tid)
	}
	return fmt.Sprintf("(SELECT o.%s FROM %s o WHERE %s)", fm.Column, meta.TableName, where), true
}
