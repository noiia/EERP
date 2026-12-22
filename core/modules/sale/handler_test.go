package sale

import (
	"encoding/json"
	"math"
	"testing"

	"core/modules/warehouse"

	"github.com/google/uuid"
)

// resolveUnitPrice: a variant's own UnitPrice override wins over the
// product's when set; a nil override falls back to the product's price —
// the "inherit by default" behavior every variant had before overrides
// existed.
func TestResolveUnitPrice(t *testing.T) {
	product := warehouse.Product{UnitPrice: 10}
	override := 15.0

	tests := []struct {
		name    string
		variant warehouse.ProductVariant
		want    float64
	}{
		{"no override falls back to product price", warehouse.ProductVariant{}, 10},
		{"override wins over product price", warehouse.ProductVariant{UnitPrice: &override}, 15},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := resolveUnitPrice(product, tt.variant); got != tt.want {
				t.Errorf("resolveUnitPrice() = %v, want %v", got, tt.want)
			}
		})
	}
}

// Regression: Handler.Create/Update bind the request body straight onto
// SaleLine via c.Bind (encoding/json). Without an explicit `json` struct
// tag matching each `db` tag, snake_case keys like "variant_id"/
// "invoice_id" never match their Go fields (case-insensitive matching
// doesn't ignore underscores) — they'd silently stay uuid.Nil and
// snapshotFromVariant would reject a perfectly valid line. This exercises
// the exact same encoding/json path Bind uses, not just the struct's shape.
func TestSaleLine_JSONUnmarshalsIDFields(t *testing.T) {
	invoiceID, variantID := uuid.New(), uuid.New()
	body := []byte(`{"invoice_id":"` + invoiceID.String() + `","variant_id":"` + variantID.String() + `","quantity":3}`)

	var line SaleLine
	if err := json.Unmarshal(body, &line); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if line.InvoiceID != invoiceID {
		t.Errorf("InvoiceID = %v, want %v", line.InvoiceID, invoiceID)
	}
	if line.VariantID != variantID {
		t.Errorf("VariantID = %v, want %v", line.VariantID, variantID)
	}
	if line.Quantity != 3 {
		t.Errorf("Quantity = %v, want 3", line.Quantity)
	}
}

// A line's tax rate: the variant's own extra rate (0 without one), plus —
// on a quote line — the product's percentage taxes; a fixed-amount tax is no
// rate.
func TestTaxRates(t *testing.T) {
	override := 0.1
	if got := variantRate(warehouse.ProductVariant{}); got != 0 {
		t.Errorf("variantRate(no override) = %v, want 0", got)
	}
	if got := variantRate(warehouse.ProductVariant{TaxRate: &override}); got != 0.1 {
		t.Errorf("variantRate(override) = %v, want 0.1", got)
	}
	taxes := []SaleTax{
		{Kind: "percentage", Rate: 0.2},
		{Kind: "percentage", Rate: 0.01},
		{Kind: "fixed", Amount: 5, Rate: 0.5}, // a fixed tax's rate is ignored
	}
	if got := percentageRate(taxes); math.Abs(got-0.21) > 1e-9 {
		t.Errorf("percentageRate = %v, want 0.21", got)
	}
	if got := percentageRate(nil); got != 0 {
		t.Errorf("percentageRate(nil) = %v, want 0", got)
	}
}

func TestSumLines(t *testing.T) {
	tests := []struct {
		name                             string
		lines                            []SaleLine
		wantSubtotal, wantTax, wantTotal float64
	}{
		{
			name:  "no lines",
			lines: nil,
		},
		{
			name: "single line, single tax rate",
			lines: []SaleLine{
				// Subtotal/Total are normally computeLineTotal's own output (see
				// TestComputeLineTotal) — set directly here since sumLines
				// only ever reads the already-computed columns.
				{Quantity: 2, UnitPrice: 50, TaxRate: 0.2, Subtotal: 100, Total: 120}, // 100 HT, 20 tax
			},
			wantSubtotal: 100,
			wantTax:      20,
			wantTotal:    120,
		},
		{
			name: "mixed tax rates per product sum independently",
			lines: []SaleLine{
				{Quantity: 1, UnitPrice: 100, TaxRate: 0.2, Subtotal: 100, Total: 120}, // 100 HT, 20 tax
				{Quantity: 3, UnitPrice: 10, TaxRate: 0.1, Subtotal: 30, Total: 33},    // 30 HT, 3 tax
			},
			wantSubtotal: 130,
			wantTax:      23,
			wantTotal:    153,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			subtotal, tax, total := sumLines(tt.lines)
			if subtotal != tt.wantSubtotal || tax != tt.wantTax || total != tt.wantTotal {
				t.Errorf("sumLines() = (%v, %v, %v), want (%v, %v, %v)",
					subtotal, tax, total,
					tt.wantSubtotal, tt.wantTax, tt.wantTotal)
			}
		})
	}
}

