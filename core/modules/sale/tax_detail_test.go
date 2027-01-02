package sale

import (
	"encoding/json"
	"math"
	"net/http"
	"testing"

	"core/modules/accounting"

	"github.com/google/uuid"
)

// Rank by rank: a 0.50 fixed parcel tax at rank 0, then 20% VAT at rank 1 on
// the price plus that tax; the details add up to the line's total.
func TestLineTaxDetails(t *testing.T) {
	parcel := accounting.AccountTax{Name: "Parcel", Kind: "fixed", Amount: 0.5, Rank: 0}
	vat := accounting.AccountTax{Name: "VAT", Kind: "percentage", Rate: 0.2, Rank: 1}
	eco := accounting.AccountTax{Name: "Eco", Kind: "percentage", Rate: 0.1, Rank: 1}
	parcel.ID, vat.ID, eco.ID = uuid.New(), uuid.New(), uuid.New()
	got := lineTaxDetails(10, []accounting.AccountTax{vat, parcel, eco})
	if len(got) != 3 || got[0].Name != "Parcel" || got[0].Tax != 0.5 || got[0].Base != 10 {
		t.Fatalf("details = %+v", got)
	}
	if got[1].Base != 10.5 || math.Abs(got[1].Tax-2.1) > 1e-9 || got[2].Base != 10.5 || math.Abs(got[2].Tax-1.05) > 1e-9 {
		t.Errorf("rank 1 = %+v, %+v, want both on 10.50", got[1], got[2])
	}
	_, total := accounting.ComputeLineTotal(10, []accounting.AccountTax{vat, parcel, eco}, false)
	if sum := 10 + got[0].Tax + got[1].Tax + got[2].Tax; math.Abs(sum-total) > 1e-9 {
		t.Errorf("details sum to %v, the line total is %v", sum, total)
	}
	merged := sumTaxDetails([][]TaxDetail{got, lineTaxDetails(20, []accounting.AccountTax{vat})})
	if len(merged) != 3 || merged[1].Name != "Eco" || merged[2].Name != "VAT" || merged[2].Lines != 2 || math.Abs(merged[2].Tax-6.1) > 1e-9 {
		t.Errorf("merged = %+v", merged)
	}
}

func TestTaxesEndpoint(t *testing.T) {
	f := newWorkflowFixture(t)
	q := f.quote(t, "draft", "ada@example.test", nil, 1)
	rec := serveAs(t, f.h.TaxesQuote, http.MethodGet, "", f.identity, q.ID.String())
	if rec.Code != http.StatusOK {
		t.Fatalf("taxes = %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Subtotal, Total float64
		Taxes           []TaxDetail
	}
	must(t, json.Unmarshal(rec.Body.Bytes(), &out))
	if out.Subtotal != 200 || out.Total != 240 || len(out.Taxes) != 1 || out.Taxes[0].Tax != 40 || out.Taxes[0].Base != 200 {
		t.Errorf("taxes = %+v", out)
	}
	if rec := serveAs(t, f.h.TaxesQuote, http.MethodGet, "", f.identity, uuid.NewString()); rec.Code != http.StatusNotFound {
		t.Errorf("unknown quote = %d, want 404", rec.Code)
	}
}

func TestFormatTotal_FollowsCurrencyDigits(t *testing.T) {
	v := 1234.5
	for _, tt := range []struct {
		total    *float64
		currency string
		decimals int
		want     string
	}{{&v, "EUR", 2, "1234.50 EUR"}, {&v, "JPY", 0, "1235 JPY"}, {nil, "", 3, "0.000"}} {
		if got := formatTotal(tt.total, tt.currency, tt.decimals); got != tt.want {
			t.Errorf("formatTotal = %q, want %q", got, tt.want)
		}
	}
}
