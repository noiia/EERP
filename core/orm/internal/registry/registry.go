// Package registry maps registered Go structs to TableMeta descriptors used by
// the generic CRUD and handler layers. It reads metadata from the cache — it
// never calls reflect.VisibleFields or any other reflection itself.
package registry

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"strings"
	"sync"

	"core/orm/internal/cache"
	"core/orm/query"

	"go.yaml.in/yaml/v3"
)

// FieldMeta describes one API-visible column.
type FieldMeta struct {
	Name      string // JSON key (defaults to Column; overridable via api.yaml)
	Column    string // DB column name from db tag
	GoType    string // human-readable Go type, e.g. "string", "uuid.UUID", "*time.Time"
	Nullable  bool   // true when the field is a pointer type
	// Defaulted marks a non-nullable field whose column carries a DB
	// DEFAULT (the boot migration adds one to every value-type column):
	// the client may omit it on create and the DB fills the zero value.
	// Set via WithDefaultedFields.
	Defaulted bool
	ReadOnly  bool   // true when marked read-only via Option or api.yaml
	IndexPath []int  // FieldByIndex path, from cache.FieldMeta
	// Groups gates this field to callers whose resolved group set (core/orm/
	// access.GroupsFromContext — a role's own technical_name plus every role
	// it transitively belongs to) intersects these strings. Empty (the
	// default) means ungated, visible to everyone. Set via WithFieldGroups.
	Groups []string
}

// TableMeta is the fully resolved descriptor for one registered struct.
type TableMeta struct {
	TableName   string      // snake_case table name
	RoutePrefix string      // URL segment, e.g. "products" → /api/v1/products
	Fields      []FieldMeta // all API-visible fields
	PKField     FieldMeta   // the primary key field
	SoftDelete  bool        // true when any field carries the softdelete tag
	Excluded    bool        // true when api.yaml marks this table exclude: true
	// PublicFields is the module-declared CEILING of what anonymous website
	// visitors may ever read (ADR-024). Empty = never public. An admin
	// publishes a subset at runtime; only the intersection is served.
	// Names are not validated against columns: a picture/attachment anchor
	// field (e.g. "picture") is not a column but is publishable.
	PublicFields []string
	// RowScope restricts every generic CRUD read/write to the rows the
	// caller may see (ADR-038). nil = no row restriction. Set via WithRowScope.
	RowScope   RowScopeFunc
	TypeRef    reflect.Type     // for instantiating values at runtime
	StructMeta cache.StructMeta // passed to query builders by the crud layer
}

// HasField returns true when the table has a column named col.
func (m TableMeta) HasField(col string) bool {
	for _, f := range m.Fields {
		if f.Column == col {
			return true
		}
	}
	return false
}

// FieldByColumn returns the FieldMeta for col, and whether it exists.
func (m TableMeta) FieldByColumn(col string) (FieldMeta, bool) {
	for _, f := range m.Fields {
		if f.Column == col {
			return f, true
		}
	}
	return FieldMeta{}, false
}

// ── Options ───────────────────────────────────────────────────────────────────

// Option configures a Register call.
type Option func(*regOptions)

type regOptions struct {
	tableName    string
	readOnly     []string
	excludeCols  []string
	excluded     bool
	publicFields []string
	fieldGroups  map[string][]string
	defaulted    []string
	rowScope     RowScopeFunc
}

// WithTableName overrides the table name derived from the struct name.
func WithTableName(name string) Option {
	return func(o *regOptions) { o.tableName = name }
}

// WithReadOnlyFields marks the named columns as read-only in the API.
// Read-only fields are stripped from POST/PUT request bodies.
func WithReadOnlyFields(fields ...string) Option {
	return func(o *regOptions) { o.readOnly = append(o.readOnly, fields...) }
}

// WithExcludeFields removes the named columns from the API entirely.
func WithExcludeFields(fields ...string) Option {
	return func(o *regOptions) { o.excludeCols = append(o.excludeCols, fields...) }
}

