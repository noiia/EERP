package pos

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"core/internal/common"
	"core/internal/payment"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

// Card payments on a market's reader. Money rules: a pending payment is never
// re-sent (a second start on the market answers 409 with the pending id), its
// status only ever moves pending → final through a conditional UPDATE, and the
// status always comes from the provider's Status, never from a callback body.
// A start whose answer is unknown (timeout, 5xx) stays pending and is resolved
// through its reference (the row id, sent with the checkout).

// cardPendingGuard is how long a pending payment blocks a new start on its
// market. Past it the reader has long dropped the checkout (SumUp: 60 s to
// start), so a payment the provider never reports no longer locks the till.
const cardPendingGuard = "2 minutes"

// cardAbandonAfter: a payment the provider still has no transaction for this
// long after its start was never taken on the reader; it becomes cancelled.
const cardAbandonAfter = 10 * time.Minute

type cardRow struct {
	ID, Tenant, Market         uuid.UUID
	Amount                     int64
	Status, Provider, ClientTx string
	CreatedAt                  time.Time
}

const cardCols = `id, tenant_id, market_id, amount, status, provider, client_transaction_id, created_at`

func (r *cardRow) dest() []any {
	return []any{&r.ID, &r.Tenant, &r.Market, &r.Amount, &r.Status, &r.Provider, &r.ClientTx, &r.CreatedAt}
}

func apiError(c *echo.Context, status int, code, msg string, extra map[string]any) error {
	body := map[string]any{"error": map[string]string{"code": code, "message": msg}}
	for k, v := range extra {
		body[k] = v
	}
	return c.JSON(status, body)
}

func warn(msg string, id uuid.UUID, err error) {
	if l := common.Logger; l != nil {
		l.Warn(msg, zap.String("card_payment", id.String()), zap.Error(err))
	}
}

// loadCard reads a payment by id, within tenant unless tenant is nil (the public callback).
func (h *Handler) loadCard(ctx context.Context, id uuid.UUID, tenant *uuid.UUID) (cardRow, error) {
	var r cardRow
	err := h.db.QueryRow(ctx, `SELECT `+cardCols+` FROM pos_card_payment
		WHERE id=$1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR tenant_id=$2)`, id, tenant).Scan(r.dest()...)
	if errors.Is(err, orm.ErrNotFound) {
		return r, errNotFound
	}
	return r, err
}

// refresh asks the provider for a pending payment's status and stores a final
// one. Unforced, it asks at most once per 2 s per row (updated_at, claimed
// atomically). Provider errors only log: the row stays pending.
func (h *Handler) refresh(ctx context.Context, r cardRow, force bool) {
	if r.Status != string(payment.TerminalPending) {
		return
	}
	if !force {
		tag, err := h.db.Exec(ctx, `UPDATE pos_card_payment SET updated_at=now()
			WHERE id=$1 AND status='pending' AND updated_at <= now() - interval '2 seconds'`, r.ID)
		if err != nil || tag.RowsAffected() == 0 {
			return
		}
	}
	p, ok := h.lookup(r.Provider)
	if !ok {
		warn("pos: card provider not registered", r.ID, errors.New(r.Provider))
		return
	}
	st, err := p.Status(context.WithoutCancel(ctx), r.Tenant, r.ClientTx, r.ID.String())
	if errors.Is(err, payment.ErrNoTransaction) {
		// shortcut: a start whose answer was lost (no client_transaction_id) is only found through foreign_transaction_id, a link not yet confirmed on a live SumUp account, so it is never abandoned: it stays pending for manual reconciliation until a lookup finds its transaction. Abandon it too once the link is confirmed.
		if r.ClientTx == "" || time.Since(r.CreatedAt) < cardAbandonAfter {
			return
		}
		h.terminateIfNewest(ctx, r, p)
		if _, err := h.db.Exec(ctx, `UPDATE pos_card_payment SET status='cancelled', updated_at=now()
			WHERE id=$1 AND status='pending' AND created_at < now() - make_interval(secs => $2)`, r.ID, cardAbandonAfter.Seconds()); err != nil {
			warn("pos: card abandon", r.ID, err)
		}
		return
	}
	if err != nil {
		warn("pos: card status", r.ID, err)
		return
	}
	switch st {
	case payment.TerminalSuccessful, payment.TerminalFailed, payment.TerminalCancelled:
		if _, err := h.db.Exec(ctx, `UPDATE pos_card_payment SET status=$2, updated_at=now() WHERE id=$1 AND status='pending'`, r.ID, string(st)); err != nil {
			warn("pos: card status update", r.ID, err)
		}
	}
}

