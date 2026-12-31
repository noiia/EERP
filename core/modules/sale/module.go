package sale

import (
	"context"
	"fmt"
	"time"

	"core/internal/module"
	"core/internal/reports"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

func init() {
	module.RegisterGoModule(&saleModule{})
}

// Invoice is a billing document issued to a customer — the sale module's
// dashboard has a single section, Invoice, over this entity. The table name
// derives from the struct name: "invoice" (GET /api/v1/invoice). Field
// layout mirrors a standard French "devis"/invoice template end to end
// (docs/adr/ADR-011, views/reports/invoice_report.ts's sale.invoice report): logo,
// issuer, client, line items, HT/TVA/TTC totals, payment terms.
type Invoice struct {
	model.BaseModel
	// Logo backs the boolean/picture widget in the form's top-left corner —
	// same flag-column contract as crm.CRM's Picture (true ⇔ a picture exists
	// on the (invoice, record, logo) anchor; the picture service owns the
	// bytes). The print route resolves it to a data: URL before rendering
	// (docs/adr/ADR-011) — ReportRenderer never talks to the picture service.
	Logo *bool `db:"logo"`
	// Issuer* is an optional per-document override of the seller's
	// letterhead block. The form no longer offers it: a blank value prints
	// the active company's own profile instead (the report's companyFallback,
	// Settings -> Company). Pointers, so a create may omit them — a
	// non-pointer column is required on every generic-API create.
	IssuerName *string `db:"issuer_name"`
	// IssuerAddress* — the type: 'address' composite field's 7 sibling
	// columns (core-front's AddressWidget, core/CLAUDE.md's ORM section),
	// prefixed to match the frontend field name 'issuer_address'. Real
	// columns rather than a JSON blob for the same reason
	// property_management.Address is: they stay filterable/searchable
	// through the generic list endpoint.
	IssuerAddressNumber     *int    `db:"issuer_address_number"`
	IssuerAddressComplement *string `db:"issuer_address_complement"`
	IssuerAddressStreet     *string `db:"issuer_address_street"`
	IssuerAddressZipCode    *string `db:"issuer_address_zip_code"`
	IssuerAddressCity       *string `db:"issuer_address_city"`
	IssuerAddressState      *string `db:"issuer_address_state"`
	IssuerAddressCountry    *string `db:"issuer_address_country"`
	IssuerPhone             *string `db:"issuer_phone"`
	IssuerEmail             *string `db:"issuer_email"`
	// Number is the human-facing invoice reference (e.g. "INV-2026-0001"),
	// distinct from the record's own UUID id.
	Number    string     `db:"number"`
	IssueDate *time.Time `db:"issue_date"`
	// Subject is the invoice's one-line "Objet" — what the invoice is for.
	Subject string `db:"subject"`
	// CustomerID is the optional many2one FK behind the form's contact search
	// widget (nullable, same contract as crm.CRM's Contacts).
	CustomerID *uuid.UUID `db:"customer_id"`
	// CustomerName/CustomerEmail/CustomerAddress* are the bill-to snapshot
	// printed on the PDF — captured at invoice time on purpose, not resolved
	// live through CustomerID: an invoice must keep reading correctly even if
	// the linked contact is later renamed or moved (and the report layout,
	// like crm.statement, only ever reads scalar fields already on the
	// record — no FK join at print time). CustomerAddress* mirrors
	// IssuerAddress*'s 7-column composite shape above.
	CustomerName              string     `db:"customer_name"`
	CustomerEmail             string     `db:"customer_email"`
	CustomerAddressNumber     *int       `db:"customer_address_number"`
	CustomerAddressComplement string     `db:"customer_address_complement"`
	CustomerAddressStreet     string     `db:"customer_address_street"`
	CustomerAddressZipCode    string     `db:"customer_address_zip_code"`
	CustomerAddressCity       string     `db:"customer_address_city"`
	CustomerAddressState      string     `db:"customer_address_state"`
	CustomerAddressCountry    string     `db:"customer_address_country"`
	DueDate                   *time.Time `db:"due_date"`
	// DeliveryDate / PricingDate (#112): PricingDate "delivery" prices the
	// lines as of DeliveryDate, "now" (or NULL) as of the confirmation day.
	DeliveryDate *time.Time `db:"delivery_date"`
	PricingDate  *string    `db:"pricing_date"`
	Status       string     `db:"status"`    // "draft", "sent", "paid", "overdue", "cancelled"
	Reference    string     `db:"reference"` // customer PO / reference number
	// QuoteID is the quote this invoice was raised FROM, when it was —
	// nil for an invoice created directly, never through a quote's Accept
	// flow. Set once, at creation, by the quote form's Accept header button
	// (views/quote_views.ts's sale.acceptQuote) via the generic entity API —
	// nothing on the Go side writes it itself.
	QuoteID *uuid.UUID `db:"quote_id"`
	// Subtotal/TaxAmount/Total are the invoice's HT -> TVA -> TTC breakdown,
	// each a REAL stored column rather than a compute:store:false field —
	// the print pipeline reads the raw record, never the client compute
	// registry, so a value it must show has to actually be a column.
	// TaxAmount is a ROLLUP over this invoice's SaleLine rows, each with its
	// own tax rate from its product/variant — "the tax amount, depending on
	// each product's own tax and price" — recomputed server-side by
	// sale_line's Create/Update/Delete overrides (see handler.go's
	// recomputeTotals) every time a line changes, not by a frontend
	// on_change: only the backend sees every sibling line. Total = Subtotal
	// + TaxAmount. There is no per-document Discount or Currency column
	// anymore: discount is being rethought as a product-variant concept, not
	// shipped yet, and currency is now a property of the issuing company
	// (internal/company.Company.Currency, Settings -> Company) instead of
	// being duplicated on every document.
	Subtotal      *float64 `db:"subtotal"`
	TaxAmount     *float64 `db:"tax_amount"`
	Total         *float64 `db:"total"`
	PaymentMethod string   `db:"payment_method"`
	PaymentTerms  string   `db:"payment_terms"`
	// LegalNotice is free text on purpose, not hardcoded boilerplate: the
	// mandatory-late-payment-notice wording a real business must print is
	// jurisdiction-specific (e.g. France's Loi n°92-1442), so baking one
	// country's legal text into the module would be wrong everywhere else.
	LegalNotice string `db:"legal_notice"`
}

// SaleLine is one row of an invoice's item table — the "table style
// display" the invoice form and PDF report both render (see
// views/invoice_views.ts, views/reports/invoice_report.ts's 'lines' table). It replaces the old
// Invoice.Lines JSONB blob with a real table so a line can point at an
// actual product.
//
// VariantID (not ProductID) is the line's first/real column — a sale line
// is always struck against a specific warehouse.ProductVariant, never a
// bare warehouse.Product directly (see warehouse/module.go's doc comment on
// ProductVariant for why: a variant is what "automatically" gets created
// off a product the first time it's needed, and then stays around to be
// reused). Unit/UnitPrice are SNAPSHOTS copied from the variant's
// underlying Product at line-creation time (handler.go's Create override)
// — same "capture at document time, don't live-join" contract as
// Invoice.CustomerName: a line must keep reading correctly even if the
// product's price changes later, and the PDF report reads raw columns,
// never a live join.
// json tags mirror the db tags exactly: Echo's default Bind uses
// encoding/json, which without an explicit `json` tag matches a JSON key to
// a Go field name case-insensitively but NOT underscore-insensitively — a
// snake_case key like "variant_id" never matches field VariantID on its own
// (see handler.go's Create/Update, which c.Bind() straight onto this
// struct). Every field the dedicated handler binds from client JSON needs
// one.
type SaleLine struct {
	model.BaseModel
	// InvoiceID is the parent FK — the one2many inverse field the invoice
	// form's line-items table filters on (views/invoice_views.ts).
	InvoiceID uuid.UUID `db:"invoice_id" json:"invoice_id"`
	// VariantID many2one -> warehouse.ProductVariant. First column per the
	// request ("first column is product.variant many2one").
	VariantID uuid.UUID `db:"variant_id" json:"variant_id"`
	// VariantName is a display-only snapshot of the variant's own Name,
	// same "don't live-join" reasoning as the other snapshots — it exists so
	// the invoice form's embedded line-items table (a read-only grid over
	// raw JSON rows, see views/invoice_views.ts) can show a product name instead
	// of a bare variant_id uuid.
	VariantName string  `db:"variant_name" json:"variant_name"`
	Quantity    float64 `db:"quantity" json:"quantity"`
	// Unit/UnitPrice: snapshotted from the variant's Product on create (see
	// handler.go). UnitPrice is "free taxes" (excl. tax) unless the workspace
	// prices tax-included.
	Unit      string  `db:"unit" json:"unit"`
	UnitPrice float64 `db:"unit_price" json:"unit_price"`
	// UomID is the line's unit of measure (a warehouse.ProductUoms row):
	// the one the line names, else its product's (resolveLineUnit). Unit
	// above is its printed label, rewritten on every write.
	UomID *uuid.UUID `db:"uom_id" json:"uom_id"`
	// Total is this line's own final price — quantity × unit_price plus every
	// tax linked to it through SaleLineTax (percentage or fixed, cascaded by
	// rank — see handler.go's ComputeLineTotal) — computed server-side only,
	// never trusted from the client. The links start as the variant's taxes
	// (variant_tax.go). Whether it includes the taxes or adds them on top of
	// UnitPrice*Quantity depends on the workspace's tax.price_mode setting at
	// the moment the line was last computed.
	Total float64 `db:"total" json:"total"`
	// Subtotal is this line's own tax-EXCLUDED contribution — always
	// Quantity×UnitPrice when price_mode is tax_excluded, but back-derived
	// from Total when tax_included (the entered price already has tax baked
	// in, so the excl.-tax figure has to be solved for). Persisted rather than
	// re-derived at Invoice-rollup time (recomputeTotals/sumLines) because the
	// rollup only has each line's own stored columns to work from, not its
	// resolved tax tags.
	Subtotal float64 `db:"subtotal" json:"subtotal"`
	// PriceListID is the list that priced the line (read-only, set by the
	// line handlers); PriceLocked marks lines copied from an accepted quote,
	// whose prices are never re-priced.
	PriceListID *uuid.UUID `db:"price_list_id" json:"price_list_id"`
	PriceLocked *bool      `db:"price_locked" json:"price_locked"`
}

// SaleTax is one reusable tax definition — a percentage (0..1 ratio, applied
// to a line's own base price) or a fixed flat amount, picked by Kind. Shared
// across modules (sale_line AND propertymanagement's billing_line tag it via
// their own many2many, see SaleLineTax below and
// propertymanagement/module.go's PropertyManagementBillingLineTax) — lives
// here, in sale, purely by naming convention; nothing about it is
// sale-specific, and neither referencing module needs a Go import of this
// package to use it (a many2many field only needs the entity name string,
// and a junction struct only needs the tax's bare uuid).
type SaleTax struct {
	model.BaseModel
	Name string `db:"name" json:"name"`
	// Kind is "percentage" or "fixed" — selects which of Rate/Amount below
	// the computation actually reads; the other stays whatever the form left
	// it at, unused. A selection field on the frontend (sale_tax_views.ts),
	// not a bool, so a third kind can be added later without a migration.
	Kind string `db:"kind" json:"kind"`
	// Rate: 0..1 ratio (percent widget ×100 on the frontend), read only when
	// Kind == "percentage" — a 0..1 ratio.
	Rate float64 `db:"rate" json:"rate"`
	// Amount: a flat monetary value added once per line regardless of its
	// base price, read only when Kind == "fixed".
	Amount float64 `db:"amount" json:"amount"`
	// Rank orders the tax cascade: lower ranks are computed first, each
	// rank on the base plus the taxes of the previous ranks; taxes sharing
	// a rank share the same base and are summed. Negative values allowed;
	// default 0 (the boot migration adds the column with DEFAULT 0, so
	// pre-rank taxes all sit at DefaultTaxRank).
	Rank int `db:"rank" json:"rank"`
}

// SaleLineTax is the many2many junction behind SaleLine's own `taxes` tags
// field (sale_line_views.ts) — one row per (line, tax) link, written/removed
// at interaction time like any other many2many (core-front's
// RelationTagsWidget), except Create/Delete are hand-mounted here (not
// generic) so linking/unlinking a tax recomputes the line's own Total —
// see handler.go's CreateLineTax/DeleteLineTax.
type SaleLineTax struct {
	model.BaseModel
	SaleLineID uuid.UUID `db:"sale_line_id" json:"sale_line_id"`
	SaleTaxID  uuid.UUID `db:"sale_tax_id" json:"sale_tax_id"`
}

// Quote is a pre-invoice sales proposal ("devis") sent to a prospect before
// they commit — same field layout as Invoice, since both render off the same
// letterhead template (Invoice's doc comment above). Kept a SEPARATE table
// rather than an Invoice row with an "is_quote" flag: a quote and an invoice
// are distinct documents with their own number sequence and status flow, and
// the quote -> invoice conversion (workflow.go's AcceptQuote) needs two real
// rows to link between, not a flag flip.
type Quote struct {
	model.BaseModel
	Logo       *bool   `db:"logo"`
	IssuerName *string `db:"issuer_name"`
	// IssuerAddress*/CustomerAddress* mirror Invoice's own 7-column
	// type: 'address' composite shape (see Invoice's doc comment above).
	IssuerAddressNumber       *int       `db:"issuer_address_number"`
	IssuerAddressComplement   *string    `db:"issuer_address_complement"`
	IssuerAddressStreet       *string    `db:"issuer_address_street"`
	IssuerAddressZipCode      *string    `db:"issuer_address_zip_code"`
	IssuerAddressCity         *string    `db:"issuer_address_city"`
	IssuerAddressState        *string    `db:"issuer_address_state"`
	IssuerAddressCountry      *string    `db:"issuer_address_country"`
	IssuerPhone               *string    `db:"issuer_phone"`
	IssuerEmail               *string    `db:"issuer_email"`
	Number                    string     `db:"number"`
	IssueDate                 *time.Time `db:"issue_date"`
	Subject                   string     `db:"subject"`
	CustomerID                *uuid.UUID `db:"customer_id"`
	CustomerName              string     `db:"customer_name"`
	CustomerEmail             string     `db:"customer_email"`
	CustomerAddressNumber     *int       `db:"customer_address_number"`
	CustomerAddressComplement string     `db:"customer_address_complement"`
	CustomerAddressStreet     string     `db:"customer_address_street"`
	CustomerAddressZipCode    string     `db:"customer_address_zip_code"`
	CustomerAddressCity       string     `db:"customer_address_city"`
	CustomerAddressState      string     `db:"customer_address_state"`
	CustomerAddressCountry    string     `db:"customer_address_country"`
	// DueDate is the quote's validity/expiry date — same column shape as
	// Invoice.DueDate, different meaning ("valid until" vs "payment due by").
	DueDate *time.Time `db:"due_date"`
	// DeliveryDate / PricingDate: see Invoice's.
	DeliveryDate *time.Time `db:"delivery_date"`
	PricingDate  *string    `db:"pricing_date"`
	Status       string     `db:"status"` // "draft", "confirmed", "sent", "accepted", "declined", "expired"
	// No Reference column on the struct any more (removed from the quote): the
	// DB column stays, NOT NULL DEFAULT '', since migrations never drop one.
	// See Invoice's doc comment: Subtotal/TaxAmount/Total is the HT/TVA/TTC
	// breakdown, no Discount/Currency column anymore.
	Subtotal      *float64 `db:"subtotal"`
	TaxAmount     *float64 `db:"tax_amount"`
	Total         *float64 `db:"total"`
	PaymentMethod string   `db:"payment_method"`
	PaymentTerms  string   `db:"payment_terms"`
	LegalNotice   string   `db:"legal_notice"`
}

// QuoteLine mirrors SaleLine exactly, scoped to a Quote instead of an
// Invoice — see SaleLine's doc comment for the snapshot-at-line-creation
// reasoning, which applies here unchanged.
type QuoteLine struct {
	model.BaseModel
	QuoteID     uuid.UUID `db:"quote_id" json:"quote_id"`
	VariantID   uuid.UUID `db:"variant_id" json:"variant_id"`
	VariantName string    `db:"variant_name" json:"variant_name"`
	Quantity    float64   `db:"quantity" json:"quantity"`
	Unit        string    `db:"unit" json:"unit"`
	UnitPrice   float64   `db:"unit_price" json:"unit_price"`
	// UomID: see SaleLine.UomID.
	UomID *uuid.UUID `db:"uom_id" json:"uom_id"`
	// Subtotal/Total: see SaleLine's — computed from the line's quote_line_tax links.
	Subtotal float64 `db:"subtotal" json:"subtotal"`
	Total    float64 `db:"total" json:"total"`
	// PriceListID: see SaleLine.PriceListID.
	PriceListID *uuid.UUID `db:"price_list_id" json:"price_list_id"`
}

// QuoteRecipient / InvoiceRecipient: the extra contacts a quote or invoice
// is emailed to on Send, beside its Customer — many2many junctions riding the
// generic CRUD surface (the form's tags widget writes them, like crm_tag), a
// hand-written unique (document, contact) index in Migrate. Accepting a quote
// copies its recipients onto the invoice.
type QuoteRecipient struct {
	model.BaseModel
	QuoteID   uuid.UUID `db:"quote_id,index" json:"quote_id"`
	ContactID uuid.UUID `db:"contact_id" json:"contact_id"`
}

type InvoiceRecipient struct {
	model.BaseModel
	InvoiceID uuid.UUID `db:"invoice_id,index" json:"invoice_id"`
	ContactID uuid.UUID `db:"contact_id" json:"contact_id"`
}

type saleModule struct{}

// issuerColumns are Invoice/Quote's Issuer* columns, made optional (plain
// string -> *string) once the issuer moved to the company profile.
var issuerColumns = []string{
	"issuer_name", "issuer_address_complement", "issuer_address_street",
	"issuer_address_zip_code", "issuer_address_city", "issuer_address_state",
	"issuer_address_country", "issuer_phone", "issuer_email",
}

func saleTableExists(ctx context.Context, db *orm.DB, name string) (bool, error) {
	var ok bool
	err := db.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, name).Scan(&ok)
	return ok, err
}

