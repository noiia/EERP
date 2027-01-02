package accounting

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/settings"
	"core/orm"

	"github.com/google/uuid"
)

func workflowHandler(f accountingFixture) *WorkflowHandler {
	return NewWorkflowHandler(f.app.DB, company.NewRepository(f.app.DB), settings.NewRepository(f.app.DB), nil)
}

// fakePDFs stands in for *reports.Handler: Render returns a fixed PDF and
// Record keeps the archive entry (report/record/sent-to) in memory, the
// accounting counterpart of sale's fakePDFs.
type fakePDFs struct {
	pdf       []byte
	recorded  []string // "name/id -> sent to"
	announced int
}

func (f *fakePDFs) Announce(context.Context, auth.Identity, string, string) { f.announced++ }

func (f *fakePDFs) Record(_ context.Context, _ orm.Executor, _ auth.Identity, name, id string, _ []byte, sentTo []string) (string, error) {
	f.recorded = append(f.recorded, name+"/"+id+" -> "+strings.Join(sentTo, ","))
	return "key", nil
}

func (f *fakePDFs) Render(_ context.Context, _ auth.Identity, name, id string) ([]byte, error) {
	return f.pdf, nil
}

func workflowHandlerWithPDFs(f accountingFixture, pdfs *fakePDFs) *WorkflowHandler {
	return NewWorkflowHandler(f.app.DB, company.NewRepository(f.app.DB), settings.NewRepository(f.app.DB), pdfs)
}

func addLine(t *testing.T, f accountingFixture, moveID, variantID uuid.UUID, qty int) uuid.UUID {
	t.Helper()
	body := `{"move_id":"` + moveID.String() + `","variant_id":"` + variantID.String() + `","quantity":` + itoa(qty) + `}`
	rec := serveAccounting(t, f.handler.CreateMoveLine, http.MethodPost, body, f.identity, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreateMoveLine = %d %s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created line: %v", err)
	}
	id, err := uuid.Parse(created["id"].(string))
	if err != nil {
		t.Fatalf("created line id: %v", err)
	}
	return id
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var digits []byte
	for n > 0 {
		digits = append([]byte{byte('0' + n%10)}, digits...)
		n /= 10
	}
	return string(digits)
}

func TestPostNumbersFromSequenceAndDefaultsIssueDate(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, move.ID, v.ID, 1)

	rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s, want 200", rec.Code, rec.Body.String())
	}
	got := f.moveByID(t, move.ID)
	if got.State != "posted" {
		t.Errorf("State = %q, want posted", got.State)
	}
	if want := fmt.Sprintf("INV-%d-0001", time.Now().Year()); got.Number != want {
		t.Errorf("Number = %q, want %s", got.Number, want)
	}
	if got.IssueDate == nil || !sameDay(*got.IssueDate, time.Now()) {
		t.Errorf("IssueDate = %v, want today", got.IssueDate)
	}

	rec = serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_DRAFT") {
		t.Fatalf("second Post = %d %s, want 409 NOT_DRAFT", rec.Code, rec.Body.String())
	}
}

func sameDay(a, b time.Time) bool {
	la, lb := a.Local(), b.Local()
	return la.Year() == lb.Year() && la.Month() == lb.Month() && la.Day() == lb.Day()
}

func TestPostNoLines(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "NO_LINES") {
		t.Fatalf("Post with no lines = %d %s, want 422 NO_LINES", rec.Code, rec.Body.String())
	}
}

func TestPostRepricesOutMoves(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	unlocked := addLine(t, f, move.ID, v.ID, 1)
	locked := addLine(t, f, move.ID, v.ID, 1)
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE product SET unit_price = 150 WHERE id = $1`, p.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move_line SET price_locked = true WHERE id = $1`, locked); err != nil {
		t.Fatal(err)
	}

	rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.lineByID(t, unlocked); got.UnitPrice != 150 {
		t.Errorf("unlocked UnitPrice = %v, want 150", got.UnitPrice)
	}
	if got := f.lineByID(t, locked); got.UnitPrice != 100 {
		t.Errorf("locked UnitPrice = %v, want 100 (kept)", got.UnitPrice)
	}
}

