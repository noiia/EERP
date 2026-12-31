package accounting

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"core/orm"
	ormserver "core/orm/server"

	"github.com/google/uuid"
)

// httpCreateMove POSTs through InitializeOnCreate wrapping the real generic
// Create, exactly as app.go mounts it, so read-only stripping by
// ValidateRequest is exercised end to end.
func httpCreateMove(t *testing.T, f accountingFixture, body string) *httptest.ResponseRecorder {
	t.Helper()
	generic := ormserver.BuildHandlers(f.app)["account_move"]
	if generic == nil {
		t.Fatal("no generic handler for account_move")
	}
	return serveAccounting(t, f.handler.InitializeOnCreate(generic.Create), http.MethodPost, body, f.identity, "")
}

func httpUpdateMove(t *testing.T, f accountingFixture, id uuid.UUID, body string) *httptest.ResponseRecorder {
	t.Helper()
	generic := ormserver.BuildHandlers(f.app)["account_move"]
	if generic == nil {
		t.Fatal("no generic handler for account_move")
	}
	return serveAccounting(t, f.handler.GuardOnUpdate(generic.Update), http.MethodPut, body, f.identity, id.String())
}

func TestInitializeOnCreateThroughGenericHandler(t *testing.T) {
	f := newAccountingFixture(t)
	// Every non-nullable text field is sent (empty), as the form does;
	// the server-owned fields carry hostile values the middleware must
	// override or the DB defaults must cover.
	body := `{"move_type":"out_invoice","partner_name":"Customer","partner_email":"",` +
		`"partner_address_complement":"","partner_address_street":"","partner_address_zip_code":"",` +
		`"partner_address_city":"","partner_address_state":"","partner_address_country":"",` +
		`"subject":"HTTP create","reference":"","vendor_reference":"","origin_table":"",` +
		`"origin_ref":"","payment_method":"","payment_terms":"","legal_notice":"",` +
		`"state":"posted","number":"INV-HACK","payment_state":"paid","is_sent":true,` +
		`"amount_total":999,"company_id":"` + uuid.NewString() + `"}`
	rec := httpCreateMove(t, f, body)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST account_move = %d %s, want 201", rec.Code, rec.Body.String())
	}
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	id, err := uuid.Parse(created["id"].(string))
	if err != nil {
		t.Fatalf("response id: %v", err)
	}
	got := f.moveByID(t, id)
	if got.MoveType != "out_invoice" {
		t.Errorf("MoveType = %q, want out_invoice", got.MoveType)
	}
	if got.CompanyID != f.company {
		t.Errorf("CompanyID = %v, want active company %v", got.CompanyID, f.company)
	}
	if got.State != "draft" || got.PaymentState != "not_paid" || got.Number != "" {
		t.Errorf("state/payment_state/number = %q/%q/%q, want draft/not_paid/empty", got.State, got.PaymentState, got.Number)
	}
	if got.IsSent == nil || *got.IsSent {
		t.Errorf("IsSent = %v, want false", got.IsSent)
	}
	for name, v := range map[string]*float64{
		"amount_untaxed": got.AmountUntaxed, "amount_tax": got.AmountTax,
		"amount_total": got.AmountTotal, "amount_paid": got.AmountPaid,
		"amount_residual": got.AmountResidual,
	} {
		if v == nil || *v != 0 {
			t.Errorf("%s = %v, want 0 (non-nil)", name, v)
		}
	}
	if got.PartnerName != "Customer" || got.Subject != "HTTP create" {
		t.Errorf("header = %+v, want partner/subject kept", got)
	}
}

func TestInitializeOnCreateRejectsInvalidMoveType(t *testing.T) {
	f := newAccountingFixture(t)
	rec := httpCreateMove(t, f, `{"move_type":"bogus","partner_name":"Customer"}`)
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "VALIDATION_ERROR") {
		t.Fatalf("POST bogus move_type = %d %s, want 422 VALIDATION_ERROR", rec.Code, rec.Body.String())
	}
	rec = httpCreateMove(t, f, `{"partner_name":"Customer"}`)
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "VALIDATION_ERROR") {
		t.Fatalf("POST missing move_type = %d %s, want 422 VALIDATION_ERROR", rec.Code, rec.Body.String())
	}
}