// WithFieldGroups gates the named columns to callers whose resolved group set
// intersects the given groups (map: column -> groups). A module author
// declares this alongside the struct's own Register call — unlike
// WithReadOnlyFields/WithExcludeFields, which exist so an *operator* can
// override another module's code via api.yaml without a rebuild, gating is a
// module-author decision made at registration time, so there is no api.yaml
// twin. See core/orm/internal/crud.BuildResponse for the enforcement.
func WithFieldGroups(groups map[string][]string) Option {
	return func(o *regOptions) { o.fieldGroups = groups }
}

// RowScopeFunc returns the WHERE condition limiting a request to the rows its
// caller may see (ADR-038). ok=false means no restriction (e.g. an admin); an
// error fails closed — the query is not run. The condition binds its values
// as $n parameters, renumbered like every other query.Condition.
type RowScopeFunc func(ctx context.Context) (cond query.Condition, ok bool, err error)

// WithDefaultedFields marks the named columns as carrying a DB DEFAULT
// (e.g. a boot-migration `INTEGER NOT NULL DEFAULT 0` added after the
// table existed). They stay non-nullable and writable, but a create that
// omits them is valid: the DB fills the default instead of the generic
// CRUD 422ing on "missing required fields". Use only for columns whose
// DDL really has a DEFAULT.
func WithDefaultedFields(fields ...string) Option {
	return func(o *regOptions) { o.defaulted = append(o.defaulted, fields...) }
}

// WithRowScope restricts every generic CRUD read and write on the table to
// the rows fn allows for the request's caller. See ADR-038.
func WithRowScope(fn RowScopeFunc) Option {
	return func(o *regOptions) { o.rowScope = fn }
}

// AllPublicFields, passed to WithPublicFields, declares every API column of the
// table public-capable — except tenant_id, deleted_at, the PK (always served
// anyway) and group-gated columns (ADR-013: gated means sensitive). The admin
// still publishes a subset; this only raises the ceiling.
const AllPublicFields = "*"

// WithPublicFields declares the columns (and picture anchor fields) a table
// may expose on /api/v1/public. See ADR-024.
func WithPublicFields(fields ...string) Option {
	return func(o *regOptions) { o.publicFields = append(o.publicFields, fields...) }
}

// WithExcluded keeps the table off the HTTP surface entirely: it is still
// registered with the ORM (typed repos, migrations) but BuildHandlers mounts no
// CRUD routes for it. This is the code-level, fail-closed equivalent of the
// api.yaml `exclude: true` knob — use it for internal tables (e.g. refresh
// tokens) whose exposure would be a security issue, so the guarantee cannot be
// lost by a missing or malformed override file.
func WithExcluded() Option {
	return func(o *regOptions) { o.excluded = true }
}

// ── Global registry ───────────────────────────────────────────────────────────

var (
	mu      sync.RWMutex
	entries = map[string]TableMeta{}
	// extensions holds every ExtendSchema call per table, re-applied by Register.
	extensions = map[string][]SchemaField{}

	apiCfg     *apiConfig
	apiCfgOnce sync.Once
	apiCfgPath = "api.yaml" // overridden by LoadAPIConfig
	apiCfgMu   sync.Mutex
)

// Register builds and stores a TableMeta for T, applying any Options and any
// overrides from the loaded api.yaml.
func Register[T any](opts ...Option) error {
	// Resolve reflect.Type for T.
	var zero T
	t := reflect.TypeOf(zero)
	if t == nil {
		t = reflect.TypeFor[T]()
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}

	sm, err := cache.Get[T]()
	if err != nil {
		return fmt.Errorf("registry: get cache for %T: %w", zero, err)
	}

	o := &regOptions{}
	for _, opt := range opts {
		opt(o)
	}

	meta := buildFromCache(t, sm, o)
	applyAPIConfig(&meta, ensureAPIConfig())

	mu.Lock()
	entries[meta.TableName] = applyExtensions(meta, extensions[meta.TableName])
	mu.Unlock()
	return nil
}