func TestCancelDraftAndPostedWithoutPayments(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	draft := f.move(t, "out_invoice")
	rec := serveAccounting(t, w.Cancel, http.MethodPost, "", f.identity, draft.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Cancel draft = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, draft.ID); got.State != "cancelled" {
		t.Errorf("draft State = %q, want cancelled", got.State)
	}

	posted := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, posted.ID, v.ID, 1)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, posted.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s", rec.Code, rec.Body.String())
	}
	rec = serveAccounting(t, w.Cancel, http.MethodPost, "", f.identity, posted.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Cancel posted without payments = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, posted.ID); got.State != "cancelled" {
		t.Errorf("posted State = %q, want cancelled", got.State)
	}

	rec = serveAccounting(t, w.Cancel, http.MethodPost, "", f.identity, posted.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_DRAFT") {
		t.Fatalf("Cancel cancelled = %d %s, want 409 NOT_DRAFT", rec.Code, rec.Body.String())
	}
}

func TestCancelPostedWithPaymentRefused(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, move.ID, v.ID, 1)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s", rec.Code, rec.Body.String())
	}
	amount := 10.0
	if _, err := orm.MustRepo[AccountPayment](f.app.DB).Create(f.ctx(), AccountPayment{
		TenantID: f.tenant, MoveID: move.ID, CompanyID: f.company, Amount: amount, Method: "cash",
	}); err != nil {
		t.Fatalf("create payment: %v", err)
	}
	rec := serveAccounting(t, w.Cancel, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "HAS_PAYMENTS") {
		t.Fatalf("Cancel posted with payment = %d %s, want 409 HAS_PAYMENTS", rec.Code, rec.Body.String())
	}
}

func TestSendPostedOutMoveOnly(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	draft := f.move(t, "out_invoice")
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, draft.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_SENDABLE") {
		t.Fatalf("Send draft = %d %s, want 409 NOT_SENDABLE", rec.Code, rec.Body.String())
	}

	inMove := f.move(t, "in_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, inMove.ID, v.ID, 1)
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET partner_id = $2 WHERE id = $1`, inMove.ID, uuid.New()); err != nil {
		t.Fatal(err)
	}
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, inMove.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post in_invoice = %d %s", rec.Code, rec.Body.String())
	}
	rec = serveAccounting(t, w.Send, http.MethodPost, "", f.identity, inMove.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_SENDABLE") {
		t.Fatalf("Send posted in_invoice = %d %s, want 409 NOT_SENDABLE", rec.Code, rec.Body.String())
	}

	out := f.move(t, "out_invoice")
	addLine(t, f, out.ID, v.ID, 1)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, out.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post out_invoice = %d %s", rec.Code, rec.Body.String())
	}
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET partner_email = 'customer@example.com', partner_name = 'Customer' WHERE id = $1`, out.ID); err != nil {
		t.Fatal(err)
	}
	rec = serveAccounting(t, w.Send, http.MethodPost, "", f.identity, out.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Send posted out_invoice = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, out.ID); got.IsSent == nil || !*got.IsSent {
		t.Errorf("IsSent = %v, want true", got.IsSent)
	}
	var outbox int
	if err := f.app.DB.QueryRow(f.ctx(), `SELECT count(*) FROM mail_outbox WHERE tenant_id = $1`, f.tenant).Scan(&outbox); err != nil {
		t.Fatal(err)
	}
	if outbox != 1 {
		t.Errorf("mail_outbox rows = %d, want 1", outbox)
	}
}

