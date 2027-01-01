package accounting

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/httperr"
	eerpmail "core/internal/mail"
	"core/internal/settings"
	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
)

// The move workflow, server-side so each step is checked and atomic
// (the header buttons call these):
//
//	draft -> posted -> cancelled (cancelled is final, no reset)
//
// POST /api/v1/account_move/:id/{post|cancel|send|reprice|reverse} —
// permission <table>:<table>:write, route-derived. Each answers
// {"record": <the move>} (reverse: the new draft move, 201).
//
// Numbering happens at post, not at create: post re-prices out-moves from
// the variant's current base price, mints the next number of the move's
// sequence and flips the state in one transaction guarded by
// state = 'draft'. Send emails a posted out-move's PDF (when reports are
// configured) to its partner and recipients; Reverse drafts the mirror
// refund/credit note of a posted invoice or bill.

const (
	TemplateInvoiceSent    = "accounting.invoice_sent"
	TemplateCreditNoteSent = "accounting.credit_note_sent"
)

var moveVars = []string{"name", "number", "subject", "total", "company"}

func init() {
	eerpmail.RegisterTemplate(eerpmail.TemplateDef{
		Key: TemplateInvoiceSent, Label: "Invoice sent to a customer", Vars: moveVars,
		Defaults: map[string]eerpmail.Content{
			"en": {Subject: "Invoice {{number}} from {{company}}", HTML: `<p>Hello {{name}},</p>` +
				`<p>Please find attached our invoice {{number}}: {{subject}}.</p><p>Total: {{total}}</p>` +
				`<p>Best regards,<br>{{company}}</p>`},
			"fr": {Subject: "Facture {{number}} de {{company}}", HTML: `<p>Bonjour {{name}},</p>` +
				`<p>Veuillez trouver ci-jointe notre facture {{number}} : {{subject}}.</p><p>Total : {{total}}</p>` +
				`<p>Cordialement,<br>{{company}}</p>`},
		},
	})
	eerpmail.RegisterTemplate(eerpmail.TemplateDef{
		Key: TemplateCreditNoteSent, Label: "Credit note sent to a customer", Vars: moveVars,
		Defaults: map[string]eerpmail.Content{
			"en": {Subject: "Credit note {{number}} from {{company}}", HTML: `<p>Hello {{name}},</p>` +
				`<p>Please find attached our credit note {{number}}: {{subject}}.</p><p>Total: {{total}}</p>` +
				`<p>Best regards,<br>{{company}}</p>`},
			"fr": {Subject: "Avoir {{number}} de {{company}}", HTML: `<p>Bonjour {{name}},</p>` +
				`<p>Veuillez trouver ci-joint notre avoir {{number}} : {{subject}}.</p><p>Total : {{total}}</p>` +
				`<p>Cordialement,<br>{{company}}</p>`},
		},
	})
}

// PDFSource renders a record's report to PDF as a user, and records a sent
// PDF (stored, archived, shown in the record's chatter with its recipients)
// in the caller's transaction — *reports.Handler satisfies it. Nil when
// report generation isn't configured: Send then emails without the attachment.
type PDFSource interface {
	Render(ctx context.Context, identity auth.Identity, name, recordID string) ([]byte, error)
	Record(ctx context.Context, ex orm.Executor, identity auth.Identity, name, recordID string, pdf []byte, sentTo []string) (string, error)
	// Announce: after the commit, every tab showing the record's chatter re-reads it (websocket).
	Announce(ctx context.Context, identity auth.Identity, name, recordID string)
}

// WorkflowHandler serves the workflow routes.
type WorkflowHandler struct {
	db            *orm.DB
	companies     *company.Repository
	settingsStore *settings.Repository
	pdfs          PDFSource
}

func NewWorkflowHandler(db *orm.DB, companies *company.Repository, settingsStore *settings.Repository, pdfs PDFSource) *WorkflowHandler {
	return &WorkflowHandler{db: db, companies: companies, settingsStore: settingsStore, pdfs: pdfs}
}

func (h *WorkflowHandler) taxIncluded(ctx context.Context, identity auth.Identity) (bool, error) {
	included, err := settings.ResolveTaxIncluded(ctx, h.settingsStore, h.companies, identity.TenantID, identity.UserID)
	if err != nil {
		return false, fmt.Errorf("accounting: resolve tax mode: %w", err)
	}
	return included, nil
}

// loadMove reads a move within the tenant; a missing (or foreign) move is a
// 404, so a cross-tenant probe learns nothing.
func loadMove(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) (AccountMove, error) {
	move, err := findOwned(ctx, orm.MustRepo[AccountMove](ex), id, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return AccountMove{}, refuse(http.StatusNotFound, "NOT_FOUND", "Move not found.")
		}
		return AccountMove{}, err
	}
	return move, nil
}

