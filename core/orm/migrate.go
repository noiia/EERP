package orm

import (
	"fmt"
	"reflect"
	"time"

	"core/orm/geo"
	"core/orm/internal/registry"

	"github.com/google/uuid"
)

// MigrationField describes one column in terms needed for DDL.
// Derived from a registered struct's reflection metadata.
type MigrationField struct {
	Column   string
	SQLType  string
	Nullable bool
	IsPK     bool
	SoftDel  bool
	// Generated columns are computed by Postgres; the owning module's Migrate()
	// adds them with their expression, so the generic pass must skip them.
	Generated bool
	// Index, when true, requests a secondary index on this column.
	// IndexType is the PostgreSQL index method (btree, hash, gin, …);
	// empty means btree.
	Index     bool
	IndexType string
}

// RegisteredTableNames returns the names of all registered tables, including
// tables excluded from the HTTP surface. Used by the module loader to migrate
// schemas: exclusion only withholds a table from the API, never from migration,
// so tables like refresh_tokens and the auth tables are still created/altered.
func RegisteredTableNames() []string {
	all := registry.AllRegistered()
	names := make([]string, len(all))
	for i, m := range all {
		names[i] = m.TableName
	}
	return names
}

// ExposedTableNames returns the names of tables mounted on the generic HTTP CRUD
// surface: registered AND not excluded. Complements RegisteredTableNames (which
// also includes excluded tables) and is handy for auditing what is reachable.
func ExposedTableNames() []string {
	all := registry.All()
	names := make([]string, len(all))
	for i, m := range all {
		names[i] = m.TableName
	}
	return names
}

// ExposedRoutePrefixes returns the URL route prefix (registry.TableMeta.
// RoutePrefix — the actual `/api/v1/<prefix>` segment, normally identical to
// the table name but overridable per api.yaml) of every table on the generic
// HTTP CRUD surface. Backs internal/settings' GET /api/v1/views catalog: the
// list of "views" a role's rights table (RoleViewPermission) can point at,
// reflecting exactly what this deployment's compiled-in modules registered.
func ExposedRoutePrefixes() []string {
	all := registry.All()
	prefixes := make([]string, len(all))
	for i, m := range all {
		prefixes[i] = m.RoutePrefix
	}
	return prefixes
}

// MigrationFieldsForTable returns the column DDL descriptors for a registered
// table, derived from the struct's reflect.Type metadata.
// Returns false when the table has not been registered yet.
func MigrationFieldsForTable(tableName string) ([]MigrationField, bool) {
	meta, ok := registry.Get(tableName)
	if !ok {
		return nil, false
	}

	// Schema-registered and extension columns may have no Go type (or a
	// non-pointer one) yet be declared nullable: honor the API field's flag too.
	declaredNullable := make(map[string]bool, len(meta.Fields))
	for _, f := range meta.Fields {
		declaredNullable[f.Column] = f.Nullable
	}
	fields := make([]MigrationField, len(meta.StructMeta.Fields))
	for i, f := range meta.StructMeta.Fields {
		fields[i] = MigrationField{
			Column:    f.Column,
			SQLType:   reflectTypeToSQL(f.Type),
			Nullable:  (f.Type != nil && f.Type.Kind() == reflect.Pointer) || declaredNullable[f.Column],
			IsPK:      f.IsPK,
			SoftDel:   f.SoftDel,
			Generated: f.Generated,
			Index:     f.Index,
			IndexType: f.IndexType,
		}
	}
	return fields, true
}

// reflectTypeToSQL maps a Go reflect.Type to its PostgreSQL column type.
func reflectTypeToSQL(t reflect.Type) string {
	if t == nil {
		return "TEXT"
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t {
	case reflect.TypeFor[uuid.UUID]():
		return "UUID"
	case reflect.TypeFor[time.Time]():
		return "TIMESTAMPTZ"
	case reflect.TypeFor[geo.Point]():
		return fmt.Sprintf("geography(Point,%d)", geo.SRID)
	case reflect.TypeFor[geo.Shape]():
		return fmt.Sprintf("geography(Geometry,%d)", geo.SRID)
	}
	if t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.Uint8 {
		return "BYTEA" // raw bytes (a compiled .wasm), not a JSON array
	}
	switch t.Kind() {
	case reflect.String:
		return "TEXT"
	case reflect.Bool:
		return "BOOLEAN"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32:
		return "INTEGER"
	case reflect.Int64:
		return "BIGINT"
	case reflect.Float32:
		return "REAL"
	case reflect.Float64:
		return "DOUBLE PRECISION"
	case reflect.Slice, reflect.Map:
		// A slice/map field (e.g. []map[string]any line items) has no scalar SQL
		// type — store it as JSONB. The generic CRUD layer never materializes a
		// typed Go value for these columns (it reads/writes map[string]any end
		// to end via pgx's own jsonb<->any codec — see orm/internal/crud), so no
		// further plumbing is needed beyond this DDL mapping.
		return "JSONB"
	default:
		return "TEXT"
	}
}