func TestComputeLineTotal(t *testing.T) {
	tests := []struct {
		name         string
		base         float64
		legacyRate   float64
		taxes        []SaleTax
		included     bool
		wantSubtotal float64
		wantTotal    float64
	}{
		{"no tax at all", 100, 0, nil, false, 100, 100},
		{"legacy product tax rate only", 100, 0.2, nil, false, 100, 120},
		{"one percentage tag, no legacy rate", 100, 0, []SaleTax{{Kind: "percentage", Rate: 0.1}}, false, 100, 110},
		{"one fixed tag, no legacy rate", 100, 0, []SaleTax{{Kind: "fixed", Amount: 5}}, false, 100, 105},
		{
			"legacy rate stacks with a percentage tag and a fixed tag",
			100, 0.2,
			[]SaleTax{{Kind: "percentage", Rate: 0.1}, {Kind: "fixed", Amount: 5}},
			false,
			// 100 base + 20 (legacy) + 10 (percentage tag) + 5 (fixed tag)
			100, 135,
		},
		// included: base is itself the final, tax-inclusive price — total
		// stays exactly base, and subtotal is solved backwards. "12€
		// including 20% tax" stays 12€, of which 10€ is pre-tax.
		{"included, no tax at all", 12, 0, nil, true, 12, 12},
		{"included, 20% tax baked in", 12, 0.2, nil, true, 10, 12},
		{
			"included, percentage tag + fixed tag baked in",
			// subtotal*1.3 + 5 == 110 -> subtotal == 105/1.3
			110, 0,
			[]SaleTax{{Kind: "percentage", Rate: 0.3}, {Kind: "fixed", Amount: 5}},
			true,
			105.0 / 1.3, 110,
		},
		// Ranked cascade (issue #145), base 10.00.
		{"ranked: VAT 20% rank 0 only", 10, 0,
			[]SaleTax{{Kind: "percentage", Rate: 0.2, Rank: 0}}, false, 10, 12},
		{"ranked: fixed 0.50 rank -1 before VAT 20% rank 0", 10, 0,
			[]SaleTax{{Kind: "fixed", Amount: 0.5, Rank: -1}, {Kind: "percentage", Rate: 0.2, Rank: 0}}, false, 10, 12.6},
		{"ranked: 10% rank 0 then 5% rank 1", 10, 0,
			[]SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 1}}, false, 10, 11.55},
		{"ranked: 10% and 5% both rank 0 summed", 10, 0,
			[]SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 0}}, false, 10, 11.5},
		{"ranked included: fixed 0.50 rank -1, VAT 20% rank 0, final 12.60", 12.6, 0,
			[]SaleTax{{Kind: "fixed", Amount: 0.5, Rank: -1}, {Kind: "percentage", Rate: 0.2, Rank: 0}}, true, 10, 12.6},
		{"ranked: legacy rate joins rank 0", 10, 0.1,
			[]SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}}, false, 10, 12},
		{"ranked: negative rank alone", 10, 0,
			[]SaleTax{{Kind: "percentage", Rate: 0.1, Rank: -2}}, false, 10, 11},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotSubtotal, gotTotal := ComputeLineTotal(tt.base, tt.legacyRate, tt.taxes, tt.included)
			if !almostEqual(gotSubtotal, tt.wantSubtotal) || !almostEqual(gotTotal, tt.wantTotal) {
				t.Errorf("ComputeLineTotal() = (%v, %v), want (%v, %v)", gotSubtotal, gotTotal, tt.wantSubtotal, tt.wantTotal)
			}
		})
	}
}