func (h *WorkflowHandler) answer(c *echo.Context, tenant, id uuid.UUID, extra map[string]any) error {
	move, err := findOwned(c.Request().Context(), orm.MustRepo[AccountMove](h.db), id, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Move not found.")
		}
		return err
	}
	out := map[string]any{"record": toColumnMap(orm.MustRepo[AccountMove](h.db), move)}
	for k, v := range extra {
		out[k] = v
	}
	return c.JSON(http.StatusOK, out)
}

// variantBasePrice is the variant's current base price: the variant's own
// override, else its product's. ok is false when the variant or product is
// gone (the line then keeps its price).
func variantBasePrice(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID) (price float64, ok bool, err error) {
	variant, err := findOwned(ctx, orm.MustRepo[warehouse.ProductVariant](ex), variantID, tenant)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	if variant.UnitPrice != nil {
		return *variant.UnitPrice, true, nil
	}
	product, err := findOwned(ctx, orm.MustRepo[warehouse.Product](ex), variant.ProductID, tenant)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return product.UnitPrice, true, nil
}

// movePricingDay is the UTC day a move's lines are priced at: its delivery
// date when it prices on delivery and has one, else its issue date when
// set, else today.
func movePricingDay(move AccountMove, now time.Time) time.Time {
	d := now
	if move.PricingDate != nil && *move.PricingDate == "delivery" && move.DeliveryDate != nil {
		d = *move.DeliveryDate
	} else if move.IssueDate != nil {
		d = *move.IssueDate
	}
	d = d.UTC()
	return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC)
}

// repriceMove re-prices every unlocked line of a draft move and rolls the
// move's totals up again: the registered LinePricer (sale's price lists)
// first, then the variant's current base price. Tax links are kept as
// they are. A line whose variant or product is gone keeps its price.
func repriceMove(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID, included bool) error {
	move, err := loadMove(ctx, ex, tenant, moveID)
	if err != nil {
		return err
	}
	date := movePricingDay(move, time.Now())
	pricer := currentLinePricer()
	lines, err := orm.MustRepo[AccountMoveLine](ex).FindAll(ctx,
		orm.Cond("move_id = $1 AND tenant_id = $2", moveID, tenant))
	if err != nil {
		return err
	}
	for _, l := range lines {
		if l.PriceLocked != nil && *l.PriceLocked {
			continue
		}
		var price float64
		var ok bool
		if pricer != nil {
			price, ok = pricer.PriceLine(ctx, ex, tenant, l.VariantID, date)
		}
		if !ok {
			var err error
			price, ok, err = variantBasePrice(ctx, ex, tenant, l.VariantID)
			if err != nil {
				return err
			}
		}
		if !ok {
			continue
		}
		l.UnitPrice = price
		taxes, err := linkedTaxes(ctx, ex, tenant, l.ID)
		if err != nil {
			return err
		}
		l.Subtotal, l.Total = ComputeLineTotal(l.Quantity*l.UnitPrice, taxes, included)
		if _, err := orm.MustRepo[AccountMoveLine](ex).Update(ctx, l, l.ID); err != nil {
			return err
		}
	}
	return recomputeTotals(ctx, ex, tenant, moveID)
}

