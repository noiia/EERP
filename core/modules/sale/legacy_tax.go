package sale

import (
	"context"
	"fmt"

	"core/modules/accounting"

	"core/orm"

	"github.com/google/uuid"
)

// migrateLegacyTaxRates retires the single tax_rate columns of product_variant,
// sale_line and quote_line: a rate becomes a link to a percentage tax of that
// rate at the default rank (created "VAT n%" when the tenant has none), so a
// recompute gives the same total. Draft documents instead take their variants'
// current taxes and are recomputed; issued ones keep their totals (a sent quote
// has a Recalculate button, an invoice is never touched). The columns stay
// (NOT NULL DEFAULT 0, or NULL for the variant's), zeroed once converted, which
// is what makes this idempotent; a fresh database never has them.
func migrateLegacyTaxRates(ctx context.Context, db *orm.DB) error {
	return orm.Transact(ctx, db, func(tx *orm.Tx) error {
		has := func(table string) (bool, error) {
			var ok bool
			err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
				WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'tax_rate')`, table).Scan(&ok)
			return ok, err
		}
		for _, step := range []struct {
			table string
			run   func(context.Context, *orm.Tx) error
		}{
			{"product_variant", migrateVariantRates},
			{"sale_line", migrateSaleLineRates},
			{"quote_line", migrateQuoteLineRates},
		} {
			ok, err := has(step.table)
			if err != nil {
				return fmt.Errorf("sale: look for %s.tax_rate: %w", step.table, err)
			}
			if !ok {
				continue
			}
			if err := step.run(ctx, tx); err != nil {
				return fmt.Errorf("sale: migrate %s.tax_rate: %w", step.table, err)
			}
		}
		return nil
	})
}

// ensureRateTaxes creates the "VAT n%" percentage taxes the rates of the rows
// `source` selects (tenant_id, rate) need, where the tenant has none.
func ensureRateTaxes(ctx context.Context, tx *orm.Tx, source string) error {
	// The legacy tax catalog is gone once accounting has migrated it,
	// and a pre-accounting dump may not carry the rank column the
	// queries below read (no SaleTax model left to add it). Either way
	// there is nothing safe to convert into.
	var ok bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = 'sale_tax' AND column_name = 'rank')`).Scan(&ok); err != nil || !ok {
		return err
	}
	// #nosec G201 — source is one of this file's constant queries.
	_, err := tx.Exec(ctx, fmt.Sprintf(`
		INSERT INTO sale_tax (tenant_id, name, kind, rate, amount)
		SELECT DISTINCT s.tenant_id, 'VAT ' || trim(trailing '.' from trim(trailing '0' from to_char(s.rate * 100, 'FM990.999'))) || '%%',
		       'percentage', s.rate, 0
		  FROM (%s) s
		 WHERE NOT EXISTS (SELECT 1 FROM sale_tax t WHERE t.tenant_id = s.tenant_id AND t.kind = 'percentage'
		                     AND t.rate = s.rate AND t."rank" = 0 AND t.deleted_at IS NULL)`, source))
	return err
}

// rateTax is the SQL picking the tax ensureRateTaxes made for (tenant, rate).
const rateTax = `(SELECT t.id FROM sale_tax t WHERE t.tenant_id = %[1]s.tenant_id AND t.kind = 'percentage'
	AND t.rate = %[1]s.tax_rate AND t."rank" = 0 AND t.deleted_at IS NULL ORDER BY t.created_at, t.id LIMIT 1)`

func migrateVariantRates(ctx context.Context, tx *orm.Tx) error {
	if err := ensureRateTaxes(ctx, tx, `SELECT tenant_id, tax_rate AS rate FROM product_variant
		WHERE tax_rate > 0 AND deleted_at IS NULL`); err != nil {
		return err
	}
	// #nosec G201 — rateTax is a constant.
	for _, stmt := range []string{
		fmt.Sprintf(`INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id)
			SELECT v.tenant_id, v.id, %s FROM product_variant v
			 WHERE v.tax_rate > 0 AND v.deleted_at IS NULL
			   AND NOT EXISTS (SELECT 1 FROM variant_tax x WHERE x.variant_id = v.id AND x.deleted_at IS NULL
			                     AND x.sale_tax_id = %s)`, fmt.Sprintf(rateTax, "v"), fmt.Sprintf(rateTax, "v")),
		`UPDATE product_variant SET tax_rate = NULL WHERE tax_rate IS NOT NULL`,
	} {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// legacyLine is a draft line to re-tax from its variant.
type legacyLine struct {
	id, tenant, doc, variant uuid.UUID
	product                  *uuid.UUID
	base                     float64
}

func readLegacyLines(ctx context.Context, tx *orm.Tx, query string) ([]legacyLine, error) {
	rows, err := tx.Query(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []legacyLine
	for rows.Next() {
		var l legacyLine
		if err := rows.Scan(&l.id, &l.tenant, &l.doc, &l.variant, &l.product, &l.base); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// retaxDrafts gives each draft line its variant's current taxes and recomputes
// it, then its documents' totals. Returns nothing to do when lines is empty.
func retaxDrafts(ctx context.Context, tx *orm.Tx, lines []legacyLine, quote bool) error {
	included := map[uuid.UUID]bool{}
	docs := map[uuid.UUID]bool{}
	table, docTable, fk := "sale_line", "invoice", "invoice_id"
	if quote {
		table, docTable, fk = "quote_line", "quote", "quote_id"
	}
	for _, l := range lines {
		inc, ok := included[l.tenant]
		if !ok {
			var err error
			if inc, err = workspaceTaxIncluded(ctx, tx, l.tenant); err != nil {
				return err
			}
			included[l.tenant] = inc
		}
		var taxes []accounting.AccountTax
		if l.product != nil {
			var err error
			if quote {
				taxes, err = relinkQuoteLineTaxes(ctx, tx, l.tenant, l.id, *l.product, l.variant)
			} else {
				// Legacy sale_line only: read the variant's current taxes;
				// the line's links are rewritten by the accounting
				// migration, not here.
				taxes, err = variantLineTaxes(ctx, tx, l.tenant, *l.product, l.variant)
			}
			if err != nil {
				return err
			}
		}
		subtotal, total := accounting.ComputeLineTotal(l.base, taxes, inc)
		// #nosec G201 — table is one of two constants.
		if _, err := tx.Exec(ctx, fmt.Sprintf(`UPDATE %s SET subtotal = $2, total = $3, tax_rate = 0 WHERE id = $1`, table),
			l.id, subtotal, total); err != nil {
			return err
		}
		docs[l.doc] = true
	}
	ids := make([]uuid.UUID, 0, len(docs))
	for id := range docs {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil
	}
	// #nosec G201 — constant table and column names.
	_, err := tx.Exec(ctx, fmt.Sprintf(`
		UPDATE %[1]s d SET subtotal = s.sub, tax_amount = s.tot - s.sub, total = s.tot
		  FROM (SELECT %[2]s AS doc, sum(subtotal) AS sub, sum(total) AS tot FROM %[3]s
		         WHERE deleted_at IS NULL AND %[2]s = ANY($1) GROUP BY %[2]s) s
		 WHERE d.id = s.doc`, docTable, fk, table), ids)
	return err
}

func migrateSaleLineRates(ctx context.Context, tx *orm.Tx) error {
	drafts, err := readLegacyLines(ctx, tx, `
		SELECT l.id, l.tenant_id, l.invoice_id, l.variant_id, v.product_id, l.quantity * l.unit_price
		  FROM sale_line l JOIN invoice i ON i.id = l.invoice_id
		  LEFT JOIN product_variant v ON v.id = l.variant_id
		 WHERE l.deleted_at IS NULL AND i.status = 'draft' AND l.tax_rate <> 0`)
	if err != nil {
		return err
	}
	if err := retaxDrafts(ctx, tx, drafts, false); err != nil {
		return err
	}
	// Issued invoices: the rate becomes an equivalent tax link, totals untouched.
	return ConvertRateColumn(ctx, tx, "sale_line", "sale_line_tax", "sale_line_id")
}

// ConvertRateColumn turns every non-zero tax_rate of table into a link (in
// linkTable, by linkFK) to a percentage tax of that rate at the default rank,
// then zeroes the column — totals are unchanged. Idempotent; a no-op once the
// column is gone or all zero. Shared with propertymanagement's billing lines.
func ConvertRateColumn(ctx context.Context, tx *orm.Tx, table, linkTable, linkFK string) error {
	var linkOK bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.tables
		WHERE table_schema = current_schema() AND table_name = $1)`, linkTable).Scan(&linkOK); err != nil || !linkOK {
		return err
	}
	var ok bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'tax_rate')`, table).Scan(&ok); err != nil || !ok {
		return err
	}
	// #nosec G201 — table names are callers' constants.
	if err := ensureRateTaxes(ctx, tx, fmt.Sprintf(`SELECT tenant_id, tax_rate AS rate FROM %s WHERE tax_rate > 0`, table)); err != nil {
		return err
	}
	// #nosec G201 — constants.
	for _, stmt := range []string{
		fmt.Sprintf(`INSERT INTO %s (tenant_id, %s, sale_tax_id)
			SELECT l.tenant_id, l.id, %s FROM %s l WHERE l.tax_rate > 0`, linkTable, linkFK, fmt.Sprintf(rateTax, "l"), table),
		fmt.Sprintf(`UPDATE %s SET tax_rate = 0 WHERE tax_rate <> 0`, table),
	} {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// A quote line from before its subtotal/total columns has both at 0.
const unconvertedQuoteLine = `l.subtotal = 0 AND l.total = 0 AND (l.quantity * l.unit_price <> 0 OR l.tax_rate <> 0)`

func migrateQuoteLineRates(ctx context.Context, tx *orm.Tx) error {
	drafts, err := readLegacyLines(ctx, tx, `
		SELECT l.id, l.tenant_id, l.quote_id, l.variant_id, v.product_id, l.quantity * l.unit_price
		  FROM quote_line l JOIN quote q ON q.id = l.quote_id
		  LEFT JOIN product_variant v ON v.id = l.variant_id
		 WHERE l.deleted_at IS NULL AND q.status = 'draft' AND `+unconvertedQuoteLine)
	if err != nil {
		return err
	}
	if err := retaxDrafts(ctx, tx, drafts, true); err != nil {
		return err
	}
	// Issued quotes: their stored rate becomes an equivalent tax link and the
	// line totals the quote already shows (tax on top, as quotes always did).
	if err := ensureRateTaxes(ctx, tx, `SELECT l.tenant_id, l.tax_rate AS rate FROM quote_line l
		WHERE l.tax_rate > 0 AND `+unconvertedQuoteLine); err != nil {
		return err
	}
	// #nosec G201 — constants.
	for _, stmt := range []string{
		fmt.Sprintf(`INSERT INTO quote_line_tax (tenant_id, quote_line_id, sale_tax_id)
			SELECT l.tenant_id, l.id, %s FROM quote_line l WHERE l.tax_rate > 0 AND %s`,
			fmt.Sprintf(rateTax, "l"), unconvertedQuoteLine),
		`UPDATE quote_line l SET subtotal = l.quantity * l.unit_price,
			total = l.quantity * l.unit_price * (1 + l.tax_rate) WHERE ` + unconvertedQuoteLine,
		`UPDATE quote_line SET tax_rate = 0 WHERE tax_rate <> 0`,
	} {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}