// Migrate drops the NOT NULL a pre-existing invoice/quote table kept on its
// Issuer* columns: auto-migration is purely additive and never relaxes a
// constraint (same reasoning as propertymanagement's Migrate). A no-op on a
// fresh database, which creates them nullable already.
//
// A table accounting's legacy-sale migration has renamed away (invoice,
// sale_line, ...) is skipped, not an error: its data now lives in the
// account_* tables and there is nothing left to relax or index. Boot runs
// accounting before sale, and a second Boot in one process may already
// have "ensured" these tables before the rename, so absence is expected.
func (m *saleModule) Migrate(ctx context.Context, db *orm.DB) error {
	for _, table := range []string{"invoice", "quote"} {
		ok, err := saleTableExists(ctx, db, table)
		if err != nil {
			return fmt.Errorf("sale: look for %s: %w", table, err)
		}
		if !ok {
			continue
		}
		for _, col := range issuerColumns {
			// #nosec G201 — table/column names are the constants above.
			if _, err := db.Exec(ctx, fmt.Sprintf("ALTER TABLE %s ALTER COLUMN %s DROP NOT NULL", table, col)); err != nil {
				return fmt.Errorf("sale: drop %s.%s NOT NULL: %w", table, col, err)
			}
		}
	}
	for _, ddl := range []struct{ table, sql string }{
		// The quote/invoice number sequences (sequence.go): one row per
		// tenant, company, kind and year. Never renamed, always created.
		{"", `CREATE TABLE IF NOT EXISTS sale_sequence (
			tenant_id  uuid    NOT NULL,
			company_id uuid    NOT NULL,
			kind       text    NOT NULL,
			year       integer NOT NULL,
			last       integer NOT NULL,
			PRIMARY KEY (tenant_id, company_id, kind, year)
		)`},
		{"quote_recipient", `CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_recipient_unique
			ON quote_recipient (quote_id, contact_id) WHERE deleted_at IS NULL`},
		{"invoice_recipient", `CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_recipient_unique
			ON invoice_recipient (invoice_id, contact_id) WHERE deleted_at IS NULL`},
		{"variant_tax", `CREATE UNIQUE INDEX IF NOT EXISTS idx_variant_tax_unique
			ON variant_tax (variant_id, sale_tax_id) WHERE deleted_at IS NULL`},
		{"quote_line_tax", `CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_line_tax_unique
			ON quote_line_tax (quote_line_id, sale_tax_id) WHERE deleted_at IS NULL`},
		{"product_tax", `CREATE UNIQUE INDEX IF NOT EXISTS idx_product_tax_unique
			ON product_tax (product_id, sale_tax_id) WHERE deleted_at IS NULL`},
		{"price_list_client", `CREATE UNIQUE INDEX IF NOT EXISTS idx_price_list_client_unique
			ON price_list_client (price_list_id, contact_id) WHERE deleted_at IS NULL`},
	} {
		if ddl.table != "" {
			ok, err := saleTableExists(ctx, db, ddl.table)
			if err != nil {
				return fmt.Errorf("sale: look for %s: %w", ddl.table, err)
			}
			if !ok {
				continue
			}
		}
		if _, err := db.Exec(ctx, ddl.sql); err != nil {
			return fmt.Errorf("sale: migrate: %w", err)
		}
	}
	if err := migrateProductTaxRates(ctx, db); err != nil {
		return err
	}
	return migrateLegacyTaxRates(ctx, db)
}