// doPost posts a draft move on ex: at least one live line, out-moves
// re-priced from current variant prices, the next sequence number minted,
// and the state flipped — the guarded UPDATE refuses a concurrent post.
// The numbering company is the move's stored CompanyID, never the caller's
// active company, so switching company between create and post cannot
// mint the number from the wrong sequence.
func doPost(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID, included bool) error {
	move, err := loadMove(ctx, ex, tenant, id)
	if err != nil {
		return err
	}
	if move.State != "draft" {
		return refuse(http.StatusConflict, "NOT_DRAFT", "Only a draft move can be posted.")
	}
	var n int
	if err := ex.QueryRow(ctx, `SELECT count(*) FROM account_move_line WHERE move_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
		id, tenant).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return refuse(http.StatusUnprocessableEntity, "NO_LINES", "Add at least one line before posting the move.")
	}
	if strings.HasPrefix(move.MoveType, "in_") && (move.PartnerID == nil || *move.PartnerID == uuid.Nil) {
		return refuseFields(http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			"Select a partner before posting the bill.", []string{"partner_id"})
	}
	if move.MoveType == "in_invoice" && strings.TrimSpace(move.VendorReference) != "" {
		var dup int
		if err := ex.QueryRow(ctx, `SELECT count(*) FROM account_move
			WHERE tenant_id = $1 AND partner_id = $2 AND move_type = 'in_invoice'
			  AND vendor_reference = $3 AND state <> 'cancelled' AND deleted_at IS NULL AND id <> $4`,
			tenant, *move.PartnerID, move.VendorReference, id).Scan(&dup); err != nil {
			return err
		}
		if dup > 0 {
			return refuse(http.StatusConflict, "DUPLICATE_VENDOR_REFERENCE",
				"This vendor reference is already used by another bill for this partner.")
		}
	}
	if strings.HasPrefix(move.MoveType, "out_") {
		if err := repriceMove(ctx, ex, tenant, id, included); err != nil {
			return err
		}
	}
	number, err := NextNumber(ctx, ex, tenant, move.CompanyID, move.MoveType, time.Now())
	if err != nil {
		return err
	}
	tag, err := ex.Exec(ctx, `UPDATE account_move
		SET state = 'posted', number = $3, issue_date = COALESCE(issue_date, now()),
		    due_date = COALESCE(due_date, COALESCE(issue_date, now())), updated_at = now()
		WHERE id = $1 AND tenant_id = $2 AND state = 'draft' AND deleted_at IS NULL`, id, tenant, number)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return refuse(http.StatusConflict, "NOT_DRAFT", "The move changed meanwhile; reload it.")
	}
	return notifyLinesChanged(ctx, ex, tenant, id)
}

// Post handles POST /api/v1/account_move/:id/post.
func (h *WorkflowHandler) Post(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	included, err := h.taxIncluded(ctx, identity)
	if err != nil {
		return err
	}
	if err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		return doPost(ctx, tx, identity.TenantID, id, included)
	}); err != nil {
		return reply(c, err)
	}
	return h.answer(c, identity.TenantID, id, nil)
}

// doCancel cancels a draft move outright, or a posted move with no live
// payment. amount_paid is never reset. Cancelled is final.
func doCancel(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error {
	move, err := loadMove(ctx, ex, tenant, id)
	if err != nil {
		return err
	}
	switch move.State {
	case "draft":
	case "posted":
		var n int
		if err := ex.QueryRow(ctx, `SELECT count(*) FROM account_payment WHERE move_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
			id, tenant).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return refuse(http.StatusConflict, "HAS_PAYMENTS", "A posted move with a payment cannot be cancelled.")
		}
	default:
		return refuse(http.StatusConflict, "NOT_DRAFT", "Only a draft or posted move can be cancelled.")
	}
	tag, err := ex.Exec(ctx, `UPDATE account_move SET state = 'cancelled', updated_at = now()
		WHERE id = $1 AND tenant_id = $2 AND state = $3 AND deleted_at IS NULL`, id, tenant, move.State)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return refuse(http.StatusConflict, "NOT_DRAFT", "The move changed meanwhile; reload it.")
	}
	return notifyLinesChanged(ctx, ex, tenant, id)
}

// Cancel handles POST /api/v1/account_move/:id/cancel.
func (h *WorkflowHandler) Cancel(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	if err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		return doCancel(ctx, tx, identity.TenantID, id)
	}); err != nil {
		return reply(c, err)
	}
	return h.answer(c, identity.TenantID, id, nil)
}

// ── Send ─────────────────────────────────────────────────────────────────────

type moveRecipient struct{ name, email string }