// postOutMove creates and posts a one-line out-move of the given type.
func postOutMove(t *testing.T, f accountingFixture, moveType string) AccountMove {
	t.Helper()
	w := workflowHandler(f)
	move := f.move(t, moveType)
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, move.ID, v.ID, 1)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post %s = %d %s", moveType, rec.Code, rec.Body.String())
	}
	return move
}

func TestSendPostedOutRefund(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f) // pdfs == nil, as in the other Send tests

	move := postOutMove(t, f, "out_refund")
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET partner_email = 'customer@example.com', partner_name = 'Customer' WHERE id = $1`, move.ID); err != nil {
		t.Fatal(err)
	}
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Send posted out_refund = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, move.ID); got.IsSent == nil || !*got.IsSent {
		t.Errorf("IsSent = %v, want true", got.IsSent)
	}
}

func TestSendNoRecipient(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	move := postOutMove(t, f, "out_invoice") // no partner email, no recipient rows
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "VALIDATION_ERROR") {
		t.Fatalf("Send with no recipient = %d %s, want 422 VALIDATION_ERROR", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, move.ID); got.IsSent != nil && *got.IsSent {
		t.Errorf("IsSent = %v, want not sent", got.IsSent)
	}
}

func TestSendUsesRecipientContactEmail(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	move := postOutMove(t, f, "out_invoice") // partner email left empty
	var contactID uuid.UUID
	if err := f.app.DB.QueryRow(f.ctx(), `INSERT INTO contact (tenant_id, name, email) VALUES ($1, 'Recipient', 'recipient@example.com') RETURNING id`,
		f.tenant).Scan(&contactID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.DB.Exec(f.ctx(), `INSERT INTO account_move_recipient (tenant_id, move_id, contact_id) VALUES ($1, $2, $3)`,
		f.tenant, move.ID, contactID); err != nil {
		t.Fatal(err)
	}
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Send with recipient contact = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, move.ID); got.IsSent == nil || !*got.IsSent {
		t.Errorf("IsSent = %v, want true", got.IsSent)
	}
	var to string
	var outbox int
	if err := f.app.DB.QueryRow(f.ctx(), `SELECT to_address FROM mail_outbox WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 1`, f.tenant).Scan(&to); err != nil {
		t.Fatal(err)
	}
	if err := f.app.DB.QueryRow(f.ctx(), `SELECT count(*) FROM mail_outbox WHERE tenant_id = $1`, f.tenant).Scan(&outbox); err != nil {
		t.Fatal(err)
	}
	if to != "recipient@example.com" {
		t.Errorf("mail_outbox to_address = %q, want recipient@example.com", to)
	}
	if outbox != 1 {
		t.Errorf("mail_outbox rows = %d, want 1", outbox)
	}
}

func TestSend_PostedInvoice(t *testing.T) {
	f := newAccountingFixture(t)
	pdfs := &fakePDFs{pdf: []byte("%PDF-fake")}
	w := workflowHandlerWithPDFs(f, pdfs)

	move := postOutMove(t, f, "out_invoice")
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET partner_email = 'customer@example.com', partner_name = 'Customer' WHERE id = $1`, move.ID); err != nil {
		t.Fatal(err)
	}
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Send posted out_invoice = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, move.ID); got.IsSent == nil || !*got.IsSent {
		t.Errorf("IsSent = %v, want true", got.IsSent)
	}
	var outbox int
	var to string
	if err := f.app.DB.QueryRow(f.ctx(), `SELECT count(*), coalesce(max(to_address), '') FROM mail_outbox WHERE tenant_id = $1`, f.tenant).Scan(&outbox, &to); err != nil {
		t.Fatal(err)
	}
	if outbox != 1 || to != "customer@example.com" {
		t.Errorf("mail_outbox = %d rows to %q, want 1 to customer@example.com", outbox, to)
	}
	// The sent PDF is archived (Record) and announced after the commit.
	want := "accounting.invoice/" + move.ID.String() + " -> customer@example.com"
	if len(pdfs.recorded) != 1 || pdfs.recorded[0] != want {
		t.Errorf("recorded archive entries = %v, want [%s]", pdfs.recorded, want)
	}
	if pdfs.announced != 1 {
		t.Errorf("announced = %d, want 1", pdfs.announced)
	}
}