func (m *saleModule) Name() string { return "sale" }

func (m *saleModule) Register() error {
	if err := registerGraphPresets(); err != nil {
		return err
	}
	// Generated PDFs show in the document's chatter.
	reports.RegisterTarget("sale.invoice", reports.Target{Table: "account_move"})
	reports.RegisterTarget("sale.quote", reports.Target{Table: "quote"})
	if err := orm.Register[Invoice](); err != nil {
		return err
	}
	// The list that priced a line, and the lock an accepted quote sets, are
	// the server's to write (#112).
	if err := orm.Register[SaleLine](orm.WithReadOnlyFields("price_list_id", "price_locked")); err != nil {
		return err
	}
	// Rank's column is `INTEGER NOT NULL DEFAULT 0` (boot migration), so a
	// create may omit it and land at DefaultTaxRank.
	if err := orm.Register[SaleTax](orm.WithDefaultedFields("rank")); err != nil {
		return err
	}
	if err := orm.Register[SaleLineTax](); err != nil {
		return err
	}
	if err := orm.Register[Quote](); err != nil {
		return err
	}
	if err := orm.Register[QuoteLine](orm.WithReadOnlyFields("price_list_id", "subtotal", "total")); err != nil {
		return err
	}
	if err := orm.Register[QuoteRecipient](); err != nil {
		return err
	}
	if err := orm.Register[PriceList](); err != nil {
		return err
	}
	if err := orm.Register[PriceListClient](); err != nil {
		return err
	}
	if err := orm.Register[PriceListItem](); err != nil {
		return err
	}
	if err := orm.Register[ProductTax](); err != nil {
		return err
	}
	if err := orm.Register[VariantTax](); err != nil {
		return err
	}
	if err := orm.Register[QuoteLineTax](); err != nil {
		return err
	}
	return orm.Register[InvoiceRecipient]()
}
