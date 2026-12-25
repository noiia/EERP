package pos

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"sort"
	"time"

	"core/internal/auth"
	"core/internal/common"
	"core/internal/httperr"
	"core/internal/notify"
	"core/internal/payment"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

func init() {
	notify.RegisterCategory(notify.Category{Key: "pos", Label: "Point of Sale"})
}

// ErrChain marks a ticket or event that breaks its device's chain (continuity,
// hash, signature or arithmetic). A batch holding one is refused whole.
var ErrChain = errors.New("pos: chain error")

// Notifier tells the pos category's audience about a device newly blocked by
// a refused batch, and about a ticket stored late into a sealed period; nil logs only.
type Notifier interface {
	ChainError(ctx context.Context, tenant uuid.UUID, device string, detail string)
	LateTicket(ctx context.Context, tenant uuid.UUID, device, period string)
}

func (h *Handler) SetNotifier(n Notifier) { h.notifier = n }

// maxSafe is JavaScript's Number.MAX_SAFE_INTEGER: the till can't represent more.
const maxSafe = 1<<53 - 1

func chainf(format string, a ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrChain}, a...)...)
}

func safe(vs ...int64) bool {
	for _, v := range vs {
		if v > maxSafe || v < -maxSafe {
			return false
		}
	}
	return true
}

// sum adds safe integers, refusing a total the till couldn't hold.
func sum(vs ...int64) (int64, bool) {
	var s int64
	for _, v := range vs {
		s += v // |s|, |v| <= 2^53: no int64 overflow
		if !safe(v, s) {
			return 0, false
		}
	}
	return s, true
}

func verifySealed(dev Device, canonical []byte, prev, hash, sig string) error {
	if want := ChainHash(canonical, prev); hash != want {
		return chainf("hash %s, expected %s", hash, want)
	}
	if err := VerifySignature(dev.PublicKey, hash, sig); err != nil {
		return chainf("%v", err)
	}
	return nil
}

func parseUUIDs(ss ...string) error {
	for _, s := range ss {
		if _, err := uuid.Parse(s); err != nil {
			return chainf("%q is not a uuid", s)
		}
	}
	return nil
}

// VerifyTicket checks t is the device's next ticket: continuity, hash,
// signature and arithmetic. Session, market and cancelled-sale checks need the
// database and live in the sync handler.
func VerifyTicket(dev Device, t WireTicket) error {
	if t.DeviceCode != dev.Code {
		return chainf("device code %q, expected %q", t.DeviceCode, dev.Code)
	}
	if t.Number != dev.LastNumber+1 {
		return chainf("number %d, expected %d", t.Number, dev.LastNumber+1)
	}
	if t.PrevHash != dev.LastHash {
		return chainf("prev_hash does not match the device head")
	}
	switch {
	case t.Kind == "sale" && t.CancelsRef == nil, t.Kind == "cancel" && t.CancelsRef != nil:
	default:
		return chainf("kind %q with cancels_ref %v", t.Kind, t.CancelsRef != nil)
	}
	if _, err := time.Parse(time.RFC3339, t.IssuedAt); err != nil {
		return chainf("issued_at is not RFC 3339")
	}
	if err := parseUUIDs(t.SessionID, t.MarketID); err != nil {
		return err
	}
	if !safe(t.Number, t.TotalTTC, t.TotalTax, t.Change, t.GrandTotal) {
		return chainf("an amount is beyond 2^53")
	}
	if err := verifySealed(dev, CanonicalTicket(t), t.PrevHash, t.Hash, t.Signature); err != nil {
		return err
	}

	totals, taxes := []int64{}, []int64{}
	for _, l := range t.Lines {
		// With every sale line >= 0 and the sum check below, a sale's total_ttc is >= 0 too.
		if t.Kind == "sale" && (l.Quantity <= 0 || l.UnitTTC < 0) {
			return chainf("sale line quantity %d, unit %d: only a cancel may be negative", l.Quantity, l.UnitTTC)
		}
		if !safe(l.Quantity, l.UnitTTC, l.TotalTTC, l.Tax, l.RateBP) {
			return chainf("a line amount is beyond 2^53")
		}
		if err := parseUUIDs(l.ProductID); err != nil {
			return err
		}
		if l.VariantID != nil {
			if err := parseUUIDs(*l.VariantID); err != nil {
				return err
			}
		}
		if new(big.Int).Mul(big.NewInt(l.Quantity), big.NewInt(l.UnitTTC)).Cmp(big.NewInt(l.TotalTTC)) != 0 {
			return chainf("line total %d is not %d x %d", l.TotalTTC, l.Quantity, l.UnitTTC)
		}
		totals, taxes = append(totals, l.TotalTTC), append(taxes, l.Tax)
	}
	if s, ok := sum(totals...); !ok || s != t.TotalTTC {
		return chainf("lines add up to %d, not total_ttc %d", s, t.TotalTTC)
	}
	if s, ok := sum(taxes...); !ok || s != t.TotalTax {
		return chainf("line taxes add up to %d, not total_tax %d", s, t.TotalTax)
	}

	paid, cash := []int64{}, []int64{}
	for _, p := range t.Payments {
		if !safe(p.Amount) {
			return chainf("a payment is beyond 2^53")
		}
		switch p.Method {
		case "cash":
			cash = append(cash, p.Amount)
		case "card", "check":
		default:
			return chainf("payment method %q", p.Method)
		}
		if p.CardPaymentID != nil {
			if p.Method != "card" {
				return chainf("card_payment_id on a %s payment", p.Method)
			}
			if err := parseUUIDs(*p.CardPaymentID); err != nil {
				return err
			}
		}
		paid = append(paid, p.Amount)
	}
	p, ok := sum(paid...)
	if !ok || p-t.Change != t.TotalTTC {
		return chainf("payments %d minus change %d is not total_ttc %d", p, t.Change, t.TotalTTC)
	}
	c, _ := sum(cash...)
	if t.Change < 0 || (t.Change > 0 && t.Change > c) {
		return chainf("change %d with %d paid in cash", t.Change, c)
	}
	if g, ok := sum(dev.GrandTotal, t.TotalTTC); !ok || g != t.GrandTotal {
		return chainf("grand_total %d, expected %d", t.GrandTotal, g)
	}
	return nil
}