// ExtendSchema appends extra columns to an already-registered table — the
// composable way for a module to add fields to another module's entity
// without touching its code: several modules may extend the same table, each
// with its own columns (unlike re-registering an embedding struct under the
// base table name, where the last Register replaces the whole entry).
//
// Extension columns are always nullable: a required column would make every
// create of the base table fail for writers that don't know the extension
// exists (the base module's own form included). A field's Type sets the SQL
// type and the API's GoType (range-filter casts, graph aggregation); nil means
// TEXT. A non-pointer Type is stored as its pointer.
//
// Extensions are remembered: a later Register of the same table (an embedding
// extender, or every module re-running on a database switch) keeps them.
// Columns already present are skipped. Returns an error if tableName has not
// been registered yet — the base module's Register() must run first (depend on
// it in module.json and import its package).
func ExtendSchema(tableName string, extra []SchemaField) error {
	mu.Lock()
	defer mu.Unlock()

	existing, ok := entries[tableName]
	if !ok {
		return fmt.Errorf("registry: extend: table %q is not registered", tableName)
	}
	for _, f := range extra {
		if f.Column == "" || f.IsPK || f.SoftDel {
			return fmt.Errorf("registry: extend %q: column %q must be a named, non-PK, non-softdelete column", tableName, f.Column)
		}
	}
	extensions[tableName] = mergeExtensions(extensions[tableName], extra)
	entries[tableName] = applyExtensions(existing, extensions[tableName])
	return nil
}

// mergeExtensions appends extra to have, a later declaration of a column
// replacing the earlier one.
func mergeExtensions(have, extra []SchemaField) []SchemaField {
	out := append([]SchemaField{}, have...)
	for _, f := range extra {
		replaced := false
		for i := range out {
			if out[i].Column == f.Column {
				out[i], replaced = f, true
			}
		}
		if !replaced {
			out = append(out, f)
		}
	}
	return out
}

// applyExtensions returns meta with every extension column it lacks appended
// (nullable; typed when Type is set).
func applyExtensions(meta TableMeta, ext []SchemaField) TableMeta {
	if len(ext) == 0 {
		return meta
	}
	cacheFields := append([]cache.FieldMeta{}, meta.StructMeta.Fields...)
	regFields := append([]FieldMeta{}, meta.Fields...)
	for _, f := range ext {
		if meta.StructMeta.ColumnIndex(f.Column) >= 0 {
			continue
		}
		t, goType := f.Type, "*string"
		if t != nil {
			if t.Kind() != reflect.Pointer {
				t = reflect.PointerTo(t)
			}
			goType = goTypeName(t)
		}
		cacheFields = append(cacheFields, cache.FieldMeta{Name: f.Column, Column: f.Column, Type: t})
		regFields = append(regFields, FieldMeta{Name: f.Column, Column: f.Column, GoType: goType, Nullable: true})
	}
	meta.StructMeta = cache.NewStructMeta(meta.TableName, meta.StructMeta.PK, cacheFields)
	meta.Fields = regFields
	return meta
}

// SchemaField describes one column for dynamic (non-reflect) registration.
type SchemaField struct {
	Column   string
	Nullable bool
	IsPK     bool
	SoftDel  bool
	// Type is the column's Go type (e.g. reflect.TypeFor[time.Time]()); it
	// sets the SQL type on migration. nil means TEXT.
	Type reflect.Type
}

