package warehouse

import (
	"context"
	"fmt"

	"core/internal/module"
	"core/internal/settings"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

func init() {
	module.RegisterGoModule(&warehouseModule{})
}

// Product is the sellable catalog entry: name, reference, price excl. tax,
// picture. Its taxes are sale's product_tax links (sale.ProductTax — the
// sale module owns the tax catalog), which a sale line copies from when it is
// created. It is never referenced directly by a sale line — see
// ProductVariant. The unit and tax_rate columns are gone from the model (the
// DB keeps them, defaulted, since migrations never drop a column).
// json tags mirror the db tags exactly: Echo's default Bind uses
// encoding/json, which without an explicit `json` tag matches a JSON key to
// a Go field name case-insensitively but NOT underscore-insensitively — a
// snake_case key like "unit_price" never matches field UnitPrice on its own
// (see warehouse/handler.go's Create, which c.Bind()s straight onto this
// struct). Every field a dedicated handler binds from client JSON needs one.
type Product struct {
	model.BaseModel
	Name string `db:"name" json:"name"`
	// Type decides whether stock is tracked: stocked (quantities and cost),
	// consumable (moved, never counted) or service. Absent on create = stocked.
	Type string `db:"type" json:"type"`
	// Description is long-form catalog copy, added for the public website's
	// product pages (ADR-024); optional, blank by default.
	Description string `db:"description" json:"description"`
	// Reference is the SKU/internal code. With the warehouse setting
	// auto_reference on (the default), the product sequence fills it on
	// create and it can't change (reference.go); off, it's typed by hand.
	// No uniqueness enforced.
	Reference string `db:"reference" json:"reference"`
	// UnitPrice is the price excl. tax ("free taxes" in the request).
	UnitPrice float64 `db:"unit_price" json:"unit_price"`
	// UomID is the unit the product is sold in (a product_uoms row), optional.
	// A sale line takes it as its own unit unless it names another one.
	UomID *uuid.UUID `db:"uom_id" json:"uom_id"`
	// Picture is the flag behind the form's boolean/picture widget: true ⇔ a
	// picture exists on the (table, record, picture) anchor; the picture
	// service owns the bytes. Public-declared, so the website shows it.
	Picture *bool `db:"picture" json:"picture"`
}

// ProductVariant is a concrete, sellable instance of a Product — the entity
// sale.SaleLine's first column actually points to (see sale/module.go). It
// only ever exists off an already-existing Product (ProductID is required,
// not a pointer): "a variant can be created only based on an existing
// product.product." A Product may have zero variants until one is needed;
// once created, it stays around and is reused for every later sale line on
// that product ("once one is created, the original stays referenced, and
// the variant exists") — see warehouse/handler.go for the auto-naming that
// makes creating one from a product a one-field action.
type ProductVariant struct {
	model.BaseModel
	ProductID uuid.UUID `db:"product_id" json:"product_id"`
	// Name is the variant's own label (e.g. "Red / XL"). Left blank on
	// create, it defaults to the underlying Product's name — see
	// warehouse/handler.go's Create override.
	Name string `db:"name" json:"name"`
	// UnitPrice, when set, overrides the parent Product's price for this one
	// variant (e.g. "Red / XL" costs more than "Red / S") — nil means
	// "inherit the product's price," the previous, only behavior. sale's
	// snapshotFromVariant (handler.go and quote_handler.go) prefers this over
	// Product.UnitPrice when present.
	UnitPrice *float64 `db:"unit_price" json:"unit_price"`
	// TaxRate, when set, is this variant's own extra tax rate (0..1) — sale's
	// snapshot puts it in the line's tax_rate beside the product's taxes
	// (sale.ProductTax); nil means none.
	TaxRate *float64 `db:"tax_rate" json:"tax_rate"`
	// Picture is the flag behind the form's boolean/picture widget: true ⇔ a
	// picture exists on the (table, record, picture) anchor; the picture
	// service owns the bytes. Public-declared, so the website shows it.
	Picture *bool `db:"picture" json:"picture"`
}

// ProductUoms is the unit-of-measure catalog other modules' many2one fields
// pick from (e.g. propertymanagement.PropertyManagement.UomID, for
// FloorArea). Type is a closed set (see product_uoms_views.ts's `selection`)
// a picker filters on: "piece", "length", "weight", "volume", "surface", or
// "custom" for anything a tenant defines itself. Every tenant starts with
// defaultUoms already seeded (seedDefaultUoms, below) rather than an empty
// table.
type ProductUoms struct {
	model.BaseModel
	Name string `db:"name" json:"name"`
	Type string `db:"type" json:"type"`
	// Symbol is the short printable unit symbol ("m²", "ft²", "kg", ...) —
	// what a REPORT prints next to a value (propertymanagement's rent
	// receipt: `<floor_area> <symbol>`), as opposed to Name, which is the
	// picker's own human-readable label ("Square meter (m²)"). Free text,
	// no uniqueness constraint — a tenant can leave it blank for a custom
	// UOM with no conventional symbol.
	Symbol string `db:"symbol" json:"symbol"`
}

// Product types.
const (
	ProductStocked    = "stocked"
	ProductConsumable = "consumable"
	ProductService    = "service"
)

type warehouseModule struct{}

func (m *warehouseModule) Name() string { return "warehouse" }

func (m *warehouseModule) Register() error {
	if err := settings.RegisterGraphPreset("stock_quant", stockQuantGraphPreset); err != nil {
		return err
	}
	if err := orm.Register[Product](orm.WithPublicFields(orm.AllPublicFields), orm.WithRowScope(ProductScope)); err != nil {
		return err
	}
	if err := orm.Register[ProductCompany](); err != nil {
		return err
	}
	if err := orm.Register[StockLocation](orm.WithRowScope(LocationScope)); err != nil {
		return err
	}
	if err := orm.Register[StockLocationCompany](orm.WithRowScope(locationShareScope)); err != nil {
		return err
	}
	if err := orm.Register[StockQuant](orm.WithRowScope(quantScope)); err != nil {
		return err
	}
	if err := orm.Register[StockCost](orm.WithRowScope(costScope)); err != nil {
		return err
	}
	if err := orm.Register[StockMove](orm.WithRowScope(moveScope)); err != nil {
		return err
	}
	if err := orm.Register[StockMoveLine](orm.WithRowScope(lineScope)); err != nil {
		return err
	}
	if err := orm.Register[ProductVariant](orm.WithPublicFields(orm.AllPublicFields)); err != nil {
		return err
	}
	return orm.Register[ProductUoms]()
}

// defaultUoms is the starter catalog every tenant is seeded with — enough of
// the metric and imperial systems to cover piece/length/weight/volume/
// surface out of the box (e.g. propertymanagement's FloorArea unit picker),
// so a fresh product_uoms table isn't empty. Not exhaustive — a tenant can
// always add its own via product_uoms' own quick-create wizard
// (product_uoms_views.ts, whose `type` options this list must keep matching).
var defaultUoms = []struct{ name, kind, symbol string }{
	{"Unit", "piece", "u"},

	{"Meter (m)", "length", "m"},
	{"Centimeter (cm)", "length", "cm"},
	{"Millimeter (mm)", "length", "mm"},
	{"Kilometer (km)", "length", "km"},
	{"Foot (ft)", "length", "ft"},
	{"Inch (in)", "length", "in"},
	{"Yard (yd)", "length", "yd"},
	{"Mile (mi)", "length", "mi"},

	{"Kilogram (kg)", "weight", "kg"},
	{"Gram (g)", "weight", "g"},
	{"Tonne (t)", "weight", "t"},
	{"Pound (lb)", "weight", "lb"},
	{"Ounce (oz)", "weight", "oz"},

	{"Liter (L)", "volume", "L"},
	{"Milliliter (mL)", "volume", "mL"},
	{"Cubic meter (m³)", "volume", "m³"},
	{"Gallon (gal)", "volume", "gal"},
	{"Fluid ounce (fl oz)", "volume", "fl oz"},

	// DefaultSurfaceUomName(Metric|Imperial) below name these two exact
	// entries — propertymanagement's own Create override looks them up BY
	// NAME (scoped to tenant + type=surface) to pick floor_area's default
	// uom_id from the workspace's units.system setting. Renaming either
	// breaks that lookup silently (it just falls back to no default) — keep
	// them in sync if either ever changes.
	{"Square meter (m²)", "surface", "m²"},
	{"Square centimeter (cm²)", "surface", "cm²"},
	{"Hectare (ha)", "surface", "ha"},
	{"Square foot (sqft)", "surface", "ft²"},
	{"Acre (ac)", "surface", "ac"},
}

// DefaultSurfaceUomNameMetric/DefaultSurfaceUomNameImperial name the exact
// defaultUoms row propertymanagement's own Create override (handler.go)
// looks up by (tenant, type=surface, name) to default a new property's
// floor_area uom_id from the workspace's units.system setting — exported so
// that module can resolve the SAME two rows without duplicating this list or
// depending on warehouse's own internal seeding order.
const (
	DefaultSurfaceUomNameMetric   = "Square meter (m²)"
	DefaultSurfaceUomNameImperial = "Square foot (sqft)"
)

// seedUUID derives a stable, reproducible v5 UUID from a tenant + a fixed
// label, so re-seeding the same tenant is idempotent via plain
// Repository.Upsert(id, "") — ON CONFLICT (id) DO NOTHING. Mirrors
// core/internal/auth/seed.go's own helper of the same name and shape,
// duplicated rather than imported: auth's is unexported, and this needs no
// other symbol from that package.
func seedUUID(tenantID uuid.UUID, label string) uuid.UUID {
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte(tenantID.String()+":"+label))
}

