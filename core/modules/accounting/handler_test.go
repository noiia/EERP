package accounting

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"core/orm"

	"github.com/google/uuid"
)

func TestCreateMoveLineSnapshotsVariantAndTaxes(t *testing.T) {
	f := newAccountingFixture(t)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	vat := f.tax(t, "VAT 20%", "sale", 0.2)
	f.linkCustomerTax(t, p.ID, vat.ID)

	body := `{"move_id":"` + move.ID.String() + `","variant_id":"` + v.ID.String() + `","quantity":2}`
	rec := serveAccounting(t, f.handler.CreateMoveLine, http.MethodPost, body, f.identity, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreateMoveLine = %d %s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	lineID, err := uuid.Parse(created["id"].(string))
	if err != nil {
		t.Fatalf("response id: %v", err)
	}
	line := f.lineByID(t, lineID)
	if line.Name != "Widget Standard" {
		t.Errorf("Name = %q, want variant name", line.Name)
	}
	if line.UnitPrice != 100 {
		t.Errorf("UnitPrice = %v, want 100", line.UnitPrice)
	}
	if !almostEqual(line.Subtotal, 200) || !almostEqual(line.Total, 240) {
		t.Errorf("Subtotal/Total = %v/%v, want 200/240", line.Subtotal, line.Total)
	}
	links := f.links(t, lineID)
	if len(links) != 1 || links[0].TaxID != vat.ID {
		t.Fatalf("tax links = %+v, want one link to %v", links, vat.ID)
	}
	got := f.moveByID(t, move.ID)
	if got.AmountUntaxed == nil || !almostEqual(*got.AmountUntaxed, 200) ||
		got.AmountTax == nil || !almostEqual(*got.AmountTax, 40) ||
		got.AmountTotal == nil || !almostEqual(*got.AmountTotal, 240) ||
		got.AmountResidual == nil || !almostEqual(*got.AmountResidual, 240) {
		t.Errorf("move rollup = %+v, want 200/40/240/240", got)
	}
}

func TestCreateMoveLineUsesVendorTaxesForInMoves(t *testing.T) {
	f := newAccountingFixture(t)
	move := f.move(t, "in_invoice")
	p := f.product(t, 50)
	v := f.variant(t, p.ID)
	customer := f.tax(t, "Customer 20%", "sale", 0.2)
	vendor := f.tax(t, "Vendor 10%", "purchase", 0.1)
	f.linkCustomerTax(t, p.ID, customer.ID)
	f.linkVendorTax(t, p.ID, vendor.ID)

	body := `{"move_id":"` + move.ID.String() + `","variant_id":"` + v.ID.String() + `","quantity":1}`
	rec := serveAccounting(t, f.handler.CreateMoveLine, http.MethodPost, body, f.identity, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreateMoveLine = %d %s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	lineID, _ := uuid.Parse(created["id"].(string))
	links := f.links(t, lineID)
	if len(links) != 1 || links[0].TaxID != vendor.ID {
		t.Fatalf("tax links = %+v, want only vendor tax %v", links, vendor.ID)
	}
	if line := f.lineByID(t, lineID); !almostEqual(line.Total, 55) {
		t.Errorf("Total = %v, want 55 (vendor tax only)", line.Total)
	}
}

func TestUpdateMoveLineHonoursExplicitTaxIDs(t *testing.T) {
	f := newAccountingFixture(t)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	vat := f.tax(t, "VAT 20%", "sale", 0.2)
	other := f.tax(t, "Other 10%", "sale", 0.1)
	f.linkCustomerTax(t, p.ID, vat.ID)

	lineID := addLine(t, f, move.ID, v.ID, 1)
	if links := f.links(t, lineID); len(links) != 1 || links[0].TaxID != vat.ID {
		t.Fatalf("initial links = %+v, want product tax %v", links, vat.ID)
	}

	// Explicit tax_ids replace the product taxes, same variant.
	body := `{"variant_id":"` + v.ID.String() + `","quantity":1,"tax_ids":["` + other.ID.String() + `"]}`
	rec := serveAccounting(t, f.handler.UpdateMoveLine, http.MethodPut, body, f.identity, lineID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("UpdateMoveLine tax_ids = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if links := f.links(t, lineID); len(links) != 1 || links[0].TaxID != other.ID {
		t.Fatalf("links after tax_ids = %+v, want only %v", links, other.ID)
	}
	if line := f.lineByID(t, lineID); !almostEqual(line.Total, 110) {
		t.Errorf("Total = %v, want 110", line.Total)
	}

	// An explicit empty list detaches all taxes.
	rec = serveAccounting(t, f.handler.UpdateMoveLine, http.MethodPut,
		`{"variant_id":"`+v.ID.String()+`","quantity":1,"tax_ids":[]}`, f.identity, lineID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("UpdateMoveLine empty tax_ids = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if links := f.links(t, lineID); len(links) != 0 {
		t.Fatalf("links after empty tax_ids = %+v, want none", links)
	}
	if line := f.lineByID(t, lineID); !almostEqual(line.Total, 100) {
		t.Errorf("Total = %v, want 100", line.Total)
	}

	// An unknown tax id is a 422 and leaves the links alone.
	rec = serveAccounting(t, f.handler.UpdateMoveLine, http.MethodPut,
		`{"variant_id":"`+v.ID.String()+`","quantity":1,"tax_ids":["`+uuid.NewString()+`"]}`, f.identity, lineID.String())
	if rec.Code != http.StatusUnprocessableEntity || !contains(rec.Body.String(), "VALIDATION_ERROR") {
		t.Fatalf("UpdateMoveLine unknown tax = %d %s, want 422 VALIDATION_ERROR", rec.Code, rec.Body.String())
	}
	if links := f.links(t, lineID); len(links) != 0 {
		t.Fatalf("links after refused update = %+v, want none", links)
	}
}

func TestMoveLineWriteOnPostedMoveRefused(t *testing.T) {
	f := newAccountingFixture(t)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET state = 'posted' WHERE id = $1`, move.ID); err != nil {
		t.Fatal(err)
	}
	body := `{"move_id":"` + move.ID.String() + `","variant_id":"` + v.ID.String() + `","quantity":1}`
	rec := serveAccounting(t, f.handler.CreateMoveLine, http.MethodPost, body, f.identity, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("CreateMoveLine on posted move = %d %s, want 409", rec.Code, rec.Body.String())
	}
	if !contains(rec.Body.String(), "NOT_DRAFT") {
		t.Errorf("body %s does not contain NOT_DRAFT", rec.Body.String())
	}
}

func TestDeleteMoveOnlyDraft(t *testing.T) {
	f := newAccountingFixture(t)
	posted := f.move(t, "out_invoice")
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET state = 'posted' WHERE id = $1`, posted.ID); err != nil {
		t.Fatal(err)
	}
	rec := serveAccounting(t, f.handler.DeleteMove, http.MethodDelete, "", f.identity, posted.ID.String())
	if rec.Code != http.StatusConflict {
		t.Fatalf("DeleteMove posted = %d %s, want 409", rec.Code, rec.Body.String())
	}
	if !contains(rec.Body.String(), "NOT_DRAFT") {
		t.Errorf("body %s does not contain NOT_DRAFT", rec.Body.String())
	}

	draft := f.move(t, "out_invoice")
	rec = serveAccounting(t, f.handler.DeleteMove, http.MethodDelete, "", f.identity, draft.ID.String())
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DeleteMove draft = %d %s, want 204", rec.Code, rec.Body.String())
	}
	if _, err := orm.MustRepo[AccountMove](f.app.DB).FindOne(f.ctx(),
		orm.Cond("id = $1 AND tenant_id = $2", draft.ID, f.tenant)); err == nil {
		t.Error("draft move still readable after delete (soft-delete expected)")
	}
}

func TestOnLinesChangedCalledOnLineWrite(t *testing.T) {
	f := newAccountingFixture(t)
	var gotMove uuid.UUID
	var gotTenant uuid.UUID
	OnLinesChanged(func(_ context.Context, _ orm.Executor, tenant, moveID uuid.UUID) error {
		gotTenant, gotMove = tenant, moveID
		return nil
	})

	move := f.move(t, "out_invoice")
	p := f.product(t, 10)
	v := f.variant(t, p.ID)
	body := `{"move_id":"` + move.ID.String() + `","variant_id":"` + v.ID.String() + `","quantity":1}`
	rec := serveAccounting(t, f.handler.CreateMoveLine, http.MethodPost, body, f.identity, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("CreateMoveLine = %d %s", rec.Code, rec.Body.String())
	}
	if gotMove != move.ID || gotTenant != f.tenant {
		t.Errorf("OnLinesChanged fired with move=%v tenant=%v, want %v/%v", gotMove, gotTenant, move.ID, f.tenant)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