func TestGuardOnUpdateRefusesMoveTypeAndRestoresServerFields(t *testing.T) {
	f := newAccountingFixture(t)
	move := f.move(t, "out_invoice")
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET is_sent = false WHERE id = $1`, move.ID); err != nil {
		t.Fatal(err)
	}

	// A move_type change is refused outright.
	rec := httpUpdateMove(t, f, move.ID, `{"move_type":"in_invoice","subject":"nope"}`)
	if rec.Code != http.StatusConflict || !contains(rec.Body.String(), "CONFLICT") {
		t.Fatalf("PUT move_type change = %d %s, want 409 CONFLICT", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, move.ID); got.MoveType != "out_invoice" || got.Subject != "" {
		t.Errorf("move after refused update = %+v, want unchanged", got)
	}

	// company_id/state/number/amounts in the body are restored from the row.
	rec = httpUpdateMove(t, f, move.ID, `{"move_type":"out_invoice","subject":"updated",`+
		`"company_id":"`+uuid.NewString()+`","state":"posted","number":"INV-999",`+
		`"payment_state":"paid","is_sent":true,"amount_total":999}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT server-field override = %d %s, want 200", rec.Code, rec.Body.String())
	}
	got := f.moveByID(t, move.ID)
	if got.MoveType != "out_invoice" || got.CompanyID != f.company ||
		got.State != "draft" || got.Number != "" || got.PaymentState != "not_paid" {
		t.Errorf("move after update = %+v, want stored server fields restored", got)
	}
	if got.IsSent == nil || *got.IsSent {
		t.Errorf("IsSent = %v, want false", got.IsSent)
	}
	if got.AmountTotal == nil || *got.AmountTotal != 0 {
		t.Errorf("AmountTotal = %v, want 0", got.AmountTotal)
	}
	if got.Subject != "updated" {
		t.Errorf("Subject = %q, want updated", got.Subject)
	}
}

func TestCreateMoveRejectsInvalidMoveType(t *testing.T) {
	f := newAccountingFixture(t)
	if _, err := CreateMove(context.Background(), f.app.DB, MoveRequest{
		MoveType: "bogus", CompanyID: f.company,
	}); err == nil {
		t.Fatal("CreateMove bogus move_type = nil error, want error")
	}
}

func TestPostNumbersFromStoredCompany(t *testing.T) {
	f := newAccountingFixture(t)
	var second uuid.UUID
	if err := f.app.DB.QueryRow(f.ctx(), `INSERT INTO company (tenant_id, name, is_default)
		VALUES ($1, 'Second Co', false) RETURNING id`, f.tenant).Scan(&second); err != nil {
		t.Fatal(err)
	}
	w := workflowHandler(f)
	p := f.product(t, 100)
	v := f.variant(t, p.ID)

	// Consume the active company's first number.
	first := f.move(t, "out_invoice")
	addLine(t, f, first.ID, v.ID, 1)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, first.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post active-company move = %d %s", rec.Code, rec.Body.String())
	}
	wantNumber := fmt.Sprintf("INV-%d-0001", time.Now().Year())
	if got := f.moveByID(t, first.ID); got.Number != wantNumber {
		t.Fatalf("first Number = %q, want %s", got.Number, wantNumber)
	}

	// A move belonging to the second company must take its own sequence's
	// first number, even though the caller's active company is the first.
	zero := 0.0
	isSent := false
	secondMove, err := orm.MustRepo[AccountMove](f.app.DB).Create(f.ctx(), AccountMove{
		TenantID: f.tenant, MoveType: "out_invoice", CompanyID: second,
		State: "draft", PaymentState: "not_paid", IsSent: &isSent,
		AmountUntaxed: &zero, AmountTax: &zero, AmountTotal: &zero,
		AmountPaid: &zero, AmountResidual: &zero,
	})
	if err != nil {
		t.Fatalf("create second-company move: %v", err)
	}
	addLine(t, f, secondMove.ID, v.ID, 1)
	if rec := serveAccounting(t, w.Post, http.MethodPost, "", f.identity, secondMove.ID.String()); rec.Code != http.StatusOK {
		t.Fatalf("Post second-company move = %d %s", rec.Code, rec.Body.String())
	}
	if got := f.moveByID(t, secondMove.ID); got.Number != wantNumber {
		t.Errorf("second-company Number = %q, want %s (its own sequence)", got.Number, wantNumber)
	}
}