// moveRecipients are the partner (its snapshot email, or the linked
// contact's email when the snapshot has none) then every
// AccountMoveRecipient contact, deduplicated by email case-insensitively;
// contacts without an email are skipped.
func moveRecipients(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) ([]moveRecipient, error) {
	var out []moveRecipient
	seen := map[string]bool{}
	add := func(name, email string) {
		email = strings.TrimSpace(email)
		key := strings.ToLower(email)
		if email == "" || seen[key] {
			return
		}
		seen[key] = true
		out = append(out, moveRecipient{name: strings.TrimSpace(name), email: email})
	}
	move, err := loadMove(ctx, ex, tenant, id)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(move.PartnerEmail) == "" && move.PartnerID != nil && *move.PartnerID != uuid.Nil {
		// The partner snapshot carries no email: fall back to the linked
		// contact's email, keeping the snapshot name when it has one.
		var contactName, contactEmail string
		err := ex.QueryRow(ctx, `SELECT name, email FROM contact WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
			*move.PartnerID, tenant).Scan(&contactName, &contactEmail)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		name := move.PartnerName
		if strings.TrimSpace(name) == "" {
			name = contactName
		}
		add(name, contactEmail)
	} else {
		add(move.PartnerName, move.PartnerEmail)
	}
	rows, err := ex.Query(ctx, `
		SELECT c.name, c.email FROM account_move_recipient r
		  JOIN contact c ON c.id = r.contact_id AND c.tenant_id = r.tenant_id AND c.deleted_at IS NULL
		 WHERE r.move_id = $1 AND r.tenant_id = $2 AND r.deleted_at IS NULL
		 ORDER BY r.created_at, r.id`, id, tenant)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var n, e string
		if err := rows.Scan(&n, &e); err != nil {
			return nil, err
		}
		add(n, e)
	}
	return out, rows.Err()
}

func moveTemplateAndReport(moveType string) (template, report string) {
	if moveType == "out_refund" {
		return TemplateCreditNoteSent, "accounting.invoice"
	}
	return TemplateInvoiceSent, "accounting.invoice"
}

// Send handles POST /api/v1/account_move/:id/send: a posted out-move is
// emailed to its partner and recipients, with its PDF attached when reports
// are configured.
func (h *WorkflowHandler) Send(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	move, err := loadMove(ctx, h.db, identity.TenantID, id)
	if err != nil {
		return reply(c, err)
	}
	if move.State != "posted" || !strings.HasPrefix(move.MoveType, "out_") {
		return reply(c, refuse(http.StatusConflict, "NOT_SENDABLE", "Only a posted out-move can be sent."))
	}
	to, err := moveRecipients(ctx, h.db, identity.TenantID, id)
	if err != nil {
		return err
	}
	if len(to) == 0 {
		return reply(c, refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			"Give the partner an email, or add a recipient, before sending the move."))
	}
	co, err := h.companies.ResolveActive(ctx, identity.TenantID, identity.UserID)
	if err != nil {
		return fmt.Errorf("accounting: resolve active company: %w", err)
	}

	template, report := moveTemplateAndReport(move.MoveType)
	emails := make([]string, len(to))
	for i, r := range to {
		emails[i] = r.email
	}

	// Rendered before the transaction: it takes seconds and reads the
	// document back through the API.
	var attachments []eerpmail.Attachment
	var pdf []byte
	if h.pdfs != nil {
		pdf, err = h.pdfs.Render(ctx, identity, report, id.String())
		if err != nil {
			return reply(c, refuse(http.StatusBadGateway, "RENDER_FAILED", "Could not generate the move PDF; nothing was sent."))
		}
		attachments = []eerpmail.Attachment{{Filename: move.Number + ".pdf", ContentType: "application/pdf", Data: pdf}}
	}

	decimals, err := settings.ResolveCurrencyDecimals(ctx, settings.Source{Store: settings.NewRepository(h.db)}, identity.TenantID, co.Currency)
	if err != nil {
		return reply(c, err)
	}
	vars := map[string]string{"number": move.Number, "subject": move.Subject, "company": co.Name, "total": formatMoveTotal(move.AmountTotal, co.Currency, decimals)}
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE account_move SET is_sent = true, updated_at = now()
			WHERE id = $1 AND tenant_id = $2 AND state = 'posted' AND deleted_at IS NULL`, id, identity.TenantID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return refuse(http.StatusConflict, "NOT_SENDABLE", "Only a posted out-move can be sent.")
		}
		locale, err := eerpmail.ResolveLocale(ctx, tx, identity.TenantID, nil)
		if err != nil {
			return err
		}
		for _, r := range to {
			vars["name"] = r.name
			msg, err := eerpmail.Render(ctx, tx, identity.TenantID, template, locale, vars)
			if err != nil {
				return err
			}
			msg.TenantID, msg.To, msg.Attachments = identity.TenantID, r.email, attachments
			if err := eerpmail.Enqueue(ctx, tx, msg); err != nil {
				return err
			}
		}
		if pdf != nil { // the sent PDF: kept and shown in the chatter with its recipients
			if _, err := h.pdfs.Record(ctx, tx, identity, report, id.String(), pdf, emails); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return reply(c, err)
	}
	if pdf != nil {
		h.pdfs.Announce(ctx, identity, report, id.String())
	}
	return h.answer(c, identity.TenantID, id, map[string]any{"sent_to": emails})
}

func formatMoveTotal(total *float64, currency string, decimals int) string {
	v := 0.0
	if total != nil {
		v = *total
	}
	return strings.TrimSpace(fmt.Sprintf("%.*f %s", decimals, settings.RoundMoney(v, decimals), currency))
}

// Reprice handles POST /api/v1/account_move/:id/reprice ("Update prices"):
// a draft out-move's unlocked lines take their variant's current base price.
func (h *WorkflowHandler) Reprice(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	included, err := h.taxIncluded(ctx, identity)
	if err != nil {
		return err
	}
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		move, err := loadMove(ctx, tx, identity.TenantID, id)
		if err != nil {
			return err
		}
		if move.State != "draft" {
			return refuse(http.StatusConflict, "NOT_DRAFT", "Only a draft move can have its prices updated.")
		}
		if !strings.HasPrefix(move.MoveType, "out_") {
			return refuse(http.StatusConflict, "NOT_OUT_MOVE", "Only an out-move can be re-priced.")
		}
		if err := repriceMove(ctx, tx, identity.TenantID, id, included); err != nil {
			return err
		}
		return notifyLinesChanged(ctx, tx, identity.TenantID, id)
	})
	if err != nil {
		return reply(c, err)
	}
	return h.answer(c, identity.TenantID, id, nil)
}

