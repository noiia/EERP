package accounting

import (
	"context"
	"fmt"
	"strings"

	"core/orm"

	"github.com/google/uuid"
)

// defaultCompany picks a tenant's default company, mirroring the ruling in
// the wave 2 plan: is_default first, then oldest. Written as a scalar
// subquery on the row's tenant so each INSERT ... SELECT stays one statement.
func defaultCompany(alias string) string {
	return fmt.Sprintf(`(SELECT c.id FROM company c WHERE c.tenant_id = %s.tenant_id AND c.deleted_at IS NULL
		ORDER BY c.is_default DESC, c.created_at LIMIT 1)`, alias)
}

// MigrateLegacySale copies the pre-accounting sale tables into the
// accounting tables, preserving ids, then renames the legacy tables to
// legacy_*. It is a no-op unless `invoice` exists and `legacy_invoice`
// does not, so a second run (or a later Migrate) changes nothing. All
// copies, the company check, the synthetic payments and the renames run
// in one transaction: any error rolls the whole migration back.
//
// Status mapping: draft stays draft; confirmed, overdue, sent and paid
// become posted (sent/paid also set is_sent); paid rows gain exactly one
// synthetic payment and payment_state 'paid'; cancelled stays cancelled.
// Legacy numbers are copied verbatim, including for drafts.
//
// The copies also read columns sale's own auto-migration adds to the legacy
// tables (sale_tax.rank, invoice.delivery_date/pricing_date, sale_line's
// uom_id/price_list_id/price_locked). accounting may Migrate before sale
// has ensured those, so a missing column defers to the next run (the
// eerp-upgrade Post step, after the full Migrate) instead of failing.
// Legacy tables that exist but hold no rows (a fresh database, whose
// permissions are already seeded with the accounting codes) are also a
// no-op: only a database carrying legacy data migrates.
func MigrateLegacySale(ctx context.Context, db *orm.DB) error {
	return orm.Transact(ctx, db, func(tx *orm.Tx) error {
		tableExists := func(table string) (bool, error) {
			var ok bool
			err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.tables
				WHERE table_schema = current_schema() AND table_name = $1)`, table).Scan(&ok)
			return ok, err
		}
		invoice, err := tableExists("invoice")
		if err != nil {
			return fmt.Errorf("accounting: look for invoice: %w", err)
		}
		if !invoice {
			return nil
		}
		legacy, err := tableExists("legacy_invoice")
		if err != nil {
			return fmt.Errorf("accounting: look for legacy_invoice: %w", err)
		}
		if legacy {
			return nil
		}

		// Defer until every source table the copies read exists and sale's
		// auto-migration has added the columns they read; see the function
		// doc comment. sale_sequence is created by sale.Migrate, so this
		// also defers a first boot where accounting runs before sale.
		for _, table := range []string{"sale_tax", "sale_line", "sale_line_tax", "invoice_recipient", "product_tax", "sale_sequence", "quote"} {
			ok, err := tableExists(table)
			if err != nil {
				return fmt.Errorf("accounting: look for legacy table %s: %w", table, err)
			}
			if !ok {
				return nil
			}
		}
		for _, want := range [][2]string{
			{"sale_tax", "rank"},
			{"invoice", "delivery_date"},
			{"invoice", "pricing_date"},
			{"sale_line", "uom_id"},
			{"sale_line", "price_list_id"},
			{"sale_line", "price_locked"},
		} {
			var ok bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
				WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2)`, want[0], want[1]).Scan(&ok); err != nil {
				return fmt.Errorf("accounting: look for legacy column %s.%s: %w", want[0], want[1], err)
			}
			if !ok {
				return nil
			}
		}

		// No legacy data at all means a fresh database, not an upgrade:
		// its permissions are already seeded with the accounting codes,
		// so leave the tables and permissions untouched.
		hasLegacyData := false
		for _, table := range []string{"invoice", "sale_tax", "sale_line", "sale_line_tax", "invoice_recipient", "product_tax"} {
			ok, err := tableExists(table)
			if err != nil {
				return fmt.Errorf("accounting: look for legacy table %s: %w", table, err)
			}
			if !ok {
				continue
			}
			var has bool
			// #nosec G201 — table names are constants above.
			if err := tx.QueryRow(ctx, fmt.Sprintf("SELECT EXISTS (SELECT 1 FROM %s)", table)).Scan(&has); err != nil {
				return fmt.Errorf("accounting: check legacy table %s for data: %w", table, err)
			}
			if has {
				hasLegacyData = true
				break
			}
		}
		if !hasLegacyData {
			return nil
		}

		// Every invoice tenant needs a default company: moves and payments
		// cannot carry a null company_id, so fail before copying anything.
		rows, err := tx.Query(ctx, `SELECT DISTINCT i.tenant_id FROM invoice i
			WHERE NOT EXISTS (SELECT 1 FROM company c WHERE c.tenant_id = i.tenant_id AND c.deleted_at IS NULL)`)
		if err != nil {
			return fmt.Errorf("accounting: check invoice tenants for a company: %w", err)
		}
		for rows.Next() {
			var tenant uuid.UUID
			if err := rows.Scan(&tenant); err != nil {
				rows.Close()
				return err
			}
			rows.Close()
			return fmt.Errorf("accounting: tenant %s has invoices but no company", tenant)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		rows.Close()

		company := defaultCompany("i")
		statements := []string{
			// sale_tax -> account_tax.
			`INSERT INTO account_tax (id, tenant_id, created_at, updated_at, deleted_at, name, kind, rate, amount, rank, type_tax_use)
			 SELECT id, tenant_id, created_at, updated_at, deleted_at, name, kind, rate, amount, rank, 'sale'
			   FROM sale_tax`,
			// invoice -> account_move.
			fmt.Sprintf(`INSERT INTO account_move (id, tenant_id, created_at, updated_at, deleted_at,
				move_type, company_id, number, state, is_sent, payment_state,
				partner_id, partner_name, partner_email,
				partner_address_number, partner_address_complement, partner_address_street,
				partner_address_zip_code, partner_address_city, partner_address_state, partner_address_country,
				issue_date, due_date, delivery_date, pricing_date, subject, reference, vendor_reference,
				origin_table, origin_id, origin_ref,
				amount_untaxed, amount_tax, amount_total, amount_paid, amount_residual,
				payment_method, payment_terms, legal_notice, logo,
				issuer_name, issuer_address_number, issuer_address_complement, issuer_address_street,
				issuer_address_zip_code, issuer_address_city, issuer_address_state, issuer_address_country,
				issuer_phone, issuer_email)
			 SELECT i.id, i.tenant_id, i.created_at, i.updated_at, i.deleted_at,
				'out_invoice', %s, i.number,
				CASE WHEN i.status = 'draft' THEN 'draft'
				     WHEN i.status = 'cancelled' THEN 'cancelled'
				     ELSE 'posted' END,
				CASE WHEN i.status IN ('sent', 'paid') THEN true ELSE false END,
				CASE WHEN i.status = 'paid' THEN 'paid' ELSE 'not_paid' END,
				i.customer_id, i.customer_name, i.customer_email,
				i.customer_address_number, i.customer_address_complement, i.customer_address_street,
				i.customer_address_zip_code, i.customer_address_city, i.customer_address_state, i.customer_address_country,
				i.issue_date, i.due_date, i.delivery_date, i.pricing_date, i.subject, i.reference, '',
				CASE WHEN i.quote_id IS NOT NULL THEN 'quote' ELSE '' END, i.quote_id, COALESCE(q.number, ''),
				COALESCE(i.subtotal, 0), COALESCE(i.tax_amount, 0), COALESCE(i.total, 0),
				CASE WHEN i.status = 'paid' THEN COALESCE(i.total, 0) ELSE 0 END,
				CASE WHEN i.status = 'paid' THEN 0 ELSE COALESCE(i.total, 0) END,
				i.payment_method, i.payment_terms, i.legal_notice, i.logo,
				i.issuer_name, i.issuer_address_number, i.issuer_address_complement, i.issuer_address_street,
				i.issuer_address_zip_code, i.issuer_address_city, i.issuer_address_state, i.issuer_address_country,
				i.issuer_phone, i.issuer_email
			   FROM invoice i LEFT JOIN quote q ON q.id = i.quote_id`, company),
			// sale_line -> account_move_line: variant_name -> name, no legacy tax_rate -> 0.
			`INSERT INTO account_move_line (id, tenant_id, created_at, updated_at, deleted_at,
				move_id, variant_id, name, quantity, uom_id, unit, unit_price, tax_rate, subtotal, total, price_list_id, price_locked)
			 SELECT id, tenant_id, created_at, updated_at, deleted_at,
				invoice_id, variant_id, variant_name, quantity, uom_id, unit, unit_price, 0, subtotal, total, price_list_id, price_locked
			   FROM sale_line`,
			`INSERT INTO account_move_line_tax (id, tenant_id, created_at, updated_at, deleted_at, move_line_id, tax_id)
			 SELECT id, tenant_id, created_at, updated_at, deleted_at, sale_line_id, sale_tax_id
			   FROM sale_line_tax`,
			`INSERT INTO account_move_recipient (id, tenant_id, created_at, updated_at, deleted_at, move_id, contact_id)
			 SELECT id, tenant_id, created_at, updated_at, deleted_at, invoice_id, contact_id
			   FROM invoice_recipient`,
			`INSERT INTO account_product_tax (id, tenant_id, created_at, updated_at, deleted_at, product_id, tax_id)
			 SELECT id, tenant_id, created_at, updated_at, deleted_at, product_id, sale_tax_id
			   FROM product_tax`,
			// sale_sequence invoice rows -> account_sequence out_invoice.
			// Aggregate per (tenant, year) before insert: company_id is
			// rewritten to the tenant's default company, so rows from
			// several legacy companies would otherwise target the same
			// account_sequence row and trip Postgres' "cannot affect row
			// a second time" on the ON CONFLICT upsert.
			// Tenants with a sequence but no company are skipped, not
			// fatal: unlike moves, a numbering seed can restart, and a
			// stray legacy row must not brick every later boot.
			`INSERT INTO account_sequence (tenant_id, company_id, kind, year, last)
			 SELECT s.tenant_id, c.id, 'out_invoice', s.year, MAX(s.last)
			   FROM sale_sequence s
			   JOIN LATERAL (
			     SELECT id FROM company
			      WHERE tenant_id = s.tenant_id AND deleted_at IS NULL
			      ORDER BY is_default DESC, created_at LIMIT 1
			   ) c ON true
			  WHERE s.kind = 'invoice'
			  GROUP BY s.tenant_id, c.id, s.year
			 ON CONFLICT (tenant_id, company_id, kind, year)
			 DO UPDATE SET last = GREATEST(account_sequence.last, EXCLUDED.last)`,
			// One synthetic payment per paid invoice, soft-deleted ones
			// included: a historical payment stays a historical payment.
			fmt.Sprintf(`INSERT INTO account_payment (id, tenant_id, created_at, updated_at, deleted_at,
				move_id, company_id, date, amount, method, reference, provider)
			 SELECT uuidv7(), i.tenant_id, i.updated_at, i.updated_at, NULL,
				i.id, %s, i.updated_at, COALESCE(i.total, 0), 'transfer', 'migrated', NULL
			   FROM invoice i WHERE i.status = 'paid'`, company),
		}
		for _, stmt := range statements {
			// #nosec G201 — statements are built from this file's constants.
			if _, err := tx.Exec(ctx, stmt); err != nil {
				return fmt.Errorf("accounting: migrate legacy sale: %w", err)
			}
		}

		if err := rekeyLegacyAnchors(ctx, tx); err != nil {
			return err
		}

		// Renaming a table a view depends on would fail (or silently drop
		// the dependency); surface it instead of copying around it.
		var hasView bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM pg_depend d
			JOIN pg_class v ON v.oid = d.objid
			JOIN pg_class t ON t.oid = d.refobjid
			WHERE d.deptype = 'n' AND v.relkind = 'v'
			  AND t.relname IN ('invoice', 'sale_line', 'sale_line_tax', 'invoice_recipient', 'sale_tax', 'product_tax'))`).Scan(&hasView); err != nil {
			return fmt.Errorf("accounting: check for views on legacy tables: %w", err)
		}
		if hasView {
			return fmt.Errorf("accounting: a view depends on a legacy sale table; refusing to rename it")
		}
		for _, rename := range [][2]string{
			{"invoice", "legacy_invoice"},
			{"sale_line", "legacy_sale_line"},
			{"sale_line_tax", "legacy_sale_line_tax"},
			{"invoice_recipient", "legacy_invoice_recipient"},
			{"sale_tax", "legacy_sale_tax"},
			{"product_tax", "legacy_product_tax"},
		} {
			// #nosec G201 — rename pairs are constants above.
			if _, err := tx.Exec(ctx, fmt.Sprintf("ALTER TABLE %s RENAME TO %s", rename[0], rename[1])); err != nil {
				return fmt.Errorf("accounting: rename %s to %s: %w", rename[0], rename[1], err)
			}
		}
		return nil
	})
}

// rekeyLegacyAnchors rewrites every reference to a renamed legacy sale
// table so rows keep pointing at the accounting tables that took over.
// Ids do not change; only the names do. Each anchor table is guarded by an
// information_schema existence check, so a fresh database without those
// tables is a no-op. report_archive is never touched.
func rekeyLegacyAnchors(ctx context.Context, tx *orm.Tx) error {
	tableExists := func(table string) (bool, error) {
		var ok bool
		err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.tables
			WHERE table_schema = current_schema() AND table_name = $1)`, table).Scan(&ok)
		return ok, err
	}
	renames := [][2]string{
		{"invoice", "account_move"},
		{"sale_line", "account_move_line"},
		{"sale_line_tax", "account_move_line_tax"},
		{"invoice_recipient", "account_move_recipient"},
		{"sale_tax", "account_tax"},
		{"product_tax", "account_product_tax"},
	}
	// Direct name anchors: table_name in the record-linked tables, entity
	// in the view/filter tables.
	for _, anchor := range []struct{ table, column string }{
		{"picture", "table_name"},
		{"attachment", "table_name"},
		{"notebook_page", "table_name"},
		{"chatter_message", "table_name"},
		{"saved_filter", "entity"},
		{"graph_field", "entity"},
		{"user_view_layout", "entity"},
		{"role_view_permission", "entity"},
	} {
		ok, err := tableExists(anchor.table)
		if err != nil {
			return fmt.Errorf("accounting: look for anchor table %s: %w", anchor.table, err)
		}
		if !ok {
			continue
		}
		for _, pair := range renames {
			// #nosec G201 — anchor table/column and pairs are constants above.
			if _, err := tx.Exec(ctx, fmt.Sprintf("UPDATE %s SET %s = $1 WHERE %s = $2",
				anchor.table, anchor.column, anchor.column), pair[1], pair[0]); err != nil {
				return fmt.Errorf("accounting: re-key %s.%s %s -> %s: %w", anchor.table, anchor.column, pair[0], pair[1], err)
			}
		}
	}

	// app_settings view keys: only the three prefixes below rewrite. The
	// trailing dot keeps views.sale_line. from matching views.sale_line_tax.
	if ok, err := tableExists("app_settings"); err != nil {
		return fmt.Errorf("accounting: look for anchor table app_settings: %w", err)
	} else if ok {
		for _, prefix := range [][2]string{
			{"views.invoice.", "views.account_move."},
			{"views.sale_line.", "views.account_move_line."},
			{"views.sale_tax.", "views.account_tax."},
		} {
			if _, err := tx.Exec(ctx, `UPDATE app_settings SET key = $1 || substring(key from length($2) + 1)
				WHERE key LIKE $2 || '%'`, prefix[1], prefix[0]); err != nil {
				return fmt.Errorf("accounting: re-key app_settings %s -> %s: %w", prefix[0], prefix[1], err)
			}
		}
	}

	// permissions codes are old:old:action; rewrite both segments, leaving
	// every other code (including mixed ones) untouched.
	if ok, err := tableExists("permissions"); err != nil {
		return fmt.Errorf("accounting: look for anchor table permissions: %w", err)
	} else if ok {
		for _, pair := range renames {
			// Collect first: updating while the SELECT is open would
			// interleave statements on the same transaction.
			rows, err := tx.Query(ctx, `SELECT id, code FROM permissions
				WHERE code LIKE $1 || ':' || $1 || ':%' ORDER BY code`, pair[0])
			if err != nil {
				return fmt.Errorf("accounting: look for permissions %s: %w", pair[0], err)
			}
			type legacyPermission struct {
				id   uuid.UUID
				code string
			}
			var matched []legacyPermission
			for rows.Next() {
				var row legacyPermission
				if err := rows.Scan(&row.id, &row.code); err != nil {
					rows.Close()
					return fmt.Errorf("accounting: scan permissions %s: %w", pair[0], err)
				}
				matched = append(matched, row)
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return fmt.Errorf("accounting: scan permissions %s: %w", pair[0], err)
			}
			rows.Close()

			for _, row := range matched {
				parts := strings.SplitN(row.code, ":", 3)
				if len(parts) != 3 {
					continue
				}
				target := pair[1] + ":" + pair[1] + ":" + parts[2]
				// Skip rows whose target already exists (a fresh seed
				// may have created it): keep the legacy row and leave
				// role_permissions alone rather than violating the
				// unique index on permissions.code.
				var exists bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM permissions
					WHERE code = $1 AND id <> $2)`, target, row.id).Scan(&exists); err != nil {
					return fmt.Errorf("accounting: look for permission %s: %w", target, err)
				}
				if exists {
					continue
				}
				if _, err := tx.Exec(ctx, `UPDATE permissions SET code = $1 WHERE id = $2`, target, row.id); err != nil {
					return fmt.Errorf("accounting: re-key permissions %s -> %s: %w", pair[0], pair[1], err)
				}
			}
		}
	}

	// mail_template: the invoice-sent key moves to the accounting module.
	if ok, err := tableExists("mail_template"); err != nil {
		return fmt.Errorf("accounting: look for anchor table mail_template: %w", err)
	} else if ok {
		if _, err := tx.Exec(ctx, `UPDATE mail_template SET key = 'accounting.invoice_sent'
			WHERE key = 'sale.invoice_sent'`); err != nil {
			return fmt.Errorf("accounting: re-key mail_template sale.invoice_sent: %w", err)
		}
	}
	return nil
}