// seedDefaultUoms idempotently seeds defaultUoms for every tenant that
// already has at least one user — this codebase has no tenants table to
// enumerate directly, so "every distinct tenant_id on a table guaranteed to
// have one row per real tenant" is the same idiom
// core/internal/company.Repository.BackfillCompanyID already uses (raw SQL:
// table is a fixed constant here, never user input).
//
// ponytail: a tenant created AFTER this Migrate() runs won't be seeded until
// the next full boot — there's no self-serve tenant-provisioning flow in
// this codebase yet to hook into (the same accepted gap
// core/internal/auth/seed.go's SeedDefaultRoles doc comment already notes).
// Upgrade path: call seedDefaultUoms from whatever "create tenant" flow
// eventually ships.
func seedDefaultUoms(ctx context.Context, db *orm.DB) error {
	rows, err := db.Query(ctx, `SELECT DISTINCT tenant_id FROM users`)
	if err != nil {
		return fmt.Errorf("warehouse: find tenants to seed default uoms: %w", err)
	}
	var tenantIDs []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return fmt.Errorf("warehouse: scan tenant id: %w", err)
		}
		tenantIDs = append(tenantIDs, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("warehouse: iterate tenants: %w", err)
	}

	uoms := orm.MustRepo[ProductUoms](db)
	for _, tenantID := range tenantIDs {
		for _, u := range defaultUoms {
			row := ProductUoms{
				ID: seedUUID(tenantID, "product_uoms:"+u.name), TenantID: tenantID,
				Name:   u.name,
				Type:   u.kind,
				Symbol: u.symbol,
			}
			// symbol = EXCLUDED.symbol (not the usual "" empty-fragment
			// DO NOTHING) so an existing deployment seeded before Symbol
			// existed gets backfilled on the next boot — safe: the ON
			// CONFLICT target is this row's own deterministic seed id, so it
			// can only ever touch a defaultUoms row, never a tenant's own
			// custom UOM (a real, random id).
			if _, err := uoms.Upsert(ctx, row, []string{"id"}, "symbol = EXCLUDED.symbol"); err != nil {
				return fmt.Errorf("warehouse: seed default uom %q: %w", u.name, err)
			}
		}
	}
	return nil
}

