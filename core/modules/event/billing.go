package event

import (
	"context"
	"fmt"
	"strings"

	eerpmail "core/internal/mail"
	"core/modules/accounting"
	"core/modules/sale"
	"core/orm"

	"github.com/google/uuid"
)

// Paid events: an event with a sale product variant invoices each confirmed
// booking (one line: the variant × seats, a session's price overriding the
// unit price) in the booking's own transaction. Without online payment the
// invoice stays "sent" and the booker pays at the event: the confirmation
// says how much, and staff mark it paid from the booking (MarkPaid).

const TemplateConfirmedPayLater = "event.booking_confirmed_pay_later"

func init() {
	eerpmail.RegisterTemplate(eerpmail.TemplateDef{
		Key: TemplateConfirmedPayLater, Label: "Event booking confirmed, to pay at the event",
		Vars: append(append([]string{}, bookingVars...), "amount"),
		Defaults: map[string]eerpmail.Content{
			"en": {Subject: "Booking confirmed: {{event}}", HTML: `<p>Hello {{name}},</p><p>Your booking is confirmed.</p>` +
				`<ul><li>Event: {{event}}</li><li>When: {{when}}</li><li>Seats: {{seats}}</li><li>Where: {{location}}</li></ul>` +
				`<p><strong>Amount due at the event: {{amount}}</strong></p><p><a href="{{cancel_url}}">Cancel this booking</a></p>`},
			"fr": {Subject: "Réservation confirmée : {{event}}", HTML: `<p>Bonjour {{name}},</p><p>Votre réservation est confirmée.</p>` +
				`<ul><li>Événement : {{event}}</li><li>Quand : {{when}}</li><li>Places : {{seats}}</li><li>Où : {{location}}</li></ul>` +
				`<p><strong>Montant à régler sur place : {{amount}}</strong></p><p><a href="{{cancel_url}}">Annuler cette réservation</a></p>`},
		},
	})
}

// charge invoices b when its event is priced, storing the invoice on the
// booking; returns the amount due ("" for a free booking).
func (s *Service) charge(ctx context.Context, tx *orm.Tx, ev Event, b *EventBooking) (string, error) {
	if ev.ProductVariantID == nil {
		return "", nil
	}
	var override *float64
	if b.SessionID != nil {
		if err := tx.QueryRow(ctx, `SELECT price FROM event_session WHERE id = $1`, *b.SessionID).Scan(&override); err != nil {
			return "", err
		}
	}
	price := 0.0
	if override != nil {
		price = *override
	} else {
		p, err := sale.VariantPrice(ctx, tx, ev.TenantID, *ev.ProductVariantID)
		if err != nil {
			return "", fmt.Errorf("event %s: %w", ev.Name, err)
		}
		price = p
	}
	if price <= 0 {
		return "", nil
	}
	// No logged-in user: the workspace's default company's move.
	var companyID uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id FROM company WHERE tenant_id = $1 AND deleted_at IS NULL
		ORDER BY is_default DESC, created_at LIMIT 1`, ev.TenantID).Scan(&companyID); err != nil {
		return "", err
	}
	bookingID := b.ID
	moveID, err := accounting.CreateMove(ctx, tx, accounting.MoveRequest{
		MoveType: "out_invoice", CompanyID: companyID,
		PartnerID: b.ContactID, PartnerName: b.Name, PartnerEmail: b.Email,
		Subject: ev.Name, OriginTable: "event_booking", OriginID: &bookingID, OriginRef: PaymentReference(b.ID),
		Lines: []accounting.MoveRequestLine{{VariantID: *ev.ProductVariantID, Quantity: float64(b.Seats), UnitPrice: override}},
	})
	if err != nil {
		return "", err
	}
	// The charged price (a session's override, else the variant's) is final:
	// lock the lines so posting does not re-price them.
	locked := true
	moveLines, err := orm.MustRepo[accounting.AccountMoveLine](tx).FindAll(ctx,
		orm.Cond("move_id = $1 AND tenant_id = $2", moveID, ev.TenantID))
	if err != nil {
		return "", err
	}
	for _, ml := range moveLines {
		ml.PriceLocked = &locked
		if _, err := orm.MustRepo[accounting.AccountMoveLine](tx).Update(ctx, ml, ml.ID); err != nil {
			return "", err
		}
	}
	if err := accounting.Post(ctx, tx, ev.TenantID, moveID); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `UPDATE event_booking SET invoice_id = $2, updated_at = now() WHERE id = $1`, b.ID, moveID); err != nil {
		return "", err
	}
	b.InvoiceID = &moveID
	currency, err := sale.WorkspaceCurrency(ctx, tx, ev.TenantID)
	if err != nil {
		return "", err
	}
	var total float64
	if err := tx.QueryRow(ctx, `SELECT COALESCE(amount_total, 0) FROM account_move WHERE id = $1`, moveID).Scan(&total); err != nil {
		return "", err
	}
	return strings.TrimSpace(fmt.Sprintf("%.2f %s", total, currency)), nil
}

// releaseInvoice cancels a cancelled booking's unpaid move — never a
// partially-paid or paid one (accounting.Cancel refuses a posted move with
// live payments anyway, and a partial move must keep its payment).
func releaseInvoice(ctx context.Context, tx *orm.Tx, tenant uuid.UUID, invoiceID *uuid.UUID) error {
	if invoiceID == nil {
		return nil
	}
	var state, paymentState string
	err := tx.QueryRow(ctx, `SELECT state, payment_state FROM account_move WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, *invoiceID, tenant).Scan(&state, &paymentState)
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if state == "cancelled" || paymentState != "not_paid" {
		return nil
	}
	return accounting.Cancel(ctx, tx, tenant, *invoiceID)
}

// payMove registers a payment for the move's remaining amount; a move
// already paid is left alone.
func payMove(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID, method string, provider *string) error {
	var state, paymentState string
	var residual float64
	err := tx.QueryRow(ctx, `SELECT state, payment_state, COALESCE(amount_residual, 0) FROM account_move
		WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, moveID, tenant).Scan(&state, &paymentState, &residual)
	if err != nil {
		return err
	}
	if paymentState == "paid" {
		return nil
	}
	if state != "posted" || residual <= 0 {
		return ErrState
	}
	_, err = accounting.RegisterPayment(ctx, tx, tenant, moveID, accounting.Payment{Amount: residual, Method: method, Provider: provider})
	return err
}

// MarkPaid records that a booking's invoice was paid (at the event, say).
// ErrState when the booking has no invoice.
func (s *Service) MarkPaid(ctx context.Context, tenant, id uuid.UUID) error {
	var invoiceID *uuid.UUID
	err := s.db.QueryRow(ctx, `SELECT invoice_id FROM event_booking WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
		id, tenant).Scan(&invoiceID)
	if isNoRows(err) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if invoiceID == nil {
		return ErrState
	}
	return orm.Transact(ctx, s.db, func(tx *orm.Tx) error {
		if err := payMove(ctx, tx, tenant, *invoiceID, "cash", nil); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE event_booking SET paid_at = COALESCE(paid_at, now()), updated_at = now() WHERE id = $1`, id)
		return err
	})
}