// RegisterSchema stores a TableMeta built entirely from runtime data.
// Use this for WASM-defined tables where no Go struct exists.
// The crud layer uses scanToMaps (column names from pgx descriptors), so
// IndexPath in the underlying FieldMeta is safe to leave nil.
func RegisterSchema(tableName string, fields []SchemaField) error {
	cacheFields := make([]cache.FieldMeta, len(fields))
	regFields := make([]FieldMeta, len(fields))
	var pkCol string
	var pkField FieldMeta
	hasSoftDel := false

	for i, f := range fields {
		cacheFields[i] = cache.FieldMeta{
			Name:    f.Column,
			Column:  f.Column,
			IsPK:    f.IsPK,
			SoftDel: f.SoftDel,
			Type:    f.Type,
		}
		if f.IsPK {
			pkCol = f.Column
		}
		if f.SoftDel {
			hasSoftDel = true
		}
		rf := FieldMeta{
			Name:     f.Column,
			Column:   f.Column,
			Nullable: f.Nullable,
			ReadOnly: f.IsPK,
		}
		if f.Type != nil {
			rf.GoType = goTypeName(f.Type)
		}
		if f.IsPK {
			pkField = rf
		}
		regFields[i] = rf
	}

	sm := cache.NewStructMeta(tableName, pkCol, cacheFields)
	meta := TableMeta{
		TableName:   tableName,
		RoutePrefix: tableName,
		Fields:      regFields,
		PKField:     pkField,
		SoftDelete:  hasSoftDel,
		StructMeta:  sm,
	}
	applyAPIConfig(&meta, ensureAPIConfig())

	mu.Lock()
	entries[meta.TableName] = applyExtensions(meta, extensions[meta.TableName])
	mu.Unlock()
	return nil
}

// All returns all registered, non-excluded TableMetas.
// Used to mount the generic HTTP CRUD surface — excluded tables get no routes.
func All() []TableMeta {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]TableMeta, 0, len(entries))
	for _, m := range entries {
		if !m.Excluded {
			out = append(out, m)
		}
	}
	return out
}

// AllRegistered returns every registered TableMeta, including excluded ones.
// Exclusion only withholds a table from the HTTP surface — its schema is still
// managed by the ORM, so the migration layer must see excluded tables too (e.g.
// refresh_tokens, users/roles/permissions). Keeping this separate from All()
// decouples "not exposed over HTTP" from "not migrated".
func AllRegistered() []TableMeta {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]TableMeta, 0, len(entries))
	for _, m := range entries {
		out = append(out, m)
	}
	return out
}

// Get returns the TableMeta for the given table name (including excluded tables).
func Get(tableName string) (TableMeta, bool) {
	mu.RLock()
	defer mu.RUnlock()
	m, ok := entries[tableName]
	return m, ok
}

// LoadAPIConfig loads api.yaml from the given path, replacing any previously
// loaded overrides. Must be called before any Register calls that should see the
// overrides.
//
// Unlike the lazy default loader, this fails closed: a path that cannot be read
// or does not parse returns an error instead of silently dropping every override.
// Callers (main.go) must treat that error as fatal — a security control (field or
// table exclusion) that vanishes on a typo is worse than no file at all.
func LoadAPIConfig(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("registry: load api config %q: %w", path, err)
	}
	var cfg apiConfig
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return fmt.Errorf("registry: parse api config %q: %w", path, err)
	}
	// Consume the lazy loader so a later ensureAPIConfig call cannot re-read the
	// file or clobber this config. Done outside apiCfgMu because the once-func in
	// ensureAPIConfig also acquires apiCfgMu.
	apiCfgOnce.Do(func() {})
	apiCfgMu.Lock()
	apiCfgPath = path
	apiCfg = &cfg
	apiCfgMu.Unlock()
	return nil
}

// ── api.yaml ──────────────────────────────────────────────────────────────────

type apiConfig struct {
	Tables map[string]tableConfig `yaml:"tables"`
}

type tableConfig struct {
	ExcludeFields  []string `yaml:"exclude_fields"`
	ReadOnlyFields []string `yaml:"read_only_fields"`
	RoutePrefix    string   `yaml:"route_prefix"`
	Exclude        bool     `yaml:"exclude"`
}

func ensureAPIConfig() *apiConfig {
	apiCfgOnce.Do(func() {
		apiCfgMu.Lock()
		path := apiCfgPath
		apiCfgMu.Unlock()

		data, err := os.ReadFile(path)
		if err != nil {
			return // file absent — no overrides
		}
		var cfg apiConfig
		if err := yaml.Unmarshal(data, &cfg); err != nil {
			return // malformed yaml — silently skip
		}
		apiCfgMu.Lock()
		apiCfg = &cfg
		apiCfgMu.Unlock()
	})
	apiCfgMu.Lock()
	defer apiCfgMu.Unlock()
	return apiCfg
}