// Migrate implements module.Migrator — called once at boot, after Register()
// and the struct-derived table auto-migration, same as any other module's DDL
// step (core/internal/module/go_module.go's loadGoModule).
func (m *warehouseModule) Migrate(ctx context.Context, db *orm.DB) error {
	// The product reference sequence (reference.go): one row per tenant.
	if _, err := db.Exec(ctx, `CREATE TABLE IF NOT EXISTS warehouse_sequence (
		tenant_id uuid    NOT NULL,
		kind      text    NOT NULL,
		last      integer NOT NULL,
		PRIMARY KEY (tenant_id, kind)
	)`); err != nil {
		return fmt.Errorf("warehouse: create warehouse_sequence: %w", err)
	}
	// product_company: one live link per (product, company).
	if _, err := db.Exec(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_product_company_unique
		ON product_company (tenant_id, product_id, company_id) WHERE deleted_at IS NULL`); err != nil {
		return fmt.Errorf("warehouse: create product_company index: %w", err)
	}
	if _, err := db.Exec(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_location_company_unique
		ON stock_location_company (tenant_id, location_id, company_id) WHERE deleted_at IS NULL`); err != nil {
		return fmt.Errorf("warehouse: create stock_location_company index: %w", err)
	}
	for _, q := range []string{
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_quant_key ON stock_quant (tenant_id, location_id, product_id, ` + nilVariantSQL + `) WHERE deleted_at IS NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_cost_key ON stock_cost (tenant_id, company_id, product_id, ` + nilVariantSQL + `) WHERE deleted_at IS NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_move_line_pos_ticket ON stock_move_line (pos_ticket_id) WHERE pos_ticket_id IS NOT NULL AND deleted_at IS NULL`,
	} {
		if _, err := db.Exec(ctx, q); err != nil {
			return fmt.Errorf("warehouse: stock index: %w", err)
		}
	}
	// Retype once: each ALTER runs only while the column isn't yet that numeric(p,s).
	for _, c := range []struct {
		table, col string
		p, s       int
	}{
		{"stock_quant", "quantity", 14, 3}, {"stock_quant", "value", 14, 4}, {"stock_cost", "average_cost", 14, 4},
		{"stock_move", "weight", 14, 3}, {"stock_move_line", "asked_qty", 14, 3}, {"stock_move_line", "done_qty", 14, 3}, {"stock_move_line", "unit_cost", 14, 4},
	} {
		var n int
		if err := db.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2 AND numeric_precision = $3 AND numeric_scale = $4`,
			c.table, c.col, c.p, c.s).Scan(&n); err != nil {
			return fmt.Errorf("warehouse: inspect %s.%s: %w", c.table, c.col, err)
		}
		if n == 0 {
			if _, err := db.Exec(ctx, fmt.Sprintf(`ALTER TABLE %s ALTER COLUMN %s TYPE numeric(%d,%d)`, c.table, c.col, c.p, c.s)); err != nil {
				return fmt.Errorf("warehouse: retype %s.%s: %w", c.table, c.col, err)
			}
		}
	}
	if _, err := db.Exec(ctx, `UPDATE product SET type = 'stocked' WHERE type IS NULL OR type = ''`); err != nil {
		return fmt.Errorf("warehouse: backfill product type: %w", err)
	}
	// Raw inserts (the dev seed's SQL) leave type out: make them stocked too.
	if _, err := db.Exec(ctx, `ALTER TABLE product ALTER COLUMN type SET DEFAULT 'stocked'`); err != nil {
		return fmt.Errorf("warehouse: default product type: %w", err)
	}
	if err := seedDefaultUoms(ctx, db); err != nil {
		return err
	}
	return seedGraphPresets(ctx, db)
}