// terminateIfNewest stops the reader's checkout, best effort, only when r is
// its market's newest pending payment: an older row must not cut a newer sale.
func (h *Handler) terminateIfNewest(ctx context.Context, r cardRow, p payment.TerminalProvider) {
	var reader string
	err := h.db.QueryRow(ctx, `SELECT m.reader_id FROM pos_market m WHERE m.id=$1 AND m.tenant_id=$2 AND NOT EXISTS (
			SELECT 1 FROM pos_card_payment o WHERE o.tenant_id=m.tenant_id AND o.market_id=m.id AND o.status='pending'
				AND o.deleted_at IS NULL AND o.id<>$3 AND o.created_at >= $4)`, r.Market, r.Tenant, r.ID, r.CreatedAt).Scan(&reader)
	if err != nil || reader == "" {
		return
	}
	if err := p.Cancel(context.WithoutCancel(ctx), r.Tenant, reader); err != nil {
		warn("pos: card terminate", r.ID, err)
	}
}

// current refreshes a payment, then answers what is stored.
func (h *Handler) current(c *echo.Context, r cardRow, force bool) error {
	ctx := c.Request().Context()
	h.refresh(ctx, r, force)
	r, err := h.loadCard(ctx, r.ID, &r.Tenant)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]any{"id": r.ID, "status": r.Status, "amount": r.Amount})
}

// StartCard handles POST /api/v1/pos/card_payments {device_id, market_id, amount}:
// stores a pending payment and sends the checkout to the market's reader.
func (h *Handler) StartCard(c *echo.Context) error {
	var req struct {
		DeviceID uuid.UUID `json:"device_id"`
		MarketID uuid.UUID `json:"market_id"`
		Amount   int64     `json:"amount"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	if req.Amount <= 0 || !safe(req.Amount) {
		return echo.NewHTTPError(http.StatusUnprocessableEntity, "amount must be a positive number of cents")
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	var ok bool
	if err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pos_device WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL)`, req.DeviceID, tenant).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return errNotFound
	}
	var name, reader string
	var company *uuid.UUID
	if err := h.db.QueryRow(ctx, `SELECT name, reader_id, company_id FROM pos_market WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, req.MarketID, tenant).
		Scan(&name, &reader, &company); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return errNotFound
		}
		return err
	}
	if reader == "" {
		return apiError(c, http.StatusUnprocessableEntity, "NO_READER", "The market has no card reader paired.", nil)
	}
	term, ok, err := h.terminal(ctx, tenant)
	if err != nil {
		return err
	}
	if !ok {
		return apiError(c, http.StatusServiceUnavailable, "NO_TERMINAL", "No card terminal provider is connected.", nil)
	}
	_, currency, _, err := h.issuer(ctx, tenant, company)
	if err != nil {
		return err
	}

	// A recent pending payment on this market may just have gone final: ask first.
	var prev cardRow
	if err := h.db.QueryRow(ctx, `SELECT `+cardCols+` FROM pos_card_payment
		WHERE tenant_id=$1 AND market_id=$2 AND status='pending' AND created_at > now() - interval '`+cardPendingGuard+`' AND deleted_at IS NULL
		ORDER BY created_at DESC LIMIT 1`, tenant, req.MarketID).Scan(prev.dest()...); err == nil {
		h.refresh(ctx, prev, false)
	} else if !errors.Is(err, orm.ErrNotFound) {
		return err
	}

	id := uuid.Must(uuid.NewV7())
	var pending *uuid.UUID
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		// The market row lock serializes two starts on one reader.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM pos_market WHERE id=$1 FOR UPDATE`, req.MarketID); err != nil {
			return err
		}
		var p uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM pos_card_payment WHERE tenant_id=$1 AND market_id=$2 AND status='pending'
			AND created_at > now() - interval '`+cardPendingGuard+`' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`, tenant, req.MarketID).Scan(&p)
		if err == nil {
			pending = &p
			return nil
		}
		if !errors.Is(err, orm.ErrNotFound) {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO pos_card_payment (id, tenant_id, market_id, device_id, amount, currency, client_transaction_id, status, provider)
			VALUES ($1,$2,$3,$4,$5,$6,'','pending',$7)`, id, tenant, req.MarketID, req.DeviceID, req.Amount, currency, term.Name)
		return err
	})
	if err != nil {
		return err
	}
	if pending != nil {
		return apiError(c, http.StatusConflict, "CARD_PENDING", "A card payment is already waiting on this reader.", map[string]any{"id": *pending})
	}

	returnURL := ""
	if strings.HasPrefix(h.publicBaseURL, "https://") {
		returnURL = strings.TrimRight(h.publicBaseURL, "/") + "/api/v1/public/pos/card_payments/" + id.String() + "/notify"
	}
	// Not cancelled with the request: a dropped till connection mustn't cut a checkout in flight.
	clientTx, err := term.Provider.StartPayment(context.WithoutCancel(ctx), tenant, reader,
		payment.TerminalPayment{Amount: req.Amount, Currency: currency, Description: name, ReturnURL: returnURL, Reference: id.String()})
	// Unknown outcome (timeout, 5xx, a lost store below): the row stays pending,
	// the till polls, and refresh finds the payment by its reference.
	unknown := map[string]any{"id": id, "status": "pending"}
	if errors.Is(err, payment.ErrTerminalRefused) {
		warn("pos: card checkout refused", id, err)
		if _, uerr := h.db.Exec(ctx, `UPDATE pos_card_payment SET status='failed', updated_at=now() WHERE id=$1 AND status='pending'`, id); uerr != nil {
			return uerr
		}
		return apiError(c, http.StatusBadGateway, "TERMINAL_ERROR", "The card reader did not take the payment.", map[string]any{"id": id, "status": "failed"})
	}
	if err != nil {
		warn("pos: card checkout answer unknown", id, err)
		return c.JSON(http.StatusAccepted, unknown)
	}
	if _, err := h.db.Exec(ctx, `UPDATE pos_card_payment SET client_transaction_id=$2, updated_at=now() WHERE id=$1`, id, clientTx); err != nil {
		warn("pos: card client_transaction_id not stored", id, err)
		return c.JSON(http.StatusAccepted, unknown)
	}
	return c.JSON(http.StatusCreated, unknown)
}