func TestSend_RefusesDraftAndBill(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	draft := f.move(t, "out_invoice")
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, draft.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_SENDABLE") {
		t.Fatalf("Send draft out_invoice = %d %s, want 409 NOT_SENDABLE", rec.Code, rec.Body.String())
	}

	bill := billMove(t, f, "in_invoice", uuid.New(), "SUP-1") // posted below, but not an out-move
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, bill.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post in_invoice = %d %s", rec.Code, rec.Body.String())
	}
	rec = serveAccounting(t, w.Send, http.MethodPost, "", f.identity, bill.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_SENDABLE") {
		t.Fatalf("Send posted in_invoice = %d %s, want 409 NOT_SENDABLE", rec.Code, rec.Body.String())
	}
}

func TestSend_FallsBackToPartnerContactEmail(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	var partnerID uuid.UUID
	if err := f.app.DB.QueryRow(f.ctx(), `INSERT INTO contact (tenant_id, name, email) VALUES ($1, 'Partner Contact', 'partner-contact@example.com') RETURNING id`,
		f.tenant).Scan(&partnerID); err != nil {
		t.Fatal(err)
	}
	move := postOutMove(t, f, "out_invoice") // partner_email left empty
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET partner_id = $2, partner_name = 'Partner' WHERE id = $1`, move.ID, partnerID); err != nil {
		t.Fatal(err)
	}
	rec := serveAccounting(t, w.Send, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Send with partner contact email fallback = %d %s, want 200", rec.Code, rec.Body.String())
	}
	var to string
	if err := f.app.DB.QueryRow(f.ctx(), `SELECT to_address FROM mail_outbox WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 1`, f.tenant).Scan(&to); err != nil {
		t.Fatal(err)
	}
	if to != "partner-contact@example.com" {
		t.Errorf("mail_outbox to_address = %q, want partner-contact@example.com", to)
	}
}

func TestReversePostedInvoice(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	vat := f.tax(t, "VAT 20%", "sale", 0.2)
	f.linkCustomerTax(t, p.ID, vat.ID)
	lineID := addLine(t, f, move.ID, v.ID, 2)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s", rec.Code, rec.Body.String())
	}

	rec := serveAccounting(t, w.Reverse, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusCreated {
		t.Fatalf("Reverse = %d %s, want 201", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode reverse response: %v", err)
	}
	created, err := uuid.Parse(body["id"].(string))
	if err != nil {
		t.Fatalf("reverse response id: %v", err)
	}
	got := f.moveByID(t, created)
	if got.MoveType != "out_refund" || got.State != "draft" {
		t.Errorf("reversed move = %s/%s, want out_refund/draft", got.MoveType, got.State)
	}
	if got.ReversedMoveID == nil || *got.ReversedMoveID != move.ID {
		t.Errorf("ReversedMoveID = %v, want %v", got.ReversedMoveID, move.ID)
	}
	lines, err := orm.MustRepo[AccountMoveLine](f.app.DB).FindAll(f.ctx(),
		orm.Cond("move_id = $1 AND tenant_id = $2", created, f.tenant))
	if err != nil {
		t.Fatalf("read reversed lines: %v", err)
	}
	if len(lines) != 1 {
		t.Fatalf("reversed lines = %d, want 1", len(lines))
	}
	if lines[0].PriceLocked == nil || !*lines[0].PriceLocked {
		t.Errorf("reversed line PriceLocked = %v, want true", lines[0].PriceLocked)
	}
	if lines[0].VariantID != v.ID || lines[0].Quantity != 2 || lines[0].UnitPrice != 100 {
		t.Errorf("reversed line = %+v, want variant %v qty 2 price 100", lines[0], v.ID)
	}
	if _ = lineID; len(f.links(t, lines[0].ID)) != 1 || f.links(t, lines[0].ID)[0].TaxID != vat.ID {
		t.Errorf("reversed line tax links = %+v, want one link to %v", f.links(t, lines[0].ID), vat.ID)
	}
}

func TestRepriceOutDraftOnly(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	inMove := f.move(t, "in_invoice")
	rec := serveAccounting(t, w.Reprice, http.MethodPost, "", f.identity, inMove.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_OUT_MOVE") {
		t.Fatalf("Reprice in_invoice = %d %s, want 409 NOT_OUT_MOVE", rec.Code, rec.Body.String())
	}

	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	lineID := addLine(t, f, move.ID, v.ID, 1)
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE product SET unit_price = 120 WHERE id = $1`, p.ID); err != nil {
		t.Fatal(err)
	}
	rec = serveAccounting(t, w.Reprice, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Reprice draft = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.lineByID(t, lineID); got.UnitPrice != 120 {
		t.Errorf("UnitPrice after Reprice = %v, want 120", got.UnitPrice)
	}

	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s", rec.Code, rec.Body.String())
	}
	rec = serveAccounting(t, w.Reprice, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_DRAFT") {
		t.Fatalf("Reprice posted = %d %s, want 409 NOT_DRAFT", rec.Code, rec.Body.String())
	}
}