func applyAPIConfig(meta *TableMeta, cfg *apiConfig) {
	if cfg == nil {
		return
	}
	tc, ok := cfg.Tables[meta.TableName]
	if !ok {
		return
	}
	if tc.Exclude {
		meta.Excluded = true
		return
	}
	if tc.RoutePrefix != "" {
		meta.RoutePrefix = tc.RoutePrefix
	}
	excludeSet := toSet(tc.ExcludeFields)
	roSet := toSet(tc.ReadOnlyFields)

	filtered := meta.Fields[:0]
	for _, f := range meta.Fields {
		if excludeSet[f.Column] {
			continue
		}
		if roSet[f.Column] {
			f.ReadOnly = true
		}
		filtered = append(filtered, f)
	}
	meta.Fields = filtered
}

// ── Build helpers ─────────────────────────────────────────────────────────────

func buildFromCache(t reflect.Type, sm cache.StructMeta, o *regOptions) TableMeta {
	excludeSet := toSet(o.excludeCols)
	roSet := toSet(o.readOnly)
	defaultedSet := toSet(o.defaulted)

	fields := make([]FieldMeta, 0, len(sm.Fields))
	var pkField FieldMeta
	hasSoftDel := false

	for _, cf := range sm.Fields {
		if excludeSet[cf.Column] {
			continue
		}
		fm := FieldMeta{
			Name:      cf.Column,
			Column:    cf.Column,
			GoType:    goTypeName(cf.Type),
			Nullable:  cf.Type.Kind() == reflect.Pointer,
			Defaulted: defaultedSet[cf.Column],
			ReadOnly:  roSet[cf.Column] || cf.Generated,
			IndexPath: cf.IndexPath,
			Groups:    o.fieldGroups[cf.Column],
		}
		if cf.IsPK {
			pkField = fm
		}
		if cf.SoftDel {
			hasSoftDel = true
		}
		fields = append(fields, fm)
	}

	tableName := sm.Table
	if o.tableName != "" {
		tableName = o.tableName
		// sm is a copy: the query builders read StructMeta.Table, so the override
		// must land there too or generic CRUD queries the derived name.
		sm.Table = tableName
	}

	return TableMeta{
		TableName:    tableName,
		RoutePrefix:  tableName,
		Fields:       fields,
		PKField:      pkField,
		SoftDelete:   hasSoftDel,
		Excluded:     o.excluded,
		PublicFields: expandPublic(o.publicFields, fields, pkField.Column),
		RowScope:     o.rowScope,
		TypeRef:      t,
		StructMeta:   sm,
	}
}

// goTypeName returns a human-readable type string, e.g. "string", "uuid.UUID", "*time.Time".
func goTypeName(t reflect.Type) string {
	if t.Kind() == reflect.Pointer {
		return "*" + goTypeName(t.Elem())
	}
	pkg := t.PkgPath()
	if pkg == "" {
		return t.Name()
	}
	parts := strings.Split(pkg, "/")
	return parts[len(parts)-1] + "." + t.Name()
}

func toSet(ss []string) map[string]bool {
	m := make(map[string]bool, len(ss))
	for _, s := range ss {
		m[s] = true
	}
	return m
}

// expandPublic replaces AllPublicFields by every eligible API column, keeping
// the other names (picture anchors aren't columns) and dropping duplicates.
func expandPublic(declared []string, fields []FieldMeta, pk string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(n string) {
		if !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	for _, d := range declared {
		if d != AllPublicFields {
			add(d)
			continue
		}
		for _, f := range fields {
			if f.Column == pk || f.Column == "tenant_id" || f.Column == "deleted_at" || len(f.Groups) > 0 {
				continue
			}
			add(f.Column)
		}
	}
	return out
}