// GetCard handles GET /api/v1/pos/card_payments/:id (the till polls it).
func (h *Handler) GetCard(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	tenant := tenantOf(c)
	r, err := h.loadCard(c.Request().Context(), id, &tenant)
	if err != nil {
		return err
	}
	return h.current(c, r, false)
}

// CancelCard handles POST /api/v1/pos/card_payments/:id/cancel: terminates
// the reader's checkout, then re-reads the status, which may be successful.
func (h *Handler) CancelCard(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	r, err := h.loadCard(ctx, id, &tenant)
	if err != nil {
		return err
	}
	if p, ok := h.lookup(r.Provider); ok && r.Status == string(payment.TerminalPending) {
		h.terminateIfNewest(ctx, r, p)
	}
	return h.current(c, r, true)
}

// NotifyCard handles the provider's POST …/public/pos/card_payments/:id/notify.
// The body is ignored (unsigned): it only triggers a Status read.
func (h *Handler) NotifyCard(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	ctx := c.Request().Context()
	r, err := h.loadCard(ctx, id, nil)
	if err != nil {
		return err
	}
	h.refresh(ctx, r, false) // throttled: an anonymous caller can't hammer the provider
	return c.NoContent(http.StatusOK)
}

// PairReader handles POST /api/v1/pos/markets/:id/readers {pairing_code, name}.
func (h *Handler) PairReader(c *echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		PairingCode string `json:"pairing_code"`
		Name        string `json:"name"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	req.PairingCode, req.Name = strings.TrimSpace(req.PairingCode), strings.TrimSpace(req.Name)
	if req.PairingCode == "" || len(req.PairingCode) > 16 || req.Name == "" || len([]rune(req.Name)) > 100 {
		return echo.NewHTTPError(http.StatusUnprocessableEntity, "pairing_code and name are required")
	}
	ctx, tenant := c.Request().Context(), tenantOf(c)
	var ok bool
	if err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pos_market WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL)`, id, tenant).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return errNotFound
	}
	term, ok, err := h.terminal(ctx, tenant)
	if err != nil {
		return err
	}
	if !ok {
		return apiError(c, http.StatusServiceUnavailable, "NO_TERMINAL", "No card terminal provider is connected.", nil)
	}
	rd, err := term.Provider.PairReader(ctx, tenant, req.PairingCode, req.Name)
	if err != nil {
		warn("pos: reader pairing", id, err)
		return apiError(c, http.StatusBadGateway, "PAIRING_FAILED", "The reader could not be paired. Check the code on the reader.", nil)
	}
	if _, err := h.db.Exec(ctx, `UPDATE pos_market SET reader_id=$3, updated_at=now() WHERE id=$1 AND tenant_id=$2`, id, tenant, rd.ID); err != nil {
		return err
	}
	return c.JSON(http.StatusCreated, map[string]any{"id": rd.ID, "name": rd.Name, "status": rd.Status})
}
