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
	for _, table := range []string{"quote"} {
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
		{"variant_tax", `CREATE UNIQUE INDEX IF NOT EXISTS idx_variant_tax_unique
			ON variant_tax (variant_id, sale_tax_id) WHERE deleted_at IS NULL`},
		{"quote_line_tax", `CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_line_tax_unique
			ON quote_line_tax (quote_line_id, sale_tax_id) WHERE deleted_at IS NULL`},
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
	// Legacy tables restored from a pre-accounting dump may lack columns
	// the tax conversions and accounting's migration read; the models
	// that used to add them are gone, so add them here.
	for _, ddl := range []struct{ table, sql string }{
		{"sale_tax", `ALTER TABLE sale_tax ADD COLUMN IF NOT EXISTS "rank" integer NOT NULL DEFAULT 0`},
		{"invoice", `ALTER TABLE invoice ADD COLUMN IF NOT EXISTS delivery_date timestamptz`},
		{"invoice", `ALTER TABLE invoice ADD COLUMN IF NOT EXISTS pricing_date text`},
		{"sale_line", `ALTER TABLE sale_line ADD COLUMN IF NOT EXISTS uom_id uuid`},
		{"sale_line", `ALTER TABLE sale_line ADD COLUMN IF NOT EXISTS price_list_id uuid`},
		{"sale_line", `ALTER TABLE sale_line ADD COLUMN IF NOT EXISTS price_locked boolean`},
	} {
		ok, err := saleTableExists(ctx, db, ddl.table)
		if err != nil {
			return fmt.Errorf("sale: look for %s: %w", ddl.table, err)
		}
		if !ok {
			continue
		}
		if _, err := db.Exec(ctx, ddl.sql); err != nil {
			return fmt.Errorf("sale: legacy column %s: %w", ddl.table, err)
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
	reports.RegisterTarget("sale.quote", reports.Target{Table: "quote"})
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
	if err := orm.Register[VariantTax](); err != nil {
		return err
	}
	if err := orm.Register[QuoteLineTax](); err != nil {
		return err
	}
	return nil
}
