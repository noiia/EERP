package accounting

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"core/internal/auth"
	"core/orm/access"

	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// postedMove builds a move of the given type with one line priced at price
// and posts it, so its amount_total is price * qty (no taxes linked).
func postedMove(t *testing.T, f accountingFixture, moveType string, price float64, qty int) AccountMove {
	t.Helper()
	move := f.move(t, moveType)
	p := f.product(t, price)
	v := f.variant(t, p.ID)
	addLine(t, f, move.ID, v.ID, qty)
	if rec := serveAccounting(t, workflowHandler(f).Post, http.MethodPost, "", f.identity, move.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post = %d %s", rec.Code, rec.Body.String())
	}
	return f.moveByID(t, move.ID)
}

func createPayment(t *testing.T, f accountingFixture, moveID uuid.UUID, amount float64, extra string) *httptest.ResponseRecorder {
	t.Helper()
	body := fmt.Sprintf(`{"move_id":%q,"amount":%v,"method":"cash"%s}`, moveID, amount, extra)
	return serveAccounting(t, f.handler.CreatePayment, http.MethodPost, body, f.identity, "")
}

func paymentIDFrom(t *testing.T, rec *httptest.ResponseRecorder) uuid.UUID {
	t.Helper()
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created payment: %v", err)
	}
	id, err := uuid.Parse(created["id"].(string))
	if err != nil {
		t.Fatalf("created payment id: %v", err)
	}
	return id
}

func (f accountingFixture) paymentByID(t *testing.T, id uuid.UUID) AccountPayment {
	t.Helper()
	p, err := orm.MustRepo[AccountPayment](f.app.DB).FindOne(f.ctx(),
		orm.Cond("id = $1 AND tenant_id = $2", id, f.tenant))
	if err != nil {
		t.Fatalf("read payment: %v", err)
	}
	return p
}

func TestCreatePaymentPartialThenPaid(t *testing.T) {
	f := newAccountingFixture(t)
	move := postedMove(t, f, "out_invoice", 120, 1)
	if move.AmountTotal == nil || !almostEqual(*move.AmountTotal, 120) {
		t.Fatalf("posted total = %v, want 120", move.AmountTotal)
	}

	rec := createPayment(t, f, move.ID, 50, fmt.Sprintf(`, "company_id": %q`, uuid.New()))
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreatePayment 50 = %d %s, want 201", rec.Code, rec.Body.String())
	}
	payment := f.paymentByID(t, paymentIDFrom(t, rec))
	if payment.CompanyID != f.company {
		t.Errorf("payment CompanyID = %v, want move's company %v (not the body)", payment.CompanyID, f.company)
	}
	if payment.Amount != 50 || payment.Method != "cash" || payment.Date == nil {
		t.Errorf("payment = %+v, want amount 50, method cash, date set", payment)
	}
	got := f.moveByID(t, move.ID)
	if got.PaymentState != "partial" {
		t.Errorf("PaymentState = %q, want partial", got.PaymentState)
	}
	if got.AmountPaid == nil || !almostEqual(*got.AmountPaid, 50) {
		t.Errorf("AmountPaid = %v, want 50", got.AmountPaid)
	}
	if got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 70) {
		t.Errorf("AmountResidual = %v, want 70", got.AmountResidual)
	}

	rec = createPayment(t, f, move.ID, 70, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreatePayment 70 = %d %s, want 201", rec.Code, rec.Body.String())
	}
	got = f.moveByID(t, move.ID)
	if got.PaymentState != "paid" {
		t.Errorf("PaymentState = %q, want paid", got.PaymentState)
	}
	if got.AmountPaid == nil || !almostEqual(*got.AmountPaid, 120) {
		t.Errorf("AmountPaid = %v, want 120", got.AmountPaid)
	}
	if got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 0) {
		t.Errorf("AmountResidual = %v, want 0", got.AmountResidual)
	}
}

func TestCreatePaymentNotPosted(t *testing.T) {
	f := newAccountingFixture(t)
	move := f.move(t, "out_invoice")
	rec := createPayment(t, f, move.ID, 10, "")
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "NOT_POSTED") {
		t.Fatalf("CreatePayment on draft = %d %s, want 409 NOT_POSTED", rec.Code, rec.Body.String())
	}
}

func TestCreatePaymentOverpaymentAndZero(t *testing.T) {
	f := newAccountingFixture(t)
	move := postedMove(t, f, "out_invoice", 120, 1)

	rec := createPayment(t, f, move.ID, 121, "")
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "OVERPAYMENT") {
		t.Fatalf("CreatePayment 121 = %d %s, want 422 OVERPAYMENT", rec.Code, rec.Body.String())
	}
	rec = createPayment(t, f, move.ID, 0, "")
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "VALIDATION_ERROR") {
		t.Fatalf("CreatePayment 0 = %d %s, want 422 VALIDATION_ERROR", rec.Code, rec.Body.String())
	}
	rec = createPayment(t, f, move.ID, -5, "")
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "VALIDATION_ERROR") {
		t.Fatalf("CreatePayment -5 = %d %s, want 422 VALIDATION_ERROR", rec.Code, rec.Body.String())
	}
	// A failed payment must not have changed the move.
	if got := f.moveByID(t, move.ID); got.PaymentState != "not_paid" ||
		got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 120) {
		t.Errorf("move after refused payments = %+v, want not_paid/residual 120", got)
	}
}

