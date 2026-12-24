// Package pos registers the Point of Sale app's tables. Import via core/modules/all.
//
// Tickets, their lines and payments, device events and closures are
// append-only: a trigger refuses any UPDATE or DELETE, so a stored ticket
// can't change even through SQL. Maintenance (tests, a tenant purge) must
// run `SET LOCAL session_replication_role = replica` in its transaction.
package pos

import (
	"context"
	"fmt"
	"reflect"
	"time"

	"core/internal/module"
	"core/orm"
	"core/orm/model"

	// Register() extends warehouse's product table, so warehouse must init (and
	// register) first: Go runs package inits in import order, not depends order.
	_ "core/modules/warehouse"

	"github.com/google/uuid"
)

func init() {
	module.RegisterGoModule(&posModule{})
}

// Market is a point of sale (a shop or stand) with its payment methods and ticket texts.
type Market struct {
	model.BaseModel
	Name       string     `db:"name" json:"name"`
	CompanyID  *uuid.UUID `db:"company_id" json:"company_id"`
	ReaderID   string     `db:"reader_id" json:"reader_id"`
	Header     string     `db:"header" json:"header"`
	Footer     string     `db:"footer" json:"footer"`
	AllowCash  bool       `db:"allow_cash" json:"allow_cash"`
	AllowCard  bool       `db:"allow_card" json:"allow_card"`
	AllowCheck bool       `db:"allow_check" json:"allow_check"`
}

// MarketSecret holds a market's PIN hash (PBKDF2), off the HTTP surface.
type MarketSecret struct {
	model.BaseModel
	MarketID   uuid.UUID `db:"market_id" json:"market_id"`
	Salt       string    `db:"salt" json:"salt"` // base64
	Iterations int       `db:"iterations" json:"iterations"`
	Hash       string    `db:"hash" json:"hash"` // base64
}

// Device is a till: its signing key and the heads of its two hash chains.
type Device struct {
	model.BaseModel
	Code          string `db:"code" json:"code"`
	Name          string `db:"name" json:"name"`
	PublicKey     string `db:"public_key" json:"public_key"` // base64 SPKI
	Genesis       string `db:"genesis" json:"genesis"`
	LastNumber    int64  `db:"last_number" json:"last_number"`
	LastHash      string `db:"last_hash" json:"last_hash"`
	LastEventSeq  int64  `db:"last_event_seq" json:"last_event_seq"`
	LastEventHash string `db:"last_event_hash" json:"last_event_hash"`
	GrandTotal    int64  `db:"grand_total" json:"grand_total"` // cents
	// Set by a refused sync (the ticket number it stopped at and why), cleared by the next accepted one.
	BlockedNumber *int64     `db:"blocked_number" json:"blocked_number"`
	BlockedReason *string    `db:"blocked_reason" json:"blocked_reason"`
	BlockedAt     *time.Time `db:"blocked_at" json:"blocked_at"`
}

// Session is one cash-drawer shift, from opening float to the Z report.
type Session struct {
	model.BaseModel
	MarketID     uuid.UUID  `db:"market_id" json:"market_id"`
	DeviceID     uuid.UUID  `db:"device_id" json:"device_id"`
	OpenedAt     time.Time  `db:"opened_at" json:"opened_at"`
	ClosedAt     *time.Time `db:"closed_at" json:"closed_at"`
	OpeningFloat int64      `db:"opening_float" json:"opening_float"`
	ClosingCount *int64     `db:"closing_count" json:"closing_count"`
	ExpectedCash *int64     `db:"expected_cash" json:"expected_cash"`
	FirstNumber  int64      `db:"first_number" json:"first_number"`
	LastNumber   *int64     `db:"last_number" json:"last_number"`
	TotalTTC     *int64     `db:"total_ttc" json:"total_ttc"`
	Report       string     `db:"report" json:"report"` // Z report JSON
}