// Included-mode round trip: solving the subtotal backwards then
// recomputing excluded from it must reproduce the original final price.
func TestComputeLineTotal_RoundTrip(t *testing.T) {
	cases := []struct {
		name   string
		base   float64
		legacy float64
		taxes  []SaleTax
	}{
		{"fixed then VAT", 12.6, 0, []SaleTax{{Kind: "fixed", Amount: 0.5, Rank: -1}, {Kind: "percentage", Rate: 0.2, Rank: 0}}},
		{"two percentage ranks", 11.55, 0, []SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 1}}},
		{"legacy + ranked fixed + percentage", 100, 0.1, []SaleTax{{Kind: "fixed", Amount: 2, Rank: 0}, {Kind: "percentage", Rate: 0.2, Rank: 1}}},
		{"same rank summed", 11.5, 0, []SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 0}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			subtotal, total := ComputeLineTotal(tc.base, tc.legacy, tc.taxes, true)
			if !almostEqual(total, tc.base) {
				t.Fatalf("included total = %v, want %v", total, tc.base)
			}
			_, got := ComputeLineTotal(subtotal, tc.legacy, tc.taxes, false)
			if !almostEqual(got, tc.base) {
				t.Errorf("round-trip total = %v, want %v (subtotal %v)", got, tc.base, subtotal)
			}
		})
	}
}

func TestEffectiveRate(t *testing.T) {
	if got := effectiveRate(0, nil); got != 0 {
		t.Errorf("effectiveRate(no taxes) = %v, want 0", got)
	}
	// One rate-bearing level: plain sum, identical to percentageRate + legacy.
	taxes := []SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "fixed", Amount: 5, Rank: 0}}
	if got, want := effectiveRate(0.1, taxes), percentageRate(taxes)+0.1; !almostEqual(got, want) {
		t.Errorf("effectiveRate(one level) = %v, want %v", got, want)
	}
	// Two levels: compounded.
	two := []SaleTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 1}}
	if got, want := effectiveRate(0, two), 1.10*1.05-1; !almostEqual(got, want) {
		t.Errorf("effectiveRate(two levels) = %v, want %v", got, want)
	}
	// Fixed-only taxes contribute no rate.
	if got := effectiveRate(0, []SaleTax{{Kind: "fixed", Amount: 5, Rank: 0}}); got != 0 {
		t.Errorf("effectiveRate(fixed only) = %v, want 0", got)
	}
}

// almostEqual compares two float64 results within a tight tolerance —
// computeLineTotal's included-mode division (e.g. 105.0/1.3) can land a
// single ULP away from the same ratio computed as a Go constant expression
// at compile time, even though both are "the same number" for money
// purposes; exact equality is the wrong check for any floating-point result
// built from a division.
func almostEqual(a, b float64) bool {
	return math.Abs(a-b) < 1e-9
}

// Regression: QuoteHandler.Create/Update bind the request body straight onto
// QuoteLine via c.Bind — same underscore-insensitivity pitfall as SaleLine,
// see TestSaleLine_JSONUnmarshalsIDFields above.
func TestQuoteLine_JSONUnmarshalsIDFields(t *testing.T) {
	quoteID, variantID := uuid.New(), uuid.New()
	body := []byte(`{"quote_id":"` + quoteID.String() + `","variant_id":"` + variantID.String() + `","quantity":3}`)

	var line QuoteLine
	if err := json.Unmarshal(body, &line); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if line.QuoteID != quoteID {
		t.Errorf("QuoteID = %v, want %v", line.QuoteID, quoteID)
	}
	if line.VariantID != variantID {
		t.Errorf("VariantID = %v, want %v", line.VariantID, variantID)
	}
	if line.Quantity != 3 {
		t.Errorf("Quantity = %v, want 3", line.Quantity)
	}
}

func TestSumQuoteLines(t *testing.T) {
	subtotal, tax, total := sumQuoteLines([]QuoteLine{
		{Quantity: 2, UnitPrice: 50, TaxRate: 0.2}, // 100 HT, 20 tax
	})
	if subtotal != 100 || tax != 20 || total != 120 {
		t.Errorf("sumQuoteLines() = (%v, %v, %v), want (100, 20, 120)", subtotal, tax, total)
	}
}
