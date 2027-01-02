package accounting

import (
	"context"
	"fmt"
	"time"

	"core/internal/module"
	"core/internal/reports"
	"core/internal/settings"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

func init() {
	module.RegisterGoModule(&accountingModule{})
}

// AccountMove is one billing document: a customer invoice or credit note
// (out_invoice / out_refund) or a vendor bill or credit note (in_invoice /
// in_refund). The table name derives from the struct name: "account_move".
// Partner* fields are snapshots captured at document time, so a move keeps
// reading correctly even if the linked contact is later renamed or moved.
// Amount* fields are server-computed rollups over AccountMoveLine rows, and
// Number is minted only at post (drafts carry no number).
type AccountMove struct {
	model.BaseModel
	MoveType string `db:"move_type" json:"move_type"`
	// CompanyID is server-owned: the caller's active company, never the body.
	CompanyID uuid.UUID `db:"company_id,index" json:"company_id"`
	// Number is the human-facing reference (e.g. "INV-2026-0001"), empty
	// while draft and set at post.
	Number       string     `db:"number" json:"number"`
	State        string     `db:"state" json:"state"` // "draft", "posted", "cancelled"
	IsSent       *bool      `db:"is_sent" json:"is_sent"`
	PaymentState string     `db:"payment_state" json:"payment_state"` // "not_paid", "partial", "paid"
	PartnerID    *uuid.UUID `db:"partner_id" json:"partner_id"`
	PartnerName  string     `db:"partner_name" json:"partner_name"`
	PartnerEmail string     `db:"partner_email" json:"partner_email"`
	// PartnerAddress* is the type: 'address' composite field's 7 sibling
	// columns, prefixed to match the frontend field name 'partner_address'.
	PartnerAddressNumber     *int       `db:"partner_address_number" json:"partner_address_number"`
	PartnerAddressComplement string     `db:"partner_address_complement" json:"partner_address_complement"`
	PartnerAddressStreet     string     `db:"partner_address_street" json:"partner_address_street"`
	PartnerAddressZipCode    string     `db:"partner_address_zip_code" json:"partner_address_zip_code"`
	PartnerAddressCity       string     `db:"partner_address_city" json:"partner_address_city"`
	PartnerAddressState      string     `db:"partner_address_state" json:"partner_address_state"`
	PartnerAddressCountry    string     `db:"partner_address_country" json:"partner_address_country"`
	IssueDate                *time.Time `db:"issue_date" json:"issue_date"`
	DueDate                  *time.Time `db:"due_date" json:"due_date"`
	DeliveryDate             *time.Time `db:"delivery_date" json:"delivery_date"`
	PricingDate              *string    `db:"pricing_date" json:"pricing_date"`
	Subject                  string     `db:"subject" json:"subject"`
	Reference                string     `db:"reference" json:"reference"`
	VendorReference          string     `db:"vendor_reference" json:"vendor_reference"`
	// Origin* identifies the document this move came from (quote,
	// purchase_order, event_booking).
	OriginTable string     `db:"origin_table" json:"origin_table"`
	OriginID    *uuid.UUID `db:"origin_id" json:"origin_id"`
	OriginRef   string     `db:"origin_ref" json:"origin_ref"`
	// ReversedMoveID links a credit note to the document it reverses.
	ReversedMoveID *uuid.UUID `db:"reversed_move_id" json:"reversed_move_id"`
	AmountUntaxed  *float64   `db:"amount_untaxed" json:"amount_untaxed"`
	AmountTax      *float64   `db:"amount_tax" json:"amount_tax"`
	AmountTotal    *float64   `db:"amount_total" json:"amount_total"`
	AmountPaid     *float64   `db:"amount_paid" json:"amount_paid"`
	AmountResidual *float64   `db:"amount_residual" json:"amount_residual"`
	PaymentMethod  string     `db:"payment_method" json:"payment_method"`
	PaymentTerms   string     `db:"payment_terms" json:"payment_terms"`
	LegalNotice    string     `db:"legal_notice" json:"legal_notice"`
	Logo           *bool      `db:"logo" json:"logo"`
	// Issuer* is an optional per-document override of the seller's
	// letterhead block; pointers, so a create may omit them.
	IssuerName *string `db:"issuer_name" json:"issuer_name"`
	// IssuerAddress* mirrors PartnerAddress*'s 7-column composite shape.
	IssuerAddressNumber     *int    `db:"issuer_address_number" json:"issuer_address_number"`
	IssuerAddressComplement *string `db:"issuer_address_complement" json:"issuer_address_complement"`
	IssuerAddressStreet     *string `db:"issuer_address_street" json:"issuer_address_street"`
	IssuerAddressZipCode    *string `db:"issuer_address_zip_code" json:"issuer_address_zip_code"`
	IssuerAddressCity       *string `db:"issuer_address_city" json:"issuer_address_city"`
	IssuerAddressState      *string `db:"issuer_address_state" json:"issuer_address_state"`
	IssuerAddressCountry    *string `db:"issuer_address_country" json:"issuer_address_country"`
	IssuerPhone             *string `db:"issuer_phone" json:"issuer_phone"`
	IssuerEmail             *string `db:"issuer_email" json:"issuer_email"`
}

// AccountMoveLine is one row of a move's item table. VariantID strikes the
// line against a specific warehouse.ProductVariant; Name, Unit and UnitPrice
// are snapshots copied from the variant/product at line-creation time, so a
// line keeps reading correctly even if the product's price changes later.
// Subtotal/Total are computed server-side from the line's tax links.
type AccountMoveLine struct {
	model.BaseModel
	MoveID    uuid.UUID  `db:"move_id,index" json:"move_id"`
	VariantID uuid.UUID  `db:"variant_id" json:"variant_id"`
	Name      string     `db:"name" json:"name"`
	Quantity  float64    `db:"quantity" json:"quantity"`
	UomID     *uuid.UUID `db:"uom_id" json:"uom_id"`
	Unit      string     `db:"unit" json:"unit"`
	UnitPrice float64    `db:"unit_price" json:"unit_price"`
	// TaxRate is a legacy percentage kept for copied rows; live computation
	// goes through AccountMoveLineTax links.
	TaxRate     float64    `db:"tax_rate" json:"tax_rate"`
	Subtotal    float64    `db:"subtotal" json:"subtotal"`
	Total       float64    `db:"total" json:"total"`
	PriceListID *uuid.UUID `db:"price_list_id" json:"price_list_id"`
	PriceLocked *bool      `db:"price_locked" json:"price_locked"`
}

// AccountMoveLineTax is the many2many junction behind a line's tax links —
// one row per (line, tax) link.
type AccountMoveLineTax struct {
	model.BaseModel
	MoveLineID uuid.UUID `db:"move_line_id,index" json:"move_line_id"`
	TaxID      uuid.UUID `db:"tax_id" json:"tax_id"`
}

// AccountMoveRecipient is one extra contact a move is emailed to on Send,
// beside its partner.
type AccountMoveRecipient struct {
	model.BaseModel
	MoveID    uuid.UUID `db:"move_id,index" json:"move_id"`
	ContactID uuid.UUID `db:"contact_id" json:"contact_id"`
}

// AccountTax is one reusable tax definition — a percentage (0..1 ratio) or
// a fixed flat amount, picked by Kind. TypeTaxUse selects whether it is a
// customer ("sale") or vendor ("purchase") tax.
type AccountTax struct {
	model.BaseModel
	Name       string  `db:"name" json:"name"`
	Kind       string  `db:"kind" json:"kind"` // "percentage" or "fixed"
	Rate       float64 `db:"rate" json:"rate"`
	Amount     float64 `db:"amount" json:"amount"`
	TypeTaxUse string  `db:"type_tax_use" json:"type_tax_use"` // "sale" or "purchase"
	// Rank orders the tax cascade: lower ranks are computed first, each rank
	// on the base plus the taxes of the previous ranks. Default 0.
	Rank int `db:"rank" json:"rank"`
}

// AccountProductTax links a product to its customer taxes (out_* moves).
type AccountProductTax struct {
	model.BaseModel
	ProductID uuid.UUID `db:"product_id" json:"product_id"`
	TaxID     uuid.UUID `db:"tax_id" json:"tax_id"`
}

// AccountProductSupplierTax links a product to its vendor taxes (in_* moves).
type AccountProductSupplierTax struct {
	model.BaseModel
	ProductID uuid.UUID `db:"product_id" json:"product_id"`
	TaxID     uuid.UUID `db:"tax_id" json:"tax_id"`
}

// AccountPayment is one payment recorded against a posted move.
type AccountPayment struct {
	model.BaseModel
	MoveID    uuid.UUID  `db:"move_id,index" json:"move_id"`
	CompanyID uuid.UUID  `db:"company_id,index" json:"company_id"`
	Date      *time.Time `db:"date" json:"date"`
	Amount    float64    `db:"amount" json:"amount"`
	Method    string     `db:"method" json:"method"` // "cash", "card", "transfer", "cheque", "online"
	Reference string     `db:"reference" json:"reference"`
	// Provider is nullable, e.g. "payment_stripe".
	Provider *string `db:"provider" json:"provider"`
}

// AccountSequence is the yearly numbering counter for one (tenant, company,
// kind, year). No BaseModel: it has its own composite primary key and is
// hand-managed (registered WithExcluded, no HTTP surface).
type AccountSequence struct {
	TenantID  uuid.UUID `db:"tenant_id"`
	CompanyID uuid.UUID `db:"company_id"`
	Kind      string    `db:"kind"`
	Year      int       `db:"year"`
	Last      int       `db:"last"`
}

type accountingModule struct{}

func (m *accountingModule) Name() string { return "accounting" }

func (m *accountingModule) Register() error {
	if err := settings.RegisterGraphPreset("account_move", accountMoveGraphPreset); err != nil {
		return err
	}
	// Generated PDFs show in the migrated move's chatter (ids preserved).
	reports.RegisterTarget("accounting.invoice", reports.Target{Table: "account_move"})
	// Number, State, IsSent, PaymentState and the Amount* rollups are
	// server-owned — clients never write them; their DB defaults (Migrate)
	// cover the values ValidateRequest drops. MoveType and CompanyID are
	// NOT read-only: InitializeOnCreate/GuardOnUpdate own them and the
	// generic handler must be able to insert/restore them.
	if err := orm.Register[AccountMove](orm.WithReadOnlyFields(
		"number", "state", "is_sent", "payment_state",
		"amount_untaxed", "amount_tax", "amount_total", "amount_paid", "amount_residual",
	)); err != nil {
		return err
	}
	if err := orm.Register[AccountMoveLine](orm.WithReadOnlyFields("price_list_id", "price_locked", "subtotal", "total")); err != nil {
		return err
	}
	if err := orm.Register[AccountMoveLineTax](); err != nil {
		return err
	}
	if err := orm.Register[AccountMoveRecipient](); err != nil {
		return err
	}
	// Rank's column is `INTEGER NOT NULL DEFAULT 0` (boot migration) and
	// type_tax_use defaults to 'sale', so a create may omit both.
	if err := orm.Register[AccountTax](orm.WithDefaultedFields("rank", "type_tax_use")); err != nil {
		return err
	}
	if err := orm.Register[AccountProductTax](); err != nil {
		return err
	}
	if err := orm.Register[AccountProductSupplierTax](); err != nil {
		return err
	}
	if err := orm.Register[AccountPayment](); err != nil {
		return err
	}
	return orm.Register[AccountSequence](orm.WithExcluded())
}

// Migrate adds the DDL the auto-migration cannot derive: the sequence
// table's unique index backing the ON CONFLICT upsert, the live-pair
// unique indexes, and the column defaults auto-migration creates without.
//
// Boot runs ensureTable/ensureColumns before Migrate, so on a fresh
// database account_sequence is already created with an `id` primary key
// and the CREATE TABLE below is a no-op; the unique index is what
// constrains (tenant_id, company_id, kind, year) there.
func (m *accountingModule) Migrate(ctx context.Context, db *orm.DB) error {
	for _, ddl := range []string{
		`CREATE TABLE IF NOT EXISTS account_sequence (
			tenant_id  uuid    NOT NULL,
			company_id uuid    NOT NULL,
			kind       text    NOT NULL,
			year       integer NOT NULL,
			last       integer NOT NULL,
			PRIMARY KEY (tenant_id, company_id, kind, year)
		)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_account_sequence_unique
			ON account_sequence (tenant_id, company_id, kind, year)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_account_move_recipient_unique
			ON account_move_recipient (move_id, contact_id) WHERE deleted_at IS NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_account_product_tax_unique
			ON account_product_tax (product_id, tax_id) WHERE deleted_at IS NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_account_product_supplier_tax_unique
			ON account_product_supplier_tax (product_id, tax_id) WHERE deleted_at IS NULL`,
		// Auto-migration creates these columns without defaults; the
		// statements are no-op-safe on repeat.
		`ALTER TABLE account_tax ALTER COLUMN rank SET DEFAULT 0`,
		`ALTER TABLE account_tax ALTER COLUMN type_tax_use SET DEFAULT 'sale'`,
		// Read-only move columns dropped by ValidateRequest get their
		// draft-start values from the DB on a generic create.
		`ALTER TABLE account_move ALTER COLUMN state SET DEFAULT 'draft'`,
		`ALTER TABLE account_move ALTER COLUMN payment_state SET DEFAULT 'not_paid'`,
		`ALTER TABLE account_move ALTER COLUMN number SET DEFAULT ''`,
		`ALTER TABLE account_move ALTER COLUMN is_sent SET DEFAULT false`,
		`ALTER TABLE account_move ALTER COLUMN amount_untaxed SET DEFAULT 0`,
		`ALTER TABLE account_move ALTER COLUMN amount_tax SET DEFAULT 0`,
		`ALTER TABLE account_move ALTER COLUMN amount_total SET DEFAULT 0`,
		`ALTER TABLE account_move ALTER COLUMN amount_paid SET DEFAULT 0`,
		`ALTER TABLE account_move ALTER COLUMN amount_residual SET DEFAULT 0`,
	} {
		if _, err := db.Exec(ctx, ddl); err != nil {
			return fmt.Errorf("accounting: migrate: %w", err)
		}
	}
	if err := MigrateLegacySale(ctx, db); err != nil {
		return fmt.Errorf("accounting: migrate legacy sale: %w", err)
	}
	return seedGraphPresets(ctx, db)
}