// Ticket is a signed, hash-chained sale or cancellation. Amounts are cents.
type Ticket struct {
	model.BaseModel
	DeviceID   uuid.UUID `db:"device_id" json:"device_id"`
	SessionID  uuid.UUID `db:"session_id" json:"session_id"`
	MarketID   uuid.UUID `db:"market_id" json:"market_id"`
	Number     int64     `db:"number" json:"number"`
	Ref        string    `db:"ref" json:"ref"`   // T01-000123
	Kind       string    `db:"kind" json:"kind"` // sale | cancel
	CancelsRef *string   `db:"cancels_ref" json:"cancels_ref"`
	IssuedAt   time.Time `db:"issued_at" json:"issued_at"`
	TotalTTC   int64     `db:"total_ttc" json:"total_ttc"`
	TotalTax   int64     `db:"total_tax" json:"total_tax"`
	Change     int64     `db:"change" json:"change"`
	GrandTotal int64     `db:"grand_total" json:"grand_total"`
	PrevHash   string    `db:"prev_hash" json:"prev_hash"`
	Hash       string    `db:"hash" json:"hash"`
	Signature  string    `db:"signature" json:"signature"`
	Canonical  string    `db:"canonical" json:"canonical"`
	Reprints   int       `db:"reprints" json:"reprints"`
	// Late: issued inside a period already sealed by a closure when it reached the server.
	Late bool `db:"late" json:"late"`
}

// TicketLine is one sold product; RateBP is the tax rate in basis points (20% = 2000).
type TicketLine struct {
	model.BaseModel
	TicketID  uuid.UUID  `db:"ticket_id" json:"ticket_id"`
	ProductID uuid.UUID  `db:"product_id" json:"product_id"`
	VariantID *uuid.UUID `db:"variant_id" json:"variant_id"`
	Name      string     `db:"name" json:"name"`
	Quantity  int64      `db:"quantity" json:"quantity"`
	UnitTTC   int64      `db:"unit_ttc" json:"unit_ttc"`
	TotalTTC  int64      `db:"total_ttc" json:"total_ttc"`
	Tax       int64      `db:"tax" json:"tax"`
	RateBP    int64      `db:"rate_bp" json:"rate_bp"`
}

// TicketPayment is one tender on a ticket (cash, card or check).
type TicketPayment struct {
	model.BaseModel
	TicketID      uuid.UUID  `db:"ticket_id" json:"ticket_id"`
	Method        string     `db:"method" json:"method"` // cash | card | check
	Amount        int64      `db:"amount" json:"amount"`
	CardPaymentID *uuid.UUID `db:"card_payment_id" json:"card_payment_id"`
}

// Event is an entry of the device's own signed journal (second hash chain).
type Event struct {
	model.BaseModel
	DeviceID  uuid.UUID `db:"device_id" json:"device_id"`
	Seq       int64     `db:"seq" json:"seq"`
	Kind      string    `db:"kind" json:"kind"`
	At        time.Time `db:"at" json:"at"`
	Payload   string    `db:"payload" json:"payload"`
	PrevHash  string    `db:"prev_hash" json:"prev_hash"`
	Hash      string    `db:"hash" json:"hash"`
	Signature string    `db:"signature" json:"signature"`
	Canonical string    `db:"canonical" json:"canonical"`
}

// Closure is a sealed monthly or yearly total of a device.
type Closure struct {
	model.BaseModel
	DeviceID   uuid.UUID `db:"device_id" json:"device_id"`
	Kind       string    `db:"kind" json:"kind"`     // month | year
	Period     string    `db:"period" json:"period"` // 2026-11, 2026
	TotalTTC   int64     `db:"total_ttc" json:"total_ttc"`
	TotalTax   int64     `db:"total_tax" json:"total_tax"`
	GrandTotal int64     `db:"grand_total" json:"grand_total"`
	Tickets    int64     `db:"tickets" json:"tickets"`
	Signature  string    `db:"signature" json:"signature"` // HMAC
	Payload    string    `db:"payload" json:"payload"`
}

// CardPayment tracks a card-reader transaction, off the HTTP surface.
type CardPayment struct {
	model.BaseModel
	MarketID   uuid.UUID `db:"market_id" json:"market_id"`
	DeviceID   uuid.UUID `db:"device_id" json:"device_id"`
	Amount     int64     `db:"amount" json:"amount"`
	Currency   string    `db:"currency" json:"currency"`
	ClientTxID string    `db:"client_transaction_id" json:"client_transaction_id"`
	Status     string    `db:"status" json:"status"` // pending | successful | failed | cancelled
	Provider   string    `db:"provider" json:"provider"`
}

