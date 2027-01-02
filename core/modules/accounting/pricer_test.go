package accounting

import (
	"context"
	"net/http"
	"testing"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// stubPricer records its calls and answers from a fixed function.
type stubPricer struct {
	answer func(variantID uuid.UUID, date time.Time) (float64, bool)
	calls  []struct {
		variantID uuid.UUID
		date      time.Time
	}
}

func (s *stubPricer) PriceLine(_ context.Context, _ orm.Executor, _, variantID uuid.UUID, date time.Time) (float64, bool) {
	s.calls = append(s.calls, struct {
		variantID uuid.UUID
		date      time.Time
	}{variantID, date})
	return s.answer(variantID, date)
}

func registerPricer(t *testing.T, p LinePricer) {
	t.Helper()
	prev := linePricer
	RegisterLinePricer(p)
	t.Cleanup(func() { linePricer = prev })
}

func TestRepriceUsesRegisteredLinePricer(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	issue := time.Date(2026, 6, 10, 15, 4, 0, 0, time.UTC)
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE account_move SET issue_date = $2 WHERE id = $1`, move.ID, issue); err != nil {
		t.Fatal(err)
	}
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	lineID := addLine(t, f, move.ID, v.ID, 1)
	// A newer base price: without the pricer the line would reprice to 150.
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE product SET unit_price = 150 WHERE id = $1`, p.ID); err != nil {
		t.Fatal(err)
	}
	pricer := &stubPricer{answer: func(variantID uuid.UUID, date time.Time) (float64, bool) {
		if variantID != v.ID {
			return 0, false
		}
		return 80, true
	}}
	registerPricer(t, pricer)

	rec := serveAccounting(t, w.Reprice, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Reprice = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.lineByID(t, lineID); got.UnitPrice != 80 {
		t.Errorf("UnitPrice = %v, want 80 from the pricer, not the 150 base", got.UnitPrice)
	}
	if len(pricer.calls) != 1 || pricer.calls[0].variantID != v.ID {
		t.Fatalf("pricer calls = %+v, want one call for variant %v", pricer.calls, v.ID)
	}
	gotDate := pricer.calls[0].date
	if gotDate.Year() != issue.Year() || gotDate.Month() != issue.Month() || gotDate.Day() != issue.Day() {
		t.Errorf("pricer date = %v, want the move's issue date %v", gotDate, issue)
	}
}

func TestRepriceFallsBackToBaseWhenPricerHasNoMatch(t *testing.T) {
	f := newAccountingFixture(t)
	w := workflowHandler(f)
	move := f.move(t, "out_invoice")
	p := f.product(t, 100)
	v := f.variant(t, p.ID)
	lineID := addLine(t, f, move.ID, v.ID, 1)
	if _, err := f.app.DB.Exec(f.ctx(), `UPDATE product SET unit_price = 120 WHERE id = $1`, p.ID); err != nil {
		t.Fatal(err)
	}
	registerPricer(t, &stubPricer{answer: func(uuid.UUID, time.Time) (float64, bool) { return 0, false }})

	rec := serveAccounting(t, w.Reprice, http.MethodPost, "", f.identity, move.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("Reprice = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if got := f.lineByID(t, lineID); got.UnitPrice != 120 {
		t.Errorf("UnitPrice = %v, want 120 (variant base price fallback)", got.UnitPrice)
	}
}