// billMove creates a draft in_* move with one line, the given partner and
// vendor reference, ready to post.
func billMove(t *testing.T, f accountingFixture, moveType string, partner uuid.UUID, vendorRef string) AccountMove {
	t.Helper()
	move := f.move(t, moveType)
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, move.ID, v.ID, 1)
	if _, err := f.app.DB.Exec(f.ctx(),
		`UPDATE account_move SET partner_id = $2, vendor_reference = $3 WHERE id = $1`,
		move.ID, partner, vendorRef); err != nil {
		t.Fatal(err)
	}
	return f.moveByID(t, move.ID)
}

func errorCodeAndFields(t *testing.T, rec *httptest.ResponseRecorder) (string, []string) {
	t.Helper()
	var body struct {
		Error struct {
			Code   string   `json:"code"`
			Fields []string `json:"fields"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error envelope: %v (body %s)", err, rec.Body.String())
	}
	return body.Error.Code, body.Error.Fields
}

func TestReverse_Bill(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	partner := uuid.New()
	move := billMove(t, f, "in_invoice", partner, "SUP-42")
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post in_invoice = %d %s", rec.Code, rec.Body.String())
	}

	rec := serveAccounting(t, w.Reverse, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusCreated {
		t.Fatalf("Reverse = %d %s, want 201", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode reverse response: %v", err)
	}
	created, err := uuid.Parse(body["id"].(string))
	if err != nil {
		t.Fatalf("reverse response id: %v", err)
	}
	got := f.moveByID(t, created)
	if got.MoveType != "in_refund" || got.State != "draft" {
		t.Errorf("reversed move = %s/%s, want in_refund/draft", got.MoveType, got.State)
	}
	if got.ReversedMoveID == nil || *got.ReversedMoveID != move.ID {
		t.Errorf("ReversedMoveID = %v, want %v", got.ReversedMoveID, move.ID)
	}
	if got.PartnerID == nil || *got.PartnerID != partner {
		t.Errorf("reversed PartnerID = %v, want %v", got.PartnerID, partner)
	}
	lines, err := orm.MustRepo[AccountMoveLine](f.app.DB).FindAll(f.ctx(),
		orm.Cond("move_id = $1 AND tenant_id = $2", created, f.tenant))
	if err != nil {
		t.Fatalf("read reversed lines: %v", err)
	}
	if len(lines) != 1 || lines[0].PriceLocked == nil || !*lines[0].PriceLocked {
		t.Errorf("reversed lines = %+v, want one price-locked line", lines)
	}
}

func TestReverse_RefusesDraftAndRefund(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	draft := f.move(t, "out_invoice")
	rec := serveAccounting(t, w.Reverse, http.MethodPost, "", f.identity, draft.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_REVERSIBLE") {
		t.Fatalf("Reverse draft = %d %s, want 409 NOT_REVERSIBLE", rec.Code, rec.Body.String())
	}

	refund := postOutMove(t, f, "out_refund")
	rec = serveAccounting(t, w.Reverse, http.MethodPost, "", f.identity, refund.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_REVERSIBLE") {
		t.Fatalf("Reverse posted refund = %d %s, want 409 NOT_REVERSIBLE", rec.Code, rec.Body.String())
	}
}

func TestPostBill_RequiresPartner(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)

	for _, moveType := range []string{"in_invoice", "in_refund"} {
		move := f.move(t, moveType)
		p := f.product(t, 100)
		v := f.variant(t, p.ID)
		addLine(t, f, move.ID, v.ID, 1)
		rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String())
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("Post %s without partner = %d %s, want 422", moveType, rec.Code, rec.Body.String())
		}
		code, fields := errorCodeAndFields(t, rec)
		if code != "VALIDATION_ERROR" {
			t.Errorf("Post %s without partner code = %q, want VALIDATION_ERROR", moveType, code)
		}
		if len(fields) != 1 || fields[0] != "partner_id" {
			t.Errorf("Post %s without partner fields = %v, want [partner_id]", moveType, fields)
		}
		if got := f.moveByID(t, move.ID); got.State != "draft" {
			t.Errorf("Post %s without partner State = %q, want draft (unchanged)", moveType, got.State)
		}
	}

	// The same bill posts once a partner is set.
	move := f.move(t, "in_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	addLine(t, f, move.ID, v.ID, 1)
	partner := uuid.New()
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET partner_id = $2 WHERE id = $1`, move.ID, partner); err != nil {
		t.Fatal(err)
	}
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post in_invoice with partner = %d %s, want 200", rec.Code, rec.Body.String())
	}
}