// ImmutableTables are append-only: a trigger refuses UPDATE and DELETE on them.
var ImmutableTables = []string{"pos_ticket", "pos_ticket_line", "pos_ticket_payment", "pos_event", "pos_closure"}

type posModule struct{}

func (m *posModule) Name() string { return "pos" }

func (m *posModule) Register() error {
	for _, err := range []error{
		orm.Register[Market](orm.WithTableName("pos_market")),
		orm.Register[MarketSecret](orm.WithTableName("pos_market_secret"), orm.WithExcluded()),
		// A device's key and chain heads only change through the ticket service.
		orm.Register[Device](orm.WithTableName("pos_device"), orm.WithReadOnlyFields("code", "name", "public_key", "genesis",
			"last_number", "last_hash", "last_event_seq", "last_event_hash", "grand_total", "blocked_number", "blocked_reason", "blocked_at")),
		orm.Register[Session](orm.WithTableName("pos_session")),
		orm.Register[Ticket](orm.WithTableName("pos_ticket")),
		orm.Register[TicketLine](orm.WithTableName("pos_ticket_line")),
		orm.Register[TicketPayment](orm.WithTableName("pos_ticket_payment")),
		orm.Register[Event](orm.WithTableName("pos_event")),
		orm.Register[Closure](orm.WithTableName("pos_closure")),
		orm.Register[CardPayment](orm.WithTableName("pos_card_payment"), orm.WithExcluded()),
		orm.ExtendSchema("product", []orm.SchemaField{{Column: "pos_hidden", Nullable: true, Type: reflect.TypeFor[bool]()}}),
	} {
		if err != nil {
			return err
		}
	}
	return nil
}

// Migrate adds the unique indexes struct tags can't express and the
// immutability triggers.
func (m *posModule) Migrate(ctx context.Context, db *orm.DB) error {
	stmts := []string{
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_market_secret ON pos_market_secret (market_id)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_device_code ON pos_device (tenant_id, code)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_ticket_number ON pos_ticket (device_id, number)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_event_seq ON pos_event (device_id, seq)`,
		`CREATE INDEX IF NOT EXISTS ix_pos_ticket_ref ON pos_ticket (tenant_id, ref)`,
		// A sale is cancelled at most once, even by two tills syncing at the same time.
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_ticket_cancels ON pos_ticket (tenant_id, cancels_ref) WHERE kind = 'cancel'`,
		`ALTER TABLE pos_event ADD COLUMN IF NOT EXISTS canonical text NOT NULL DEFAULT ''`,
		`ALTER TABLE pos_device ADD COLUMN IF NOT EXISTS blocked_number bigint`,
		`ALTER TABLE pos_device ADD COLUMN IF NOT EXISTS blocked_reason text`,
		`ALTER TABLE pos_device ADD COLUMN IF NOT EXISTS blocked_at timestamptz`,
		`ALTER TABLE pos_ticket ADD COLUMN IF NOT EXISTS late boolean NOT NULL DEFAULT false`,
		// A card payment settles one ticket payment at most (sync checks it first).
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_ticket_payment_card ON pos_ticket_payment (card_payment_id) WHERE card_payment_id IS NOT NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_closure_period ON pos_closure (device_id, kind, period)`,
		`CREATE OR REPLACE FUNCTION pos_immutable() RETURNS trigger LANGUAGE plpgsql AS $f$
			BEGIN RAISE EXCEPTION 'pos: immutable %', TG_TABLE_NAME; END $f$`,
	}
	for _, t := range ImmutableTables {
		stmts = append(stmts, `DO $$ BEGIN
			IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_`+t+`_immutable' AND tgrelid = '`+t+`'::regclass) THEN
				CREATE TRIGGER trg_`+t+`_immutable BEFORE UPDATE OR DELETE ON `+t+`
					FOR EACH ROW EXECUTE FUNCTION pos_immutable();
			END IF;
		END $$`)
	}
	for _, ddl := range stmts {
		if _, err := db.Exec(ctx, ddl); err != nil {
			return fmt.Errorf("pos: migrate: %w", err)
		}
	}
	return nil
}

// Table names for the typed repositories (Register's WithTableName names them
// for the generic surface only).
func (Session) TableName() string      { return "pos_session" }
func (Closure) TableName() string      { return "pos_closure" }
func (MarketSecret) TableName() string { return "pos_market_secret" }
