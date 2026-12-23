package sale

import (
	"context"
	"math"
	"sort"
	"testing"

	"core/internal/testdb"

	"github.com/google/uuid"
)

// The single tax_rate columns of variants, invoice lines and quote lines become
// tax links: draft documents take their variants' current taxes and are
// recomputed, issued ones keep their totals, and a second run changes nothing.
func TestMigrateLegacyTaxRates(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "warehouse", "sale")
	var legacy bool
	must(t, app.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = 'quote_line' AND column_name = 'tax_rate')`).Scan(&legacy))
	if !legacy {
		t.Skip("this database never had the legacy tax_rate columns")
	}
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{"sale_line_tax", "quote_line_tax", "sale_line", "quote_line", "invoice", "quote",
			"variant_tax", "product_tax", "sale_tax", "product_variant", "product"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	id := func(sql string, args ...any) uuid.UUID {
		t.Helper()
		var out uuid.UUID
		must(t, app.DB.QueryRow(ctx, sql, append([]any{tenant}, args...)...).Scan(&out))
		return out
	}
	std := id(`INSERT INTO sale_tax (tenant_id, name, kind, rate, amount) VALUES ($1, 'Std 20', 'percentage', 0.2, 0) RETURNING id`)
	product := id(`INSERT INTO product (tenant_id, name, unit_price) VALUES ($1, 'Desk', 100) RETURNING id`)
	id(`INSERT INTO product_tax (tenant_id, product_id, sale_tax_id) VALUES ($1, $2, $3) RETURNING id`, product, std)
	variant := id(`INSERT INTO product_variant (tenant_id, product_id, name, tax_rate) VALUES ($1, $2, 'Oak', 0.07) RETURNING id`, product)

	draftInv := id(`INSERT INTO invoice (tenant_id, number, status) VALUES ($1, 'INV-L1', 'draft') RETURNING id`)
	draftLine := id(`INSERT INTO sale_line (tenant_id, invoice_id, variant_id, variant_name, quantity, unit, unit_price, tax_rate, subtotal, total)
		VALUES ($1, $2, $3, 'Oak', 1, '', 100, 0.07, 100, 127) RETURNING id`, draftInv, variant)
	id(`INSERT INTO sale_line_tax (tenant_id, sale_line_id, sale_tax_id) VALUES ($1, $2, $3) RETURNING id`, draftLine, std)
	sentInv := id(`INSERT INTO invoice (tenant_id, number, status) VALUES ($1, 'INV-L2', 'sent') RETURNING id`)
	sentLine := id(`INSERT INTO sale_line (tenant_id, invoice_id, variant_id, variant_name, quantity, unit, unit_price, tax_rate, subtotal, total)
		VALUES ($1, $2, $3, 'Oak', 1, '', 100, 0.1, 100, 110) RETURNING id`, sentInv, variant)

	draftQuote := id(`INSERT INTO quote (tenant_id, number, status) VALUES ($1, 'Q-L1', 'draft') RETURNING id`)
	draftQuoteLine := id(`INSERT INTO quote_line (tenant_id, quote_id, variant_id, variant_name, quantity, unit, unit_price, tax_rate)
		VALUES ($1, $2, $3, 'Oak', 2, '', 50, 0.27) RETURNING id`, draftQuote, variant)
	sentQuote := id(`INSERT INTO quote (tenant_id, number, status) VALUES ($1, 'Q-L2', 'sent') RETURNING id`)
	sentQuoteLine := id(`INSERT INTO quote_line (tenant_id, quote_id, variant_id, variant_name, quantity, unit, unit_price, tax_rate)
		VALUES ($1, $2, $3, 'Oak', 1, '', 100, 0.2) RETURNING id`, sentQuote, variant)

	for range 2 { // idempotent
		must(t, migrateLegacyTaxRates(ctx, app.DB))
	}

	names := func(sql string, ref uuid.UUID) []string {
		t.Helper()
		rows, err := app.DB.Query(ctx, sql, ref)
		must(t, err)
		defer rows.Close()
		var out []string
		for rows.Next() {
			var n string
			must(t, rows.Scan(&n))
			out = append(out, n)
		}
		sort.Strings(out)
		return out
	}
	const variantTaxes = `SELECT t.name FROM variant_tax x JOIN sale_tax t ON t.id = x.sale_tax_id WHERE x.variant_id = $1 AND x.deleted_at IS NULL`
	const lineTaxes = `SELECT t.name FROM sale_line_tax x JOIN sale_tax t ON t.id = x.sale_tax_id WHERE x.sale_line_id = $1 AND x.deleted_at IS NULL`
	const quoteTaxes = `SELECT t.name FROM quote_line_tax x JOIN sale_tax t ON t.id = x.sale_tax_id WHERE x.quote_line_id = $1 AND x.deleted_at IS NULL`
	equal := func(what string, got []string, want ...string) {
		t.Helper()
		if len(got) != len(want) {
			t.Errorf("%s = %v, want %v", what, got, want)
			return
		}
		for i := range got {
			if got[i] != want[i] {
				t.Errorf("%s = %v, want %v", what, got, want)
				return
			}
		}
	}
	equal("variant taxes", names(variantTaxes, variant), "VAT 7%")
	equal("draft invoice line taxes", names(lineTaxes, draftLine), "Std 20", "VAT 7%")
	equal("sent invoice line taxes", names(lineTaxes, sentLine), "VAT 10%")
	equal("draft quote line taxes", names(quoteTaxes, draftQuoteLine), "Std 20", "VAT 7%")
	equal("sent quote line taxes", names(quoteTaxes, sentQuoteLine), "Std 20")

	money := func(sql string, ref uuid.UUID) float64 {
		t.Helper()
		var v float64
		must(t, app.DB.QueryRow(ctx, sql, ref).Scan(&v))
		return v
	}
	for _, c := range []struct {
		what string
		sql  string
		ref  uuid.UUID
		want float64
	}{
		{"draft invoice line total", `SELECT total FROM sale_line WHERE id = $1`, draftLine, 127},
		{"draft invoice total", `SELECT total FROM invoice WHERE id = $1`, draftInv, 127},
		{"sent invoice line total (untouched)", `SELECT total FROM sale_line WHERE id = $1`, sentLine, 110},
		{"draft quote line total", `SELECT total FROM quote_line WHERE id = $1`, draftQuoteLine, 127},
		{"draft quote total", `SELECT total FROM quote WHERE id = $1`, draftQuote, 127},
		{"sent quote line subtotal", `SELECT subtotal FROM quote_line WHERE id = $1`, sentQuoteLine, 100},
		{"sent quote line total", `SELECT total FROM quote_line WHERE id = $1`, sentQuoteLine, 120},
	} {
		if got := money(c.sql, c.ref); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("%s = %v, want %v", c.what, got, c.want)
		}
	}
	var left int
	must(t, app.DB.QueryRow(ctx, `SELECT (SELECT count(*) FROM sale_line WHERE tenant_id = $1 AND tax_rate <> 0)
		+ (SELECT count(*) FROM quote_line WHERE tenant_id = $1 AND tax_rate <> 0)
		+ (SELECT count(*) FROM product_variant WHERE tenant_id = $1 AND tax_rate IS NOT NULL)`, tenant).Scan(&left))
	if left != 0 {
		t.Errorf("%d rows kept a tax_rate", left)
	}
}