// VerifyEvent checks e is the device's next journal entry.
func VerifyEvent(dev Device, e WireEvent) error {
	if e.DeviceCode != dev.Code {
		return chainf("device code %q, expected %q", e.DeviceCode, dev.Code)
	}
	if e.Seq != dev.LastEventSeq+1 {
		return chainf("seq %d, expected %d", e.Seq, dev.LastEventSeq+1)
	}
	if e.PrevHash != dev.LastEventHash {
		return chainf("prev_hash does not match the device head")
	}
	if _, err := time.Parse(time.RFC3339, e.At); err != nil {
		return chainf("at is not RFC 3339")
	}
	return verifySealed(dev, CanonicalEvent(e), e.PrevHash, e.Hash, e.Signature)
}

type syncSession struct {
	ID           uuid.UUID `json:"id"`
	MarketID     uuid.UUID `json:"market_id"`
	OpenedAt     time.Time `json:"opened_at"`
	OpeningFloat int64     `json:"opening_float"`
}

// batchError locates a chain error in the batch: key is "number", "seq" or "session".
type batchError struct {
	err error
	key string
	at  any
}

func (e *batchError) Error() string { return e.err.Error() }
func (e *batchError) Unwrap() error { return e.err }

// Sync verifies and stores a till's offline batch in one transaction, or
// refuses it whole. Stored rows are never edited: a resent ticket is a no-op
// when its hash matches what's stored, a chain error otherwise.
// errDeviceUnknown: the till's device isn't in this database (another tenant's, or the database was
// recreated or restored after it registered). Its own code lets the till tell it from a missing route.
var errDeviceUnknown = errors.New("pos: device unknown")