var reversalKinds = map[string]string{
	"out_invoice": "out_refund",
	"in_invoice":  "in_refund",
}

// Reverse handles POST /api/v1/account_move/:id/reverse: a posted invoice
// or bill becomes a draft refund/credit note copying its header, lines
// (price-locked) and tax links, linked back by reversed_move_id.
func (h *WorkflowHandler) Reverse(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	included, err := h.taxIncluded(ctx, identity)
	if err != nil {
		return err
	}
	var createdID uuid.UUID
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		createdID, err = reverseMove(ctx, tx, identity.TenantID, id, included)
		return err
	})
	if err != nil {
		return reply(c, err)
	}
	move, err := findOwned(ctx, orm.MustRepo[AccountMove](h.db), createdID, identity.TenantID)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusCreated, toColumnMap(orm.MustRepo[AccountMove](h.db), move))
}

func reverseMove(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID, included bool) (uuid.UUID, error) {
	original, err := loadMove(ctx, ex, tenant, id)
	if err != nil {
		return uuid.Nil, err
	}
	reversedType, ok := reversalKinds[original.MoveType]
	if original.State != "posted" || !ok {
		return uuid.Nil, refuse(http.StatusConflict, "NOT_REVERSIBLE", "Only a posted invoice or bill can be reversed.")
	}
	lines, err := orm.MustRepo[AccountMoveLine](ex).FindAll(ctx,
		orm.Cond("move_id = $1 AND tenant_id = $2", id, tenant))
	if err != nil {
		return uuid.Nil, err
	}
	zero := 0.0
	isSent := false
	reversed := original // copy partner snapshot, dates, subject, origin, terms
	reversed.ID = uuid.Nil
	reversed.CreatedAt = time.Time{}
	reversed.UpdatedAt = time.Time{}
	reversed.DeletedAt = nil
	reversed.MoveType = reversedType
	reversed.Number = ""
	reversed.State = "draft"
	reversed.IsSent = &isSent
	reversed.PaymentState = "not_paid"
	reversed.ReversedMoveID = &id
	reversed.AmountUntaxed = &zero
	reversed.AmountTax = &zero
	reversed.AmountTotal = &zero
	reversed.AmountPaid = &zero
	reversed.AmountResidual = &zero
	created, err := orm.MustRepo[AccountMove](ex).Create(ctx, reversed)
	if err != nil {
		return uuid.Nil, fmt.Errorf("accounting: create reversed move: %w", err)
	}
	lineRepo := orm.MustRepo[AccountMoveLine](ex)
	for _, l := range lines {
		taxes, err := linkedTaxes(ctx, ex, tenant, l.ID)
		if err != nil {
			return uuid.Nil, err
		}
		locked := true
		newLine := AccountMoveLine{
			MoveID: created.ID, VariantID: l.VariantID, Name: l.Name, Quantity: l.Quantity,
			UomID: l.UomID, Unit: l.Unit, UnitPrice: l.UnitPrice, TaxRate: l.TaxRate,
			PriceListID: l.PriceListID, PriceLocked: &locked, TenantID: tenant,
		}
		newLine.Subtotal, newLine.Total = ComputeLineTotal(newLine.Quantity*newLine.UnitPrice, taxes, included)
		createdLine, err := lineRepo.Create(ctx, newLine)
		if err != nil {
			return uuid.Nil, fmt.Errorf("accounting: create reversed line: %w", err)
		}
		if err := linkLineTaxes(ctx, ex, tenant, createdLine.ID, taxes); err != nil {
			return uuid.Nil, err
		}
	}
	if err := recomputeTotals(ctx, ex, tenant, created.ID); err != nil {
		return uuid.Nil, err
	}
	if err := notifyLinesChanged(ctx, ex, tenant, created.ID); err != nil {
		return uuid.Nil, err
	}
	return created.ID, nil
}