func TestPostBill_DuplicateVendorReference(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	partner := uuid.New()

	first := billMove(t, f, "in_invoice", partner, "SUP-1")
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, first.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post first bill = %d %s", rec.Code, rec.Body.String())
	}

	second := billMove(t, f, "in_invoice", partner, "SUP-1")
	rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, second.ID.String())
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "DUPLICATE_VENDOR_REFERENCE") {
		t.Fatalf("Post duplicate vendor_reference = %d %s, want 409 DUPLICATE_VENDOR_REFERENCE", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, second.ID); got.State != "draft" {
		t.Errorf("duplicate State = %q, want draft (unchanged)", got.State)
	}

	// The same reference for a different partner, and a different reference
	// for the same partner, both post.
	otherPartner := billMove(t, f, "in_invoice", uuid.New(), "SUP-1")
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, otherPartner.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post same reference, other partner = %d %s, want 200", rec.Code, rec.Body.String())
	}
	otherRef := billMove(t, f, "in_invoice", partner, "SUP-2")
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, otherRef.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post other reference, same partner = %d %s, want 200", rec.Code, rec.Body.String())
	}

	// A still-draft bill with the reference blocks a second posting too:
	// the rule covers every non-cancelled move, not only posted ones.
	draftPartner := uuid.New()
	_ = billMove(t, f, "in_invoice", draftPartner, "SUP-DRAFT")
	draftSecond := billMove(t, f, "in_invoice", draftPartner, "SUP-DRAFT")
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, draftSecond.ID.String()); rec.Code != http.StatusConflict || !contains(rec.Body.String(), "DUPLICATE_VENDOR_REFERENCE") {
		t.Fatalf("Post duplicate of draft bill = %d %s, want 409 DUPLICATE_VENDOR_REFERENCE", rec.Code, rec.Body.String())
	}

	// An empty vendor_reference never collides.
	empty1 := billMove(t, f, "in_invoice", partner, "")
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, empty1.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post empty vendor_reference = %d %s, want 200", rec.Code, rec.Body.String())
	}

	// Cancelling the first bill frees its reference.
	if rec := serveAccounting(t, w.Cancel, http.MethodPost, "", f.identity, first.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Cancel first bill = %d %s", rec.Code, rec.Body.String())
	}
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, second.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post duplicate after cancel = %d %s, want 200", rec.Code, rec.Body.String())
	}
}