func (h *Handler) Sync(c *echo.Context) error {
	var req struct {
		DeviceID uuid.UUID     `json:"device_id"`
		Sessions []syncSession `json:"sessions"`
		Events   []WireEvent   `json:"events"`
		Tickets  []WireTicket  `json:"tickets"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	var dev Device
	var late []string // sealed periods that got their first late ticket in this batch
	err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		late = nil
		if err := tx.QueryRow(ctx, `SELECT id, code, public_key, last_number, last_hash, last_event_seq, last_event_hash, grand_total
			FROM pos_device WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL FOR UPDATE`, req.DeviceID, id.TenantID).
			Scan(&dev.ID, &dev.Code, &dev.PublicKey, &dev.LastNumber, &dev.LastHash, &dev.LastEventSeq, &dev.LastEventHash, &dev.GrandTotal); err != nil {
			if errors.Is(err, orm.ErrNotFound) {
				return errDeviceUnknown
			}
			return err
		}
		for _, s := range req.Sessions {
			if err := storeSession(ctx, tx, id.TenantID, dev.ID, s); err != nil {
				return &batchError{err, "session", s.ID.String()}
			}
		}
		sort.SliceStable(req.Events, func(i, j int) bool { return req.Events[i].Seq < req.Events[j].Seq })
		for _, e := range req.Events {
			if err := storeEvent(ctx, tx, id.TenantID, &dev, e); err != nil {
				return &batchError{err, "seq", e.Seq}
			}
		}
		sort.SliceStable(req.Tickets, func(i, j int) bool { return req.Tickets[i].Number < req.Tickets[j].Number })
		for _, t := range req.Tickets {
			var period string
			if err := storeTicket(ctx, tx, id.TenantID, &dev, t, &period); err != nil {
				return &batchError{err, "number", t.Number}
			}
			if period != "" {
				late = append(late, period)
			}
		}
		_, err := tx.Exec(ctx, `UPDATE pos_device SET last_number=$2, last_hash=$3, last_event_seq=$4, last_event_hash=$5, grand_total=$6,
				blocked_number=NULL, blocked_reason=NULL, blocked_at=NULL, updated_at=now()
			WHERE id=$1`, dev.ID, dev.LastNumber, dev.LastHash, dev.LastEventSeq, dev.LastEventHash, dev.GrandTotal)
		return err
	})
	if errors.Is(err, errDeviceUnknown) {
		return httperr.Write(c, http.StatusNotFound, "DEVICE_UNKNOWN", "This device is not registered in this database.")
	}
	if errors.Is(err, ErrChain) {
		detail := err.Error()
		if l := common.Logger; l != nil {
			l.Warn("pos: sync refused", zap.String("tenant", id.TenantID.String()), zap.String("device", dev.Code), zap.String("detail", detail))
		}
		body := map[string]any{"code": "CHAIN_ERROR", "message": detail}
		blocked := dev.LastNumber + 1 // sessions and events never move the ticket head
		var be *batchError
		if errors.As(err, &be) {
			body[be.key] = be.at
			if n, ok := be.at.(int64); ok && be.key == "number" {
				blocked = n
			}
		}
		// The batch rolled back; the till retries every 30 s, so record and announce a block once.
		tag, uerr := h.db.Exec(ctx, `UPDATE pos_device SET blocked_number=$2, blocked_reason=$3, blocked_at=now()
			WHERE id=$1 AND tenant_id=$4 AND blocked_number IS DISTINCT FROM $2`, dev.ID, blocked, detail, id.TenantID)
		if uerr != nil {
			if l := common.Logger; l != nil {
				l.Warn("pos: record sync refusal", zap.Error(uerr))
			}
		} else if tag.RowsAffected() > 0 && h.notifier != nil {
			h.notifier.ChainError(ctx, id.TenantID, dev.Code, detail)
		}
		return c.JSON(http.StatusConflict, map[string]any{"error": body})
	}
	if err != nil {
		return err
	}
	if h.notifier != nil {
		for _, p := range late {
			h.notifier.LateTicket(ctx, id.TenantID, dev.Code, p)
		}
	}
	return c.JSON(http.StatusOK, map[string]any{"last_number": dev.LastNumber, "last_event_seq": dev.LastEventSeq})
}

func storeSession(ctx context.Context, tx *orm.Tx, tenant, device uuid.UUID, s syncSession) error {
	if !safe(s.OpeningFloat) || s.OpeningFloat < 0 {
		return chainf("session %s: opening_float %d is out of range", s.ID, s.OpeningFloat)
	}
	if s.OpenedAt.IsZero() {
		return chainf("session %s: opened_at is missing", s.ID)
	}
	var ok bool
	// A market deleted after the session opened still takes its tickets.
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pos_market WHERE id=$1 AND tenant_id=$2)`, s.MarketID, tenant).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return chainf("session %s: unknown market %s", s.ID, s.MarketID)
	}
	if _, err := orm.MustRepo[Session](tx).Upsert(ctx, Session{BaseModel: model.BaseModel{ID: s.ID, TenantID: tenant},
		MarketID: s.MarketID, DeviceID: device, OpenedAt: s.OpenedAt, OpeningFloat: s.OpeningFloat}, []string{"id"}, ""); err != nil {
		return err
	}
	var dev, market uuid.UUID
	err := tx.QueryRow(ctx, `SELECT device_id, market_id FROM pos_session WHERE id=$1 AND tenant_id=$2`, s.ID, tenant).Scan(&dev, &market)
	if errors.Is(err, orm.ErrNotFound) || (err == nil && (dev != device || market != s.MarketID)) {
		return chainf("session %s belongs to another device or market", s.ID)
	}
	return err
}

