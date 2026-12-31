package accounting

import (
	"context"
	"math"
	"reflect"
	"testing"

	"core/internal/testdb"
	"core/orm"

	"github.com/google/uuid"
)

// almostEqual compares two float64 results within a tight tolerance —
// ComputeLineTotal's included-mode division (e.g. 105.0/1.3) can land a
// single ULP away from the same ratio computed as a Go constant expression
// at compile time, even though both are "the same number" for money
// purposes; exact equality is the wrong check for any floating-point result
// built from a division.
func almostEqual(a, b float64) bool {
	return math.Abs(a-b) < 1e-9
}

func TestComputeLineTotal(t *testing.T) {
	tests := []struct {
		name         string
		base         float64
		taxes        []AccountTax
		included     bool
		wantSubtotal float64
		wantTotal    float64
	}{
		{"no tax at all", 100, nil, false, 100, 100},
		{"percentage tax excluded", 100, []AccountTax{{Kind: "percentage", Rate: 0.2}}, false, 100, 120},
		{"fixed tax", 100, []AccountTax{{Kind: "fixed", Amount: 5}}, false, 100, 105},
		{
			"same-rank taxes summed on the same base",
			100,
			[]AccountTax{{Kind: "percentage", Rate: 0.2}, {Kind: "percentage", Rate: 0.1}, {Kind: "fixed", Amount: 5}},
			false,
			// 100 base + 20 + 10 (percentages) + 5 (fixed)
			100, 135,
		},
		{
			"rank cascade: 10% rank 0 then 20% rank 1 on 110",
			100,
			[]AccountTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.2, Rank: 1}},
			false,
			100, 132,
		},
		{"tax-included back-solve", 120, []AccountTax{{Kind: "percentage", Rate: 0.2}}, true, 100, 120},
		{
			"tax-included, percentage + fixed baked in",
			// subtotal*1.3 + 5 == 110 -> subtotal == 105/1.3
			110,
			[]AccountTax{{Kind: "percentage", Rate: 0.3}, {Kind: "fixed", Amount: 5}},
			true,
			105.0 / 1.3, 110,
		},
		{
			"duplicate tax counts twice",
			100,
			[]AccountTax{{Kind: "percentage", Rate: 0.1}, {Kind: "percentage", Rate: 0.1}},
			false,
			100, 120,
		},
		{"included, no tax at all", 12, nil, true, 12, 12},
		{
			"included rank cascade: fixed 0.50 rank -1, VAT 20% rank 0, final 12.60",
			12.6,
			[]AccountTax{{Kind: "fixed", Amount: 0.5, Rank: -1}, {Kind: "percentage", Rate: 0.2, Rank: 0}},
			true, 10, 12.6,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotSubtotal, gotTotal := ComputeLineTotal(tt.base, tt.taxes, tt.included)
			if !almostEqual(gotSubtotal, tt.wantSubtotal) || !almostEqual(gotTotal, tt.wantTotal) {
				t.Errorf("ComputeLineTotal() = (%v, %v), want (%v, %v)", gotSubtotal, gotTotal, tt.wantSubtotal, tt.wantTotal)
			}
		})
	}
}

func TestComputeLineTotal_RoundTrip(t *testing.T) {
	cases := []struct {
		name  string
		base  float64
		taxes []AccountTax
	}{
		{"fixed then VAT", 12.6, []AccountTax{{Kind: "fixed", Amount: 0.5, Rank: -1}, {Kind: "percentage", Rate: 0.2, Rank: 0}}},
		{"two percentage ranks", 11.55, []AccountTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 1}}},
		{"same rank summed", 11.5, []AccountTax{{Kind: "percentage", Rate: 0.1, Rank: 0}, {Kind: "percentage", Rate: 0.05, Rank: 0}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			subtotal, total := ComputeLineTotal(tc.base, tc.taxes, true)
			if !almostEqual(total, tc.base) {
				t.Fatalf("included total = %v, want %v", total, tc.base)
			}
			_, got := ComputeLineTotal(subtotal, tc.taxes, false)
			if !almostEqual(got, tc.base) {
				t.Errorf("round-trip total = %v, want %v (subtotal %v)", got, tc.base, subtotal)
			}
		})
	}
}

