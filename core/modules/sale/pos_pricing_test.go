package sale

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"core/modules/warehouse"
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
		VariantRate      *float64  `json:"variant_rate"`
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
			variant := warehouse.ProductVariant{UnitPrice: c.VariantPrice, TaxRate: c.VariantRate}
			price := resolveUnitPrice(product, variant)
			rate := variantRate(variant)
			for _, tax := range c.Taxes {
				if tax.Kind == "percentage" {
					rate += tax.Rate
				}
			}
			subtotal, total := computeLineTotal(price, variantRate(variant), c.Taxes, c.Included)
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