// stored compares a resent row with the stored one: nil when identical.
func stored(ctx context.Context, tx *orm.Tx, sql string, device uuid.UUID, n int64, hash string) error {
	var h string
	err := tx.QueryRow(ctx, sql, device, n).Scan(&h)
	if errors.Is(err, orm.ErrNotFound) || (err == nil && h != hash) {
		return chainf("%d differs from the stored chain", n)
	}
	return err
}

func storeEvent(ctx context.Context, tx *orm.Tx, tenant uuid.UUID, dev *Device, e WireEvent) error {
	if e.Seq <= dev.LastEventSeq {
		return stored(ctx, tx, `SELECT hash FROM pos_event WHERE device_id=$1 AND seq=$2`, dev.ID, e.Seq, e.Hash)
	}
	if !safe(e.Seq) {
		return chainf("seq is beyond 2^53")
	}
	if err := VerifyEvent(*dev, e); err != nil {
		return err
	}
	at, _ := time.Parse(time.RFC3339, e.At)
	if _, err := tx.Exec(ctx, `INSERT INTO pos_event (tenant_id, device_id, seq, kind, at, payload, prev_hash, hash, signature, canonical)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, tenant, dev.ID, e.Seq, e.Kind, at, e.Payload, e.PrevHash, e.Hash, e.Signature, string(CanonicalEvent(e))); err != nil {
		return err
	}
	dev.LastEventSeq, dev.LastEventHash = e.Seq, e.Hash
	return nil
}

// sealedPeriod answers the closure ("month 2026-10", else "year 2026") already
// sealing the device's period at issued, and whether no late ticket of the
// device is stored in it yet (so the caller announces it once). "" = not sealed.
func sealedPeriod(ctx context.Context, tx *orm.Tx, device uuid.UUID, issued time.Time) (string, bool, error) {
	var kind, period string
	var first bool
	err := tx.QueryRow(ctx, `SELECT c.kind, c.period, NOT EXISTS (SELECT 1 FROM pos_ticket o WHERE o.device_id=c.device_id AND o.late
				AND to_char(o.issued_at AT TIME ZONE 'UTC', CASE c.kind WHEN 'month' THEN 'YYYY-MM' ELSE 'YYYY' END) = c.period)
		FROM pos_closure c WHERE c.device_id=$1 AND (
			(c.kind='month' AND c.period=to_char($2::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM')) OR
			(c.kind='year' AND c.period=to_char($2::timestamptz AT TIME ZONE 'UTC', 'YYYY')))
		ORDER BY c.kind='month' DESC LIMIT 1`, device, issued).Scan(&kind, &period, &first)
	if errors.Is(err, orm.ErrNotFound) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return kind + " " + period, first, nil
}

// storeTicket stores the device's next ticket. A ticket issued inside a period
// a closure already sealed is stored flagged late; the period is returned when
// it is the first late ticket of the device there, through announce.
func storeTicket(ctx context.Context, tx *orm.Tx, tenant uuid.UUID, dev *Device, t WireTicket, announce *string) error {
	if t.Number <= dev.LastNumber {
		return stored(ctx, tx, `SELECT hash FROM pos_ticket WHERE device_id=$1 AND number=$2`, dev.ID, t.Number, t.Hash)
	}
	if err := VerifyTicket(*dev, t); err != nil {
		return err
	}
	var market uuid.UUID
	var closedAt *time.Time
	err := tx.QueryRow(ctx, `SELECT market_id, closed_at FROM pos_session WHERE id=$1 AND tenant_id=$2 AND device_id=$3`, t.SessionID, tenant, dev.ID).Scan(&market, &closedAt)
	if err == nil && closedAt != nil {
		return chainf("session %s closed", t.SessionID)
	}
	if errors.Is(err, orm.ErrNotFound) || (err == nil && market.String() != t.MarketID) {
		return chainf("session %s is not this device's session at market %s", t.SessionID, t.MarketID)
	}
	if err != nil {
		return err
	}
	if t.Kind == "cancel" {
		var total int64
		var cancelled bool
		err := tx.QueryRow(ctx, `SELECT total_ttc, EXISTS (SELECT 1 FROM pos_ticket c WHERE c.tenant_id=$1 AND c.kind='cancel' AND c.cancels_ref=$2)
			FROM pos_ticket WHERE tenant_id=$1 AND ref=$2 AND kind='sale'`, tenant, *t.CancelsRef).Scan(&total, &cancelled)
		if errors.Is(err, orm.ErrNotFound) {
			return chainf("cancels unknown sale %s", *t.CancelsRef)
		}
		if err != nil {
			return err
		}
		if cancelled {
			return chainf("sale %s is already cancelled", *t.CancelsRef)
		}
		if t.TotalTTC != -total {
			return chainf("cancel total %d, expected %d", t.TotalTTC, -total)
		}
	}

	issued, _ := time.Parse(time.RFC3339, t.IssuedAt)
	period, first, err := sealedPeriod(ctx, tx, dev.ID, issued)
	if err != nil {
		return err
	}
	if first {
		*announce = period
	}
	ticketID := uuid.Must(uuid.NewV7())
	if _, err := tx.Exec(ctx, `INSERT INTO pos_ticket (id, tenant_id, device_id, session_id, market_id, number, ref, kind, cancels_ref, issued_at,
			total_ttc, total_tax, "change", grand_total, prev_hash, hash, signature, canonical, late)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
		ticketID, tenant, dev.ID, t.SessionID, t.MarketID, t.Number, fmt.Sprintf("%s-%06d", dev.Code, t.Number), t.Kind, t.CancelsRef, issued,
		t.TotalTTC, t.TotalTax, t.Change, t.GrandTotal, t.PrevHash, t.Hash, t.Signature, string(CanonicalTicket(t)), period != ""); err != nil {
		// Another till's cancel of the same sale committed while this one ran.
		if pe := (*pgconn.PgError)(nil); errors.As(err, &pe) && pe.Code == "23505" && pe.ConstraintName == "uq_pos_ticket_cancels" {
			return chainf("sale %s is already cancelled", *t.CancelsRef)
		}
		return err
	}
	for _, l := range t.Lines {
		if _, err := tx.Exec(ctx, `INSERT INTO pos_ticket_line (tenant_id, ticket_id, product_id, variant_id, name, quantity, unit_ttc, total_ttc, tax, rate_bp)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, tenant, ticketID, l.ProductID, l.VariantID, l.Name, l.Quantity, l.UnitTTC, l.TotalTTC, l.Tax, l.RateBP); err != nil {
			return err
		}
	}
	for _, p := range t.Payments {
		if err := checkCard(ctx, tx, tenant, dev.ID, t, p); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pos_ticket_payment (tenant_id, ticket_id, method, amount, card_payment_id) VALUES ($1,$2,$3,$4,$5)`,
			tenant, ticketID, p.Method, p.Amount, p.CardPaymentID); err != nil {
			return err
		}
	}
	dev.LastNumber, dev.LastHash, dev.GrandTotal = t.Number, t.Hash, t.GrandTotal
	return nil
}

// checkCard: a sale's card payment names a successful card payment of this
// device and market, of the same amount, on no other ticket. A cancel's card line is a
// refund done by hand on the terminal, so it names none.
func checkCard(ctx context.Context, tx *orm.Tx, tenant, device uuid.UUID, t WireTicket, p WirePayment) error {
	if p.Method != "card" {
		return nil
	}
	if t.Kind == "cancel" {
		if p.CardPaymentID != nil {
			return chainf("card_payment_id on a cancel ticket")
		}
		return nil
	}
	if p.CardPaymentID == nil {
		return chainf("card payment without card_payment_id")
	}
	id := *p.CardPaymentID
	var status string
	var amount int64
	var used bool
	err := tx.QueryRow(ctx, `SELECT status, amount, EXISTS (SELECT 1 FROM pos_ticket_payment tp WHERE tp.tenant_id=$1 AND tp.card_payment_id=cp.id)
		FROM pos_card_payment cp WHERE cp.id=$2 AND cp.tenant_id=$1 AND cp.device_id=$3 AND cp.market_id=$4 AND cp.deleted_at IS NULL`, tenant, id, device, t.MarketID).Scan(&status, &amount, &used)
	switch {
	case errors.Is(err, orm.ErrNotFound):
		return chainf("card payment %s is not this device's at this market", id)
	case err != nil:
		return err
	case status != string(payment.TerminalSuccessful):
		return chainf("card payment %s is %s", id, status)
	case amount != p.Amount:
		return chainf("card payment %s is %d, not %d", id, amount, p.Amount)
	case used:
		return chainf("card payment %s is already on a ticket", id)
	}
	return nil
}
