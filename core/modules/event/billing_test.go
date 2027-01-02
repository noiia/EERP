package event

import (
	"context"
	"math"
	"strings"
	"testing"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// variant creates a product at price (excl. tax) taxed at rate (a percentage
// tax linked through product_tax), and its variant.
func (f fixture) variant(t *testing.T, price, rate float64) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var product, variant uuid.UUID
	if err := f.db.QueryRow(ctx, `INSERT INTO product (tenant_id, name, description, reference, unit_price)
		VALUES ($1, 'Ticket', '', 'T', $2) RETURNING id`, f.tenant, price).Scan(&product); err != nil {
		t.Fatal(err)
	}
	if rate > 0 {
		if _, err := f.db.Exec(ctx, `WITH t AS (INSERT INTO account_tax (tenant_id, name, kind, rate, amount)
			VALUES ($1, 'VAT', 'percentage', $3, 0) RETURNING id)
			INSERT INTO account_product_tax (tenant_id, product_id, tax_id) SELECT $1, $2, id FROM t`, f.tenant, product, rate); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.db.QueryRow(ctx, `INSERT INTO product_variant (tenant_id, product_id, name) VALUES ($1, $2, 'Ticket') RETURNING id`,
		f.tenant, product).Scan(&variant); err != nil {
		t.Fatal(err)
	}
	return variant
}

func invoiceOf(t *testing.T, f fixture, bookingID uuid.UUID) (id *uuid.UUID, total float64, status string) {
	t.Helper()
	ctx := context.Background()
	if err := f.db.QueryRow(ctx, `SELECT invoice_id FROM event_booking WHERE id = $1`, bookingID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if id != nil {
		var paymentState string
		if err := f.db.QueryRow(ctx, `SELECT amount_total, state, payment_state FROM account_move WHERE id = $1`, *id).Scan(&total, &status, &paymentState); err != nil {
			t.Fatal(err)
		}
		if paymentState == "paid" {
			status = "paid"
		}
	}
	return id, total, status
}

func TestBooking_Invoicing(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	v := f.variant(t, 20, 0.2)
	ev := f.event(t, Event{Name: "Pottery", Kind: KindSessions, ProductVariantID: &v})
	s := f.session(t, ev, 10, time.Now().Add(48*time.Hour))
	b, err := f.svc.Book(ctx, f.tenant, BookRequest{EventID: ev.ID, SessionID: &s.ID, Seats: 2, Email: "pay@x.io", Name: "Payer"})
	if err != nil {
		t.Fatal(err)
	}
	id, total, status := invoiceOf(t, f, b.ID)
	if id == nil || math.Abs(total-48) > 1e-9 || status != "posted" {
		t.Fatalf("invoice = %v total %v status %q, want 2 × 20 + 20%% tax = 48, posted", id, total, status)
	}
	var html string
	_ = f.db.QueryRow(ctx, `SELECT body_html FROM mail_outbox WHERE to_address = 'pay@x.io'`).Scan(&html)
	if !strings.Contains(html, "48.00") {
		t.Errorf("confirmation lacks the amount due: %s", html)
	}

	// A session price overrides the variant's unit price.
	price := 10.0
	if _, err := f.db.Exec(ctx, `UPDATE event_session SET price = $2 WHERE id = $1`, s.ID, price); err != nil {
		t.Fatal(err)
	}
	b2, _ := f.svc.Book(ctx, f.tenant, BookRequest{EventID: ev.ID, SessionID: &s.ID, Seats: 2, Email: "p2@x.io", Name: "P2"})
	if _, total, _ := invoiceOf(t, f, b2.ID); math.Abs(total-24) > 1e-9 {
		t.Errorf("session-priced invoice total = %v, want 24", total)
	}

	// Marked paid, then cancelled: the paid invoice stays paid.
	if err := f.svc.MarkPaid(ctx, f.tenant, b.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.svc.CancelByID(ctx, f.tenant, b.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, status := invoiceOf(t, f, b.ID); status != "paid" {
		t.Errorf("paid invoice after cancel = %q, want paid", status)
	}
	// Unpaid and cancelled: the invoice is cancelled too.
	if err := f.svc.CancelByID(ctx, f.tenant, b2.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, status := invoiceOf(t, f, b2.ID); status != "cancelled" {
		t.Errorf("unpaid invoice after cancel = %q, want cancelled", status)
	}

	free := f.event(t, Event{Name: "Free", Kind: KindSessions})
	fs := f.session(t, free, 10, time.Now().Add(48*time.Hour))
	fb, _ := f.svc.Book(ctx, f.tenant, BookRequest{EventID: free.ID, SessionID: &fs.ID, Seats: 1, Email: "free@x.io", Name: "F"})
	if id, _, _ := invoiceOf(t, f, fb.ID); id != nil {
		t.Errorf("a free event's booking got invoice %v", id)
	}
	if err := f.svc.MarkPaid(ctx, f.tenant, fb.ID); err != ErrState { //nolint:errorlint
		t.Errorf("mark paid without an invoice: %v, want ErrState", err)
	}
}

// releaseInvoice must skip any move that is not not_paid: a partially-paid
// booking's move carries a live payment, so attempting Cancel would fail
// (and a partial move with no payment row would be cancelled outright).
func TestReleaseInvoice_SkipsPartiallyPaid(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	t.Cleanup(func() {
		_, _ = f.db.Exec(ctx, `DELETE FROM account_payment WHERE tenant_id = $1`, f.tenant)
		_, _ = f.db.Exec(ctx, `DELETE FROM account_move WHERE tenant_id = $1`, f.tenant)
	})
	var companyID uuid.UUID
	if err := f.db.QueryRow(ctx, `SELECT id FROM company WHERE tenant_id = $1`, f.tenant).Scan(&companyID); err != nil {
		t.Fatal(err)
	}
	partial := uuid.New()
	if _, err := f.db.Exec(ctx, `INSERT INTO account_move (id, tenant_id, move_type, company_id, state, payment_state, amount_total, amount_paid, amount_residual)
		VALUES ($1, $2, 'out_invoice', $3, 'posted', 'partial', 48, 24, 24)`, partial, f.tenant, companyID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(ctx, `INSERT INTO account_payment (id, tenant_id, move_id, company_id, amount, method)
		VALUES ($1, $2, $3, $4, 24, 'cash')`, uuid.New(), f.tenant, partial, companyID); err != nil {
		t.Fatal(err)
	}
	unpaid := uuid.New()
	if _, err := f.db.Exec(ctx, `INSERT INTO account_move (id, tenant_id, move_type, company_id, state, payment_state, amount_total, amount_paid, amount_residual)
		VALUES ($1, $2, 'out_invoice', $3, 'posted', 'not_paid', 48, 0, 48)`, unpaid, f.tenant, companyID); err != nil {
		t.Fatal(err)
	}
	if err := orm.Transact(ctx, f.db, func(tx *orm.Tx) error {
		return releaseInvoice(ctx, tx, f.tenant, &partial)
	}); err != nil {
		t.Fatalf("releaseInvoice on partially-paid move: %v", err)
	}
	var state string
	if err := f.db.QueryRow(ctx, `SELECT state FROM account_move WHERE id = $1`, partial).Scan(&state); err != nil || state != "posted" {
		t.Errorf("partially-paid move state = %q err=%v, want posted", state, err)
	}
	// Control: an unpaid move is still released.
	if err := orm.Transact(ctx, f.db, func(tx *orm.Tx) error {
		return releaseInvoice(ctx, tx, f.tenant, &unpaid)
	}); err != nil {
		t.Fatalf("releaseInvoice on unpaid move: %v", err)
	}
	if err := f.db.QueryRow(ctx, `SELECT state FROM account_move WHERE id = $1`, unpaid).Scan(&state); err != nil || state != "cancelled" {
		t.Errorf("unpaid move state = %q err=%v, want cancelled", state, err)
	}
}
