package postgres

import (
	"context"
	"fmt"

	"core/tools/eerp-upgrade/internal/domain"

	"github.com/jackc/pgx/v5"
)

// Tables and functions owned by an extension (PostGIS' spatial_ref_sys, st_*) are
// skipped, along with everything hanging off such tables.
const schemaSQL = `
WITH t AS (
  SELECT c.oid, c.relname FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                    AND d.objid = c.oid AND d.deptype = 'e')
)
SELECT 'column:' || t.relname || '.' || a.attname,
       format_type(a.atttypid, a.atttypmod) || '|' || CASE WHEN a.attnotnull THEN 'not null' ELSE 'null' END
       || '|' || COALESCE(CASE WHEN a.attgenerated = '' THEN pg_get_expr(ad.adbin, ad.adrelid) END, '')
       || '|' || COALESCE(CASE WHEN a.attgenerated <> '' THEN pg_get_expr(ad.adbin, ad.adrelid) END, '')
FROM t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
UNION ALL
SELECT 'index:' || i.indexname, i.indexdef FROM pg_indexes i JOIN t ON t.relname = i.tablename
WHERE i.schemaname = 'public'
UNION ALL
SELECT 'constraint:' || t.relname || '.' || co.conname, regexp_replace(pg_get_constraintdef(co.oid), ' NOT VALID$', '')
FROM t JOIN pg_constraint co ON co.conrelid = t.oid
UNION ALL
SELECT 'notvalid:' || t.relname || '.' || co.conname, ''
FROM t JOIN pg_constraint co ON co.conrelid = t.oid WHERE NOT co.convalidated
UNION ALL
SELECT 'trigger:' || t.relname || '.' || tg.tgname, pg_get_triggerdef(tg.oid)
FROM t JOIN pg_trigger tg ON tg.tgrelid = t.oid AND NOT tg.tgisinternal
UNION ALL
SELECT 'function:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f','p')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                  AND d.objid = p.oid AND d.deptype = 'e')`

// LoadSchema snapshots the public schema conn is connected to (see domain.Schema).
func LoadSchema(ctx context.Context, conn *pgx.Conn) (domain.Schema, error) {
	rows, err := conn.Query(ctx, schemaSQL)
	if err != nil {
		return nil, fmt.Errorf("load schema: %w", err)
	}
	defer rows.Close()
	s := domain.Schema{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		s[k] = v
	}
	return s, rows.Err()
}