func TestPaymentOnCreditNote(t *testing.T) {
	f := newAccountingFixture(t)
	move := postedMove(t, f, "out_refund", 120, 1)
	rec := createPayment(t, f, move.ID, 120, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreatePayment on out_refund = %d %s, want 201", rec.Code, rec.Body.String())
	}
	got := f.moveByID(t, move.ID)
	if got.PaymentState != "paid" || got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 0) {
		t.Errorf("credit note after payment = %+v, want paid/residual 0", got)
	}
}

func TestDeletePaymentRecomputes(t *testing.T) {
	f := newAccountingFixture(t)
	move := postedMove(t, f, "out_invoice", 120, 1)
	rec := createPayment(t, f, move.ID, 120, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreatePayment = %d %s, want 201", rec.Code, rec.Body.String())
	}
	paymentID := paymentIDFrom(t, rec)

	rec = serveAccounting(t, f.handler.DeletePayment, http.MethodDelete, "", f.identity, paymentID.String())
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DeletePayment = %d %s, want 204", rec.Code, rec.Body.String())
	}
	got := f.moveByID(t, move.ID)
	if got.PaymentState != "not_paid" {
		t.Errorf("PaymentState = %q, want not_paid", got.PaymentState)
	}
	if got.AmountPaid == nil || !almostEqual(*got.AmountPaid, 0) {
		t.Errorf("AmountPaid = %v, want 0", got.AmountPaid)
	}
	if got.AmountResidual == nil || got.AmountTotal == nil || !almostEqual(*got.AmountResidual, *got.AmountTotal) {
		t.Errorf("AmountResidual = %v, want AmountTotal %v", got.AmountResidual, got.AmountTotal)
	}
	if _, err := orm.MustRepo[AccountPayment](f.app.DB).FindOne(f.ctx(),
		orm.Cond("id = $1 AND tenant_id = $2", paymentID, f.tenant)); err == nil {
		t.Error("payment still readable after delete (soft-delete expected)")
	}
}

// Two payments for the full residual racing each other: the move row lock
// serializes them, so exactly one succeeds and the residual never goes
// negative.
func TestConcurrentPaymentsDoNotOverpay(t *testing.T) {
	f := newAccountingFixture(t)
	move := postedMove(t, f, "out_invoice", 120, 1)

	body := fmt.Sprintf(`{"move_id":%q,"amount":120,"method":"cash"}`, move.ID)
	codes := make([]int, 2)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			e := echo.New()
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req = req.WithContext(access.WithTenant(auth.SetIdentity(req.Context(), f.identity), f.identity.TenantID))
			rec := httptest.NewRecorder()
			c := e.NewContext(req, rec)
			if err := f.handler.CreatePayment(c); err != nil {
				e.HTTPErrorHandler(c, err)
			}
			codes[i] = rec.Code
		}()
	}
	wg.Wait()

	created, refused := 0, 0
	for _, code := range codes {
		switch code {
		case http.StatusCreated:
			created++
		case http.StatusUnprocessableEntity:
			refused++
		default:
			t.Errorf("concurrent CreatePayment = %d, want 201 or 422", code)
		}
	}
	if created != 1 || refused != 1 {
		t.Fatalf("concurrent payments: %d created, %d refused, want 1/1 (codes %v)", created, refused, codes)
	}
	got := f.moveByID(t, move.ID)
	if got.PaymentState != "paid" || got.AmountPaid == nil || !almostEqual(*got.AmountPaid, 120) ||
		got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 0) {
		t.Errorf("move after race = %+v, want paid/120/0", got)
	}
	payments, err := orm.MustRepo[AccountPayment](f.app.DB).FindAll(f.ctx(),
		orm.Cond("move_id = $1 AND tenant_id = $2", move.ID, f.tenant))
	if err != nil || len(payments) != 1 {
		t.Fatalf("payments = %+v, err %v, want exactly 1", payments, err)
	}
}

func TestPaymentUpdateRejected(t *testing.T) {
	f := newAccountingFixture(t)
	rec := serveAccounting(t, f.handler.RejectPaymentUpdate, http.MethodPut,
		`{"amount": 1}`, f.identity, uuid.NewString())
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("PUT account_payment = %d %s, want 405", rec.Code, rec.Body.String())
	}
}

func TestRegisterPaymentExported(t *testing.T) {
	f := newAccountingFixture(t)
	move := postedMove(t, f, "out_invoice", 120, 1)

	if err := RegisterPayment(context.Background(), f.app.DB, f.tenant, move.ID, 10, "bogus", "", nil); err == nil {
		t.Fatal("RegisterPayment with invalid method = nil error, want validation error")
	}
	if err := RegisterPayment(context.Background(), f.app.DB, f.tenant, move.ID, 130, "card", "", nil); err == nil {
		t.Fatal("RegisterPayment over residual = nil error, want overpayment error")
	}
	if err := RegisterPayment(context.Background(), f.app.DB, f.tenant, move.ID, 40, "card", "ref-1", nil); err != nil {
		t.Fatalf("RegisterPayment = %v", err)
	}
	got := f.moveByID(t, move.ID)
	if got.PaymentState != "partial" || got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 80) {
		t.Errorf("move after RegisterPayment = %+v, want partial/residual 80", got)
	}
	payments, err := orm.MustRepo[AccountPayment](f.app.DB).FindAll(f.ctx(),
		orm.Cond("move_id = $1 AND tenant_id = $2", move.ID, f.tenant))
	if err != nil || len(payments) != 1 {
		t.Fatalf("payments = %+v, err %v, want exactly 1", payments, err)
	}
	if payments[0].Date == nil || payments[0].Method != "card" || payments[0].Reference != "ref-1" ||
		payments[0].CompanyID != f.company {
		t.Errorf("payment = %+v, want date defaulted, card/ref-1, move's company", payments[0])
	}
}