func TestResolveTaxesPreservesOrderAndDuplicates(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "accounting")

	ctx := context.Background()
	taxes := orm.MustRepo[AccountTax](app.DB)
	tenant := uuid.New()
	seed := func(name string) AccountTax {
		tax, err := taxes.Create(ctx, AccountTax{TenantID: tenant, Name: name, Kind: "percentage", Rate: 0.1, TypeTaxUse: "sale"})
		if err != nil {
			t.Fatalf("seed %s: %v", name, err)
		}
		t.Cleanup(func() { _, _ = taxes.HardDelete(ctx, tax.ID) })
		return tax
	}
	t1, t2 := seed("t1"), seed("t2")

	got, err := ResolveTaxes(ctx, app.DB, tenant, []uuid.UUID{t1.ID, t2.ID, t1.ID, uuid.New()})
	if err != nil {
		t.Fatalf("ResolveTaxes: %v", err)
	}
	want := []uuid.UUID{t1.ID, t2.ID, t1.ID}
	gotIDs := make([]uuid.UUID, len(got))
	for i, tax := range got {
		gotIDs[i] = tax.ID
	}
	if !reflect.DeepEqual(gotIDs, want) {
		t.Errorf("ResolveTaxes ids = %v, want %v (dangling id ignored, duplicate kept)", gotIDs, want)
	}
}

func TestProductTaxesByDirection(t *testing.T) {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "accounting")

	ctx := context.Background()
	taxes := orm.MustRepo[AccountTax](app.DB)
	productTaxes := orm.MustRepo[AccountProductTax](app.DB)
	supplierTaxes := orm.MustRepo[AccountProductSupplierTax](app.DB)
	tenant, productID := uuid.New(), uuid.New()

	seedTax := func(name, use string) AccountTax {
		tax, err := taxes.Create(ctx, AccountTax{TenantID: tenant, Name: name, Kind: "percentage", Rate: 0.1, TypeTaxUse: use})
		if err != nil {
			t.Fatalf("seed %s: %v", name, err)
		}
		t.Cleanup(func() { _, _ = taxes.HardDelete(ctx, tax.ID) })
		return tax
	}
	customer, vendor := seedTax("customer", "sale"), seedTax("vendor", "purchase")

	if _, err := productTaxes.Create(ctx, AccountProductTax{TenantID: tenant, ProductID: productID, TaxID: customer.ID}); err != nil {
		t.Fatalf("link customer tax: %v", err)
	}
	if _, err := supplierTaxes.Create(ctx, AccountProductSupplierTax{TenantID: tenant, ProductID: productID, TaxID: vendor.ID}); err != nil {
		t.Fatalf("link vendor tax: %v", err)
	}
	t.Cleanup(func() {
		_, _ = app.DB.Exec(ctx, `DELETE FROM account_product_tax WHERE tenant_id = $1`, tenant)
		_, _ = app.DB.Exec(ctx, `DELETE FROM account_product_supplier_tax WHERE tenant_id = $1`, tenant)
	})

	for _, moveType := range []string{"out_invoice", "out_refund"} {
		got, err := ProductTaxes(ctx, app.DB, tenant, productID, moveType)
		if err != nil {
			t.Fatalf("ProductTaxes(%s): %v", moveType, err)
		}
		if len(got) != 1 || got[0].ID != customer.ID {
			t.Errorf("ProductTaxes(%s) = %v, want only the customer tax", moveType, got)
		}
	}
	for _, moveType := range []string{"in_invoice", "in_refund"} {
		got, err := ProductTaxes(ctx, app.DB, tenant, productID, moveType)
		if err != nil {
			t.Fatalf("ProductTaxes(%s): %v", moveType, err)
		}
		if len(got) != 1 || got[0].ID != vendor.ID {
			t.Errorf("ProductTaxes(%s) = %v, want only the vendor tax", moveType, got)
		}
	}
	if _, err := ProductTaxes(ctx, app.DB, tenant, productID, "unknown"); err == nil {
		t.Error("ProductTaxes(unknown): expected an error, got nil")
	}
}
