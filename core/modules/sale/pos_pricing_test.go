package sale

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"core/modules/warehouse"

	"github.com/google/uuid"
)

// TestPOSPricingFixture pins the till's tax-included unit prices to the line
// math sale uses on invoices. The POS TypeScript twin asserts the same fixture,
// so a drift in either side fails a test.
func TestPOSPricingFixture(t *testing.T) {
	raw, err := os.ReadFile("../pos/testdata/pricing_fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name             string    `json:"name"`
		UnitPrice        float64   `json:"unit_price"`
		VariantPrice     *float64  `json:"variant_price"`
		VariantTaxes     []SaleTax `json:"variant_taxes"`
		Taxes            []SaleTax `json:"taxes"`
		Included         bool      `json:"included"`
		WantUnitTTCCents int64     `json:"want_unit_ttc_cents"`
		WantUnitTaxCents int64     `json:"want_unit_tax_cents"`
		WantRateBP       int64     `json:"want_rate_bp"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("pricing fixture has no cases")
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			product := warehouse.Product{UnitPrice: c.UnitPrice}
			variant := warehouse.ProductVariant{UnitPrice: c.VariantPrice}
			price := resolveUnitPrice(product, variant)
			taxes := mergeTaxes(c.Taxes, c.VariantTaxes)
			rate := effectiveRate(taxes)
			subtotal, total := ComputeLineTotal(price, taxes, c.Included)
			gotTTC := int64(math.Round(total * 100))
			gotTax := int64(math.Round((total - subtotal) * 100))
			gotBP := int64(math.Round(rate * 10000))
			if gotTTC != c.WantUnitTTCCents {
				t.Errorf("unit TTC cents = %d, want %d", gotTTC, c.WantUnitTTCCents)
			}
			if gotTax != c.WantUnitTaxCents {
				t.Errorf("unit tax cents = %d, want %d", gotTax, c.WantUnitTaxCents)
			}
			if gotBP != c.WantRateBP {
				t.Errorf("rate bp = %d, want %d", gotBP, c.WantRateBP)
			}
		})
	}
}

// mergeTaxes is variantLineTaxes without the database: the product's taxes,
// then the variant's ones it doesn't already carry.
func mergeTaxes(product, variant []SaleTax) []SaleTax {
	out := append([]SaleTax{}, product...)
	seen := map[uuid.UUID]bool{}
	for _, t := range product {
		seen[t.ID] = true
	}
	for _, t := range variant {
		if !seen[t.ID] {
			seen[t.ID] = true
			out = append(out, t)
		}
	}
	return out
}

// effectiveRate is the till's single rate for a line (its ticket's per-rate
// groups): the percentage taxes, compounded across ranks.
func effectiveRate(taxes []SaleTax) float64 {
	var levels []taxLevel
	for _, l := range taxLevels(taxes) {
		if l.rate != 0 {
			levels = append(levels, l)
		}
	}
	f := 1.0
	for _, l := range levels {
		f *= 1 + l.rate
	}
	if len(levels) == 1 {
		return levels[0].rate
	}
	return f - 1
}