func TestPostBill_DefaultsDueDateToIssueDate(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	partner := uuid.New()

	issue := time.Date(2026, 1, 15, 10, 30, 0, 0, time.UTC)
	move := billMove(t, f, "in_invoice", partner, "SUP-9")
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET issue_date = $2, due_date = NULL WHERE id = $1`, move.ID, issue); err != nil {
		t.Fatal(err)
	}
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post bill = %d %s", rec.Code, rec.Body.String())
	}
	got := f.moveByID(t, move.ID)
	if got.DueDate == nil || !sameDay(*got.DueDate, issue) {
		t.Errorf("DueDate = %v, want issue date %v", got.DueDate, issue)
	}

	// An explicit due_date is kept.
	due := time.Date(2026, 2, 15, 10, 30, 0, 0, time.UTC)
	second := billMove(t, f, "in_invoice", partner, "SUP-10")
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET issue_date = $2, due_date = $3 WHERE id = $1`, second.ID, issue, due); err != nil {
		t.Fatal(err)
	}
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, second.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post bill with due date = %d %s", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, second.ID); got.DueDate == nil || !sameDay(*got.DueDate, due) {
		t.Errorf("explicit DueDate = %v, want %v", got.DueDate, due)
	}
}

func TestCreateMoveExported(t *testing.T) {
	f := newAccountingFixture(t)
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	vat := f.tax(t, "VAT 20%", "sale", 0.2)
	f.linkCustomerTax(t, p.ID, vat.ID)

	id, err := CreateMove(context.Background(), f.app.DB, MoveRequest{
		MoveType: "out_invoice", CompanyID: f.company,
		PartnerName: "Customer", Subject: "Order 1",
		Lines: []MoveRequestLine{{VariantID: v.ID, Quantity: 2}},
	})
	if err != nil {
		t.Fatalf("CreateMove: %v", err)
	}
	got := f.moveByID(t, id)
	if got.State != "draft" || got.Number != "" || got.PaymentState != "not_paid" {
		t.Errorf("move = state %q number %q payment_state %q, want draft/empty/not_paid", got.State, got.Number, got.PaymentState)
	}
	if got.MoveType != "out_invoice" || got.CompanyID != f.company || got.PartnerName != "Customer" || got.Subject != "Order 1" {
		t.Errorf("move header = %+v", got)
	}
	if got.AmountUntaxed == nil || !almostEqual(*got.AmountUntaxed, 200) ||
		got.AmountTax == nil || !almostEqual(*got.AmountTax, 40) ||
		got.AmountTotal == nil || !almostEqual(*got.AmountTotal, 240) ||
		got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 240) {
		t.Errorf("move rollup = %+v, want 200/40/240/240", got)
	}
	lines, err := orm.MustRepo[AccountMoveLine](f.app.DB).FindAll(f.ctx(),
		orm.Cond("move_id = $1 AND tenant_id = $2", id, f.tenant))
	if err != nil {
		t.Fatalf("read created lines: %v", err)
	}
	if len(lines) != 1 || lines[0].UnitPrice != 100 || lines[0].Quantity != 2 {
		t.Fatalf("created lines = %+v, want one qty 2 @ 100", lines)
	}
	if links := f.links(t, lines[0].ID); len(links) != 1 || links[0].TaxID != vat.ID {
		t.Errorf("created line tax links = %+v, want one link to %v", links, vat.ID)
	}
}
