package accounting

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"core/internal/testdb"
	_ "core/modules/company"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var legacyDDL = []string{
	`DROP TABLE IF EXISTS legacy_invoice CASCADE`,
	`DROP TABLE IF EXISTS legacy_sale_line CASCADE`,
	`DROP TABLE IF EXISTS legacy_sale_line_tax CASCADE`,
	`DROP TABLE IF EXISTS legacy_invoice_recipient CASCADE`,
	`DROP TABLE IF EXISTS legacy_sale_tax CASCADE`,
	`DROP TABLE IF EXISTS legacy_product_tax CASCADE`,
	`DROP TABLE IF EXISTS quote CASCADE`,
	`DROP TABLE IF EXISTS sale_tax CASCADE`,
	`DROP TABLE IF EXISTS invoice CASCADE`,
	`DROP TABLE IF EXISTS sale_line CASCADE`,
	`DROP TABLE IF EXISTS sale_line_tax CASCADE`,
	`DROP TABLE IF EXISTS invoice_recipient CASCADE`,
	`DROP TABLE IF EXISTS product_tax CASCADE`,
	`DROP TABLE IF EXISTS sale_sequence CASCADE`,
	`CREATE TABLE sale_tax (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		name text NOT NULL DEFAULT '',
		kind text NOT NULL DEFAULT '',
		rate double precision NOT NULL DEFAULT 0,
		amount double precision NOT NULL DEFAULT 0,
		rank integer NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE invoice (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		logo boolean,
		issuer_name text,
		issuer_address_number integer,
		issuer_address_complement text,
		issuer_address_street text,
		issuer_address_zip_code text,
		issuer_address_city text,
		issuer_address_state text,
		issuer_address_country text,
		issuer_phone text,
		issuer_email text,
		number text NOT NULL DEFAULT '',
		issue_date timestamptz,
		subject text NOT NULL DEFAULT '',
		customer_id uuid,
		customer_name text NOT NULL DEFAULT '',
		customer_email text NOT NULL DEFAULT '',
		customer_address_number integer,
		customer_address_complement text NOT NULL DEFAULT '',
		customer_address_street text NOT NULL DEFAULT '',
		customer_address_zip_code text NOT NULL DEFAULT '',
		customer_address_city text NOT NULL DEFAULT '',
		customer_address_state text NOT NULL DEFAULT '',
		customer_address_country text NOT NULL DEFAULT '',
		due_date timestamptz,
		delivery_date timestamptz,
		pricing_date text,
		status text NOT NULL DEFAULT '',
		reference text NOT NULL DEFAULT '',
		quote_id uuid,
		subtotal double precision,
		tax_amount double precision,
		total double precision,
		payment_method text NOT NULL DEFAULT '',
		payment_terms text NOT NULL DEFAULT '',
		legal_notice text NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE sale_line (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		invoice_id uuid NOT NULL,
		variant_id uuid NOT NULL,
		variant_name text NOT NULL DEFAULT '',
		quantity double precision NOT NULL DEFAULT 0,
		uom_id uuid,
		unit text NOT NULL DEFAULT '',
		unit_price double precision NOT NULL DEFAULT 0,
		total double precision NOT NULL DEFAULT 0,
		subtotal double precision NOT NULL DEFAULT 0,
		price_list_id uuid,
		price_locked boolean
	)`,
	`CREATE TABLE sale_line_tax (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		sale_line_id uuid NOT NULL,
		sale_tax_id uuid NOT NULL
	)`,
	`CREATE TABLE invoice_recipient (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		invoice_id uuid NOT NULL,
		contact_id uuid NOT NULL
	)`,
	`CREATE TABLE product_tax (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		product_id uuid NOT NULL,
		sale_tax_id uuid NOT NULL
	)`,
	`CREATE TABLE sale_sequence (
		tenant_id uuid NOT NULL,
		company_id uuid NOT NULL,
		kind text NOT NULL,
		year integer NOT NULL,
		last integer NOT NULL,
		PRIMARY KEY (tenant_id, company_id, kind, year)
	)`,
	`CREATE TABLE quote (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		created_at timestamptz NOT NULL DEFAULT now(),
		updated_at timestamptz NOT NULL DEFAULT now(),
		deleted_at timestamptz,
		number text NOT NULL DEFAULT ''
	)`,
}

// openIsolatedTestDB returns an orm.App on a fresh, throwaway database.
// The legacy-migration tests DROP and CREATE the legacy and anchor tables
// and rename tables globally, so they must not share testdb's database:
// other packages run concurrently against it (go test ./...) and would see
// their tables vanish mid-test. The database is dropped when t ends.
func openIsolatedTestDB(t *testing.T) *orm.App {
	t.Helper()
	ctx := context.Background()
	u, err := url.Parse(testdb.DSN(t))
	if err != nil {
		t.Fatalf("legacy test: parse TEST_DSN: %v", err)
	}
	name := fmt.Sprintf("eerp_legacy_%s", uuid.NewString()[:12])
	maintURL := *u
	maintURL.Path = "/postgres"
	maint, err := pgx.Connect(ctx, maintURL.String())
	if err != nil {
		t.Fatalf("legacy test: maintenance connection: %v", err)
	}
	defer func() { _ = maint.Close(ctx) }()
	// #nosec G201 — name is generated from a UUID hex prefix, never user input.
	if _, err := maint.Exec(ctx, fmt.Sprintf(`CREATE DATABASE %s`, pgx.Identifier{name}.Sanitize())); err != nil {
		t.Fatalf("legacy test: create database %s: %v", name, err)
	}
	// Registered first so it runs after the app's own cleanup below.
	t.Cleanup(func() {
		if maint, err := pgx.Connect(ctx, maintURL.String()); err == nil {
			defer func() { _ = maint.Close(ctx) }()
			_, _ = maint.Exec(ctx, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, name)
			_, _ = maint.Exec(ctx, fmt.Sprintf(`DROP DATABASE IF EXISTS %s`, pgx.Identifier{name}.Sanitize()))
		}
	})
	u.Path = "/" + name
	app, err := orm.New(orm.Config{DSN: u.String()}, nil)
	if err != nil {
		t.Fatalf("legacy test: open: %v", err)
	}
	t.Cleanup(func() { _ = app.Close() })
	return app
}

func execLegacy(t *testing.T, app *orm.App, sql string, args ...any) {
	t.Helper()
	if _, err := app.DB.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("exec %q: %v", sql, err)
	}
}

func createLegacyTables(t *testing.T, app *orm.App) {
	t.Helper()
	for _, ddl := range legacyDDL {
		execLegacy(t, app, ddl)
	}
}

// dropLegacyTables undoes createLegacyTables: only the leading DROP
// statements of legacyDDL (everything before the first CREATE TABLE).
func dropLegacyTables(t *testing.T, app *orm.App) {
	t.Helper()
	for _, ddl := range legacyDDL {
		if strings.HasPrefix(ddl, "DROP TABLE") {
			execLegacy(t, app, ddl)
			continue
		}
		break
	}
}

// anchorDDL creates minimal stand-ins for the tables whose rows point at a
// legacy sale table by name (table_name / entity / key / code), plus a
// report_archive row that must never be touched. Only the anchor test uses
// them; the other tests run without these tables to prove the existence
// guards make the re-keying a no-op on a fresh database.
var anchorDDL = []string{
	`DROP TABLE IF EXISTS picture CASCADE`,
	`DROP TABLE IF EXISTS attachment CASCADE`,
	`DROP TABLE IF EXISTS notebook_page CASCADE`,
	`DROP TABLE IF EXISTS chatter_message CASCADE`,
	`DROP TABLE IF EXISTS saved_filter CASCADE`,
	`DROP TABLE IF EXISTS graph_field CASCADE`,
	`DROP TABLE IF EXISTS user_view_layout CASCADE`,
	`DROP TABLE IF EXISTS role_view_permission CASCADE`,
	`DROP TABLE IF EXISTS app_settings CASCADE`,
	`DROP TABLE IF EXISTS permissions CASCADE`,
	`DROP TABLE IF EXISTS mail_template CASCADE`,
	`DROP TABLE IF EXISTS report_archive CASCADE`,
	`CREATE TABLE picture (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, table_name text NOT NULL DEFAULT '')`,
	`CREATE TABLE attachment (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, table_name text NOT NULL DEFAULT '')`,
	`CREATE TABLE notebook_page (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, table_name text NOT NULL DEFAULT '')`,
	`CREATE TABLE chatter_message (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, table_name text NOT NULL DEFAULT '')`,
	`CREATE TABLE saved_filter (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, entity text NOT NULL DEFAULT '')`,
	`CREATE TABLE graph_field (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, entity text NOT NULL DEFAULT '')`,
	`CREATE TABLE user_view_layout (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, entity text NOT NULL DEFAULT '')`,
	`CREATE TABLE role_view_permission (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, entity text NOT NULL DEFAULT '')`,
	`CREATE TABLE app_settings (
		id uuid NOT NULL PRIMARY KEY,
		tenant_id uuid NOT NULL,
		company_id uuid,
		key text NOT NULL DEFAULT '',
		value text NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE permissions (id uuid NOT NULL PRIMARY KEY, code text NOT NULL DEFAULT '', module text NOT NULL DEFAULT '')`,
	`CREATE TABLE mail_template (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, key text NOT NULL DEFAULT '', locale text NOT NULL DEFAULT '')`,
	`CREATE TABLE report_archive (id uuid NOT NULL PRIMARY KEY, tenant_id uuid NOT NULL, table_name text NOT NULL DEFAULT '')`,
}

func createAnchorTables(t *testing.T, app *orm.App) {
	t.Helper()
	for _, ddl := range anchorDDL {
		execLegacy(t, app, ddl)
	}
}

// dropAnchorTables undoes createAnchorTables: only the leading DROP
// statements of anchorDDL (everything before the first CREATE TABLE).
func dropAnchorTables(t *testing.T, app *orm.App) {
	t.Helper()
	for _, ddl := range anchorDDL {
		if strings.HasPrefix(ddl, "DROP TABLE") {
			execLegacy(t, app, ddl)
			continue
		}
		break
	}
}

func nullableFloat(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullableUUID(v *uuid.UUID) any {
	if v == nil {
		return nil
	}
	return *v
}

func insertLegacyInvoice(t *testing.T, app *orm.App, id, tenant uuid.UUID, status, number string, quoteID *uuid.UUID, subtotal, taxAmount, total *float64, updatedAt time.Time) {
	t.Helper()
	execLegacy(t, app, `INSERT INTO invoice
		(id, tenant_id, created_at, updated_at, number, subject, customer_id, customer_name, customer_email,
		 customer_address_number, customer_address_complement, customer_address_street, customer_address_zip_code,
		 customer_address_city, customer_address_state, customer_address_country, status, reference, quote_id,
		 subtotal, tax_amount, total, payment_method, payment_terms, legal_notice)
		VALUES ($1,$2,$3,$4,$5,'Subject',$6,'Cust Name','cust@example.test',12,'Apt 1','1 Main St','75001','Paris','IL','FR',
		 $7,$8,$9,$10,$11,$12,'card','net30','')`,
		id, tenant, updatedAt, updatedAt, number, uuid.New(), status, "PO-"+number, nullableUUID(quoteID),
		nullableFloat(subtotal), nullableFloat(taxAmount), nullableFloat(total))
}

func queryInt(t *testing.T, app *orm.App, query string, args ...any) int {
	t.Helper()
	var n int
	if err := app.DB.QueryRow(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return n
}

func tableExists(t *testing.T, app *orm.App, table string) bool {
	t.Helper()
	var ok bool
	if err := app.DB.QueryRow(context.Background(),
		`SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1)`, table).Scan(&ok); err != nil {
		t.Fatalf("check table %s: %v", table, err)
	}
	return ok
}

func TestMigrateLegacySale(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)

	tenant, companyID := uuid.New(), uuid.UUID{}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Test Co', true) RETURNING id`, tenant).Scan(&companyID); err != nil {
		t.Fatalf("insert company: %v", err)
	}
	t.Cleanup(func() {
		for _, table := range []string{
			"account_move_line_tax", "account_move_line", "account_move_recipient",
			"account_move", "account_payment", "account_sequence",
			"account_product_tax", "account_tax", "company",
		} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})

	taxID, lineID, lineTaxID, recipientID, productTaxID := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	execLegacy(t, app, `INSERT INTO sale_tax (id, tenant_id, name, kind, rate, amount, rank) VALUES ($1,$2,'VAT 20%','percentage',0.20,0,0)`, taxID, tenant)

	quoteID := uuid.New()
	execLegacy(t, app, `INSERT INTO quote (id, tenant_id, number) VALUES ($1,$2,'QT-2026-0009')`, quoteID, tenant)

	paidUpdated := time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC)
	f := func(v float64) *float64 { return &v }
	ids := map[string]uuid.UUID{}
	for _, status := range []string{"draft", "confirmed", "overdue", "sent", "paid", "cancelled"} {
		id := uuid.New()
		ids[status] = id
		var quote *uuid.UUID
		if status == "confirmed" {
			quote = &quoteID
		}
		insertLegacyInvoice(t, app, id, tenant, status, "INV-2026-"+status, quote, f(100), f(20), f(120), paidUpdated)
	}
	// Paid row with a NULL total must still get exactly one payment of 0 and payment_state 'paid'.
	paidNullID := uuid.New()
	ids["paid_null"] = paidNullID
	insertLegacyInvoice(t, app, paidNullID, tenant, "paid", "INV-2026-paid_null", nil, f(100), f(20), nil, paidUpdated)

	execLegacy(t, app, `INSERT INTO sale_line (id, tenant_id, invoice_id, variant_id, variant_name, quantity, unit, unit_price, subtotal, total)
		VALUES ($1,$2,$3,$4,'Widget Standard',2,'pcs',50,100,120)`, lineID, tenant, ids["draft"], uuid.New())
	execLegacy(t, app, `INSERT INTO sale_line_tax (id, tenant_id, sale_line_id, sale_tax_id) VALUES ($1,$2,$3,$4)`, lineTaxID, tenant, lineID, taxID)
	execLegacy(t, app, `INSERT INTO invoice_recipient (id, tenant_id, invoice_id, contact_id) VALUES ($1,$2,$3,$4)`, recipientID, tenant, ids["draft"], uuid.New())
	execLegacy(t, app, `INSERT INTO product_tax (id, tenant_id, product_id, sale_tax_id) VALUES ($1,$2,$3,$4)`, productTaxID, tenant, uuid.New(), taxID)
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2026,7)`, tenant, companyID)
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'quote',2026,3)`, tenant, companyID)

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}

	// Moves: ids, type, company, partner snapshot, amounts, origin.
	for _, status := range []string{"draft", "confirmed", "overdue", "sent", "paid", "cancelled", "paid_null"} {
		id := ids[status]
		var moveType, state, paymentState string
		var isSent bool
		var company uuid.UUID
		var untaxed, tax, total, paid, residual float64
		var number, partnerName string
		if err := app.DB.QueryRow(ctx, `SELECT move_type, state, payment_state, is_sent, company_id,
			amount_untaxed, amount_tax, amount_total, amount_paid, amount_residual, number, partner_name
			FROM account_move WHERE id = $1`, id).Scan(&moveType, &state, &paymentState, &isSent, &company,
			&untaxed, &tax, &total, &paid, &residual, &number, &partnerName); err != nil {
			t.Fatalf("account_move %s (%s): %v", status, id, err)
		}
		if moveType != "out_invoice" || company != companyID || partnerName != "Cust Name" {
			t.Errorf("%s: move_type=%q company=%v partner=%q", status, moveType, company, partnerName)
		}
		if number != "INV-2026-"+status {
			t.Errorf("%s: number = %q, want verbatim %q", status, number, "INV-2026-"+status)
		}
		if untaxed != 100 || tax != 20 || total != 120 {
			if !(status == "paid_null" && untaxed == 100 && tax == 20 && total == 0) {
				t.Errorf("%s: amounts untaxed=%v tax=%v total=%v, want 100/20/120 (paid_null total 0)", status, untaxed, tax, total)
			}
		}
		var wantState string
		switch status {
		case "draft":
			wantState = "draft"
		case "cancelled":
			wantState = "cancelled"
		default:
			wantState = "posted"
		}
		if state != wantState {
			t.Errorf("%s: state = %q, want %q", status, state, wantState)
		}
		wantIsSent := status == "sent" || status == "paid" || status == "paid_null"
		if isSent != wantIsSent {
			t.Errorf("%s: is_sent = %v, want %v", status, isSent, wantIsSent)
		}
		if status == "paid" || status == "paid_null" {
			if paymentState != "paid" || paid != 120 && status == "paid" || residual != 0 {
				if status == "paid" && (paymentState != "paid" || paid != 120 || residual != 0) {
					t.Errorf("paid: payment_state=%q paid=%v residual=%v, want paid/120/0", paymentState, paid, residual)
				}
				if status == "paid_null" && (paymentState != "paid" || paid != 0 || residual != 0) {
					t.Errorf("paid_null: payment_state=%q paid=%v residual=%v, want paid/0/0", paymentState, paid, residual)
				}
			}
		} else if paymentState != "not_paid" || paid != 0 || residual != 120 {
			t.Errorf("%s: payment_state=%q paid=%v residual=%v, want not_paid/0/120", status, paymentState, paid, residual)
		}
	}
	// Origin from quote_id (confirmed row).
	var originTable, originRef string
	var originID uuid.UUID
	if err := app.DB.QueryRow(ctx, `SELECT origin_table, origin_id, origin_ref FROM account_move WHERE id = $1`, ids["confirmed"]).Scan(&originTable, &originID, &originRef); err != nil {
		t.Fatalf("origin: %v", err)
	}
	if originTable != "quote" || originID != quoteID || originRef != "QT-2026-0009" {
		t.Errorf("origin = %q/%v/%q, want quote/%v/QT-2026-0009", originTable, originID, originRef, quoteID)
	}

	// Line, junction, recipient, product tax, account_tax.
	var moveID uuid.UUID
	var name string
	var taxRate float64
	if err := app.DB.QueryRow(ctx, `SELECT move_id, name, tax_rate FROM account_move_line WHERE id = $1`, lineID).Scan(&moveID, &name, &taxRate); err != nil {
		t.Fatalf("account_move_line: %v", err)
	}
	if moveID != ids["draft"] || name != "Widget Standard" || taxRate != 0 {
		t.Errorf("line: move_id=%v name=%q tax_rate=%v", moveID, name, taxRate)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_move_line_tax WHERE id=$1 AND move_line_id=$2 AND tax_id=$3`, lineTaxID, lineID, taxID); n != 1 {
		t.Errorf("account_move_line_tax row missing")
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_move_recipient WHERE id=$1 AND move_id=$2`, recipientID, ids["draft"]); n != 1 {
		t.Errorf("account_move_recipient row missing")
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_product_tax WHERE id=$1 AND tax_id=$2`, productTaxID, taxID); n != 1 {
		t.Errorf("account_product_tax row missing")
	}
	var taxUse string
	if err := app.DB.QueryRow(ctx, `SELECT type_tax_use FROM account_tax WHERE id=$1`, taxID).Scan(&taxUse); err != nil || taxUse != "sale" {
		t.Errorf("account_tax type_tax_use = %q err=%v", taxUse, err)
	}

	// Synthetic payments: exactly one per paid row.
	for _, status := range []string{"paid", "paid_null"} {
		id := ids[status]
		var count int
		var amount float64
		var method, reference string
		var date time.Time
		var comp uuid.UUID
		if err := app.DB.QueryRow(ctx, `SELECT count(*), coalesce(max(amount),0), coalesce(max(method),''), coalesce(max(reference),''), max(date), coalesce(max(company_id::text),'')::uuid FROM account_payment WHERE move_id=$1 GROUP BY move_id`, id).Scan(&count, &amount, &method, &reference, &date, &comp); err != nil {
			t.Fatalf("payments for %s: %v", status, err)
		}
		wantAmount := 120.0
		if status == "paid_null" {
			wantAmount = 0
		}
		if count != 1 || amount != wantAmount || method != "transfer" || reference != "migrated" || !date.Equal(paidUpdated) || comp != companyID {
			t.Errorf("%s payment: count=%d amount=%v method=%q ref=%q date=%v company=%v", status, count, amount, method, reference, date, comp)
		}
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_payment WHERE tenant_id=$1`, tenant); n != 2 {
		t.Errorf("account_payment count = %d, want 2", n)
	}

	// Sequences.
	if n := queryInt(t, app, `SELECT count(*) FROM account_sequence WHERE tenant_id=$1 AND company_id=$2 AND kind='out_invoice' AND year=2026 AND last=7`, tenant, companyID); n != 1 {
		t.Errorf("account_sequence out_invoice row missing")
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_sequence WHERE tenant_id=$1 AND kind='quote'`, tenant); n != 0 {
		t.Errorf("quote sequence must not be copied")
	}

	// Renames.
	for _, legacy := range []string{"legacy_invoice", "legacy_sale_line", "legacy_sale_line_tax", "legacy_invoice_recipient", "legacy_sale_tax", "legacy_product_tax"} {
		if !tableExists(t, app, legacy) {
			t.Errorf("table %s missing after migration", legacy)
		}
	}
	for _, gone := range []string{"invoice", "sale_line", "sale_line_tax", "invoice_recipient", "sale_tax", "product_tax"} {
		if tableExists(t, app, gone) {
			t.Errorf("table %s should have been renamed", gone)
		}
	}
	if !tableExists(t, app, "sale_sequence") {
		t.Errorf("sale_sequence must not be renamed")
	}

	// Second call: strict no-op.
	counts := map[string]int{}
	for _, table := range []string{"account_move", "account_payment", "account_tax", "account_move_line", "account_sequence"} {
		counts[table] = queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1`, tenant)
	}
	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("second MigrateLegacySale: %v", err)
	}
	for table, want := range counts {
		if got := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1`, tenant); got != want {
			t.Errorf("second call changed %s: %d -> %d", table, want, got)
		}
	}
}

func TestMigrateLegacySaleTenantWithoutCompany(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)

	tenant := uuid.New()
	insertLegacyInvoice(t, app, uuid.New(), tenant, "paid", "INV-2026-orphan", nil, nil, nil, nil, time.Now().UTC())
	if err := MigrateLegacySale(ctx, app.DB); err == nil {
		t.Fatal("expected error for tenant with invoices but no company")
	}
	if !tableExists(t, app, "invoice") || tableExists(t, app, "legacy_invoice") {
		t.Error("failed migration must roll back: invoice should still exist, legacy_invoice should not")
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_move WHERE tenant_id=$1`, tenant); n != 0 {
		t.Errorf("rolled-back migration left %d account_move rows", n)
	}
}

func TestMigrateLegacySaleSoftDeletedPaid(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)

	tenant, companyID := uuid.New(), uuid.UUID{}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Test Co', true) RETURNING id`, tenant).Scan(&companyID); err != nil {
		t.Fatalf("insert company: %v", err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"account_move", "account_payment", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})

	f := func(v float64) *float64 { return &v }
	paidUpdated := time.Date(2026, 2, 10, 9, 30, 0, 0, time.UTC)
	invoiceID := uuid.New()
	insertLegacyInvoice(t, app, invoiceID, tenant, "paid", "INV-2026-deleted", nil, f(100), f(20), f(120), paidUpdated)
	execLegacy(t, app, `UPDATE invoice SET deleted_at = $2 WHERE id = $1`, invoiceID, paidUpdated)

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}

	// The soft-deleted move is copied like any other paid row.
	var state, paymentState string
	var isSent bool
	var paid, residual float64
	var deletedAt time.Time
	if err := app.DB.QueryRow(ctx, `SELECT state, payment_state, is_sent, amount_paid, amount_residual, deleted_at
		FROM account_move WHERE id = $1`, invoiceID).Scan(&state, &paymentState, &isSent, &paid, &residual, &deletedAt); err != nil {
		t.Fatalf("account_move for soft-deleted paid: %v", err)
	}
	if state != "posted" || paymentState != "paid" || !isSent || paid != 120 || residual != 0 || !deletedAt.Equal(paidUpdated) {
		t.Errorf("soft-deleted paid move: state=%q payment_state=%q is_sent=%v paid=%v residual=%v deleted_at=%v",
			state, paymentState, isSent, paid, residual, deletedAt)
	}

	// ... and it still gets exactly one synthetic payment.
	var count int
	var amount float64
	var method, reference string
	var date time.Time
	var comp uuid.UUID
	if err := app.DB.QueryRow(ctx, `SELECT count(*), coalesce(max(amount),0), coalesce(max(method),''), coalesce(max(reference),''), max(date), coalesce(max(company_id::text),'')::uuid
		FROM account_payment WHERE move_id=$1 GROUP BY move_id`, invoiceID).Scan(&count, &amount, &method, &reference, &date, &comp); err != nil {
		t.Fatalf("payments for soft-deleted paid: %v", err)
	}
	if count != 1 || amount != 120 || method != "transfer" || reference != "migrated" || !date.Equal(paidUpdated) || comp != companyID {
		t.Errorf("soft-deleted paid payment: count=%d amount=%v method=%q ref=%q date=%v company=%v",
			count, amount, method, reference, date, comp)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_payment WHERE tenant_id=$1`, tenant); n != 1 {
		t.Errorf("account_payment count = %d, want 1", n)
	}
}

func TestMigrateLegacySaleMultiCompanySequences(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)

	tenant, defaultID, otherID := uuid.New(), uuid.UUID{}, uuid.UUID{}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Default Co', true) RETURNING id`, tenant).Scan(&defaultID); err != nil {
		t.Fatalf("insert default company: %v", err)
	}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Other Co', false) RETURNING id`, tenant).Scan(&otherID); err != nil {
		t.Fatalf("insert other company: %v", err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"account_move", "account_sequence", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})

	f := func(v float64) *float64 { return &v }
	insertLegacyInvoice(t, app, uuid.New(), tenant, "draft", "INV-2026-seq", nil, f(100), f(20), f(120), time.Now().UTC())

	// Two legacy companies, same tenant/year/kind: both rewrite to the
	// default company, so the copy must aggregate to one target row.
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2026,7)`, tenant, defaultID)
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2026,9)`, tenant, otherID)
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2025,4)`, tenant, defaultID)
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2025,6)`, tenant, otherID)

	// Pre-existing target rows exercise the ON CONFLICT DO UPDATE branch:
	// 2026 keeps the larger pre-existing value, 2025 takes the larger
	// aggregated legacy value.
	execLegacy(t, app, `INSERT INTO account_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'out_invoice',2026,10)`, tenant, defaultID)
	execLegacy(t, app, `INSERT INTO account_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'out_invoice',2025,2)`, tenant, defaultID)

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}

	for _, want := range []struct {
		year int
		last int
	}{{2026, 10}, {2025, 6}} {
		if n := queryInt(t, app, `SELECT count(*) FROM account_sequence
			WHERE tenant_id=$1 AND company_id=$2 AND kind='out_invoice' AND year=$3 AND last=$4`, tenant, defaultID, want.year, want.last); n != 1 {
			t.Errorf("account_sequence year=%d last=%d: %d rows, want exactly 1", want.year, want.last, n)
		}
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_sequence WHERE tenant_id=$1 AND kind='out_invoice'`, tenant); n != 2 {
		t.Errorf("account_sequence out_invoice rows = %d, want 2 (one per year, default company only)", n)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_sequence WHERE tenant_id=$1 AND company_id=$2`, tenant, otherID); n != 0 {
		t.Errorf("non-default company must not receive account_sequence rows, got %d", n)
	}
}

// A sale_sequence row for a tenant with no company must not fail the
// migration (and with it every later boot): its numbering seed is
// skipped, the tenants that do have a company migrate normally.
func TestMigrateLegacySaleSequenceForCompanyLessTenant(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)

	tenant, companyID := uuid.New(), uuid.UUID{}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Test Co', true) RETURNING id`, tenant).Scan(&companyID); err != nil {
		t.Fatalf("insert company: %v", err)
	}
	orphanTenant := uuid.New()

	f := func(v float64) *float64 { return &v }
	insertLegacyInvoice(t, app, uuid.New(), tenant, "draft", "INV-2026-seqorphan", nil, f(100), f(20), f(120), time.Now().UTC())
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2026,7)`, tenant, companyID)
	execLegacy(t, app, `INSERT INTO sale_sequence (tenant_id, company_id, kind, year, last) VALUES ($1,$2,'invoice',2026,42)`, orphanTenant, uuid.New())

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_sequence WHERE tenant_id=$1 AND company_id=$2 AND kind='out_invoice' AND year=2026 AND last=7`, tenant, companyID); n != 1 {
		t.Errorf("account_sequence for company tenant: %d rows, want 1", n)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_sequence WHERE tenant_id=$1`, orphanTenant); n != 0 {
		t.Errorf("account_sequence for company-less tenant: %d rows, want 0", n)
	}
}

func TestMigrateLegacySaleAnchors(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)
	createAnchorTables(t, app)
	defer dropAnchorTables(t, app)

	tenant, companyID := uuid.New(), uuid.UUID{}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Test Co', true) RETURNING id`, tenant).Scan(&companyID); err != nil {
		t.Fatalf("insert company: %v", err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"account_move", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})

	f := func(v float64) *float64 { return &v }
	insertLegacyInvoice(t, app, uuid.New(), tenant, "draft", "INV-2026-anchor", nil, f(100), f(20), f(120), time.Now().UTC())

	renames := [][2]string{
		{"invoice", "account_move"},
		{"sale_line", "account_move_line"},
		{"sale_line_tax", "account_move_line_tax"},
		{"invoice_recipient", "account_move_recipient"},
		{"sale_tax", "account_tax"},
		{"product_tax", "account_product_tax"},
	}
	// table_name anchors, one row per renamed table plus an unrelated quote.
	for _, table := range []string{"picture", "attachment", "notebook_page", "chatter_message"} {
		for _, pair := range renames {
			execLegacy(t, app, `INSERT INTO `+table+` (id, tenant_id, table_name) VALUES ($1,$2,$3)`, uuid.New(), tenant, pair[0])
		}
		execLegacy(t, app, `INSERT INTO `+table+` (id, tenant_id, table_name) VALUES ($1,$2,'quote')`, uuid.New(), tenant)
	}
	// entity anchors, same coverage.
	for _, table := range []string{"saved_filter", "graph_field", "user_view_layout", "role_view_permission"} {
		for _, pair := range renames {
			execLegacy(t, app, `INSERT INTO `+table+` (id, tenant_id, entity) VALUES ($1,$2,$3)`, uuid.New(), tenant, pair[0])
		}
		execLegacy(t, app, `INSERT INTO `+table+` (id, tenant_id, entity) VALUES ($1,$2,'quote')`, uuid.New(), tenant)
	}
	// app_settings: only the three listed view prefixes rewrite; the
	// sale_line_tax / invoice_recipient / product_tax prefixes do not.
	for _, key := range []string{
		"views.invoice.fields", "views.invoice.graph",
		"views.sale_line.fields", "views.sale_tax.graph",
		"views.sale_line_tax.fields", "views.invoice_recipient.fields", "views.product_tax.fields",
		"views.quote.fields", "sale.quote",
	} {
		execLegacy(t, app, `INSERT INTO app_settings (id, tenant_id, company_id, key, value) VALUES ($1,$2,$3,$4,'{}')`, uuid.New(), tenant, companyID, key)
	}
	// permissions: exactly old:old:* codes rewrite, both segments.
	for _, code := range []string{
		"invoice:invoice:read", "sale_line:sale_line:write",
		"sale_line_tax:sale_line_tax:read", "sale_tax:sale_tax:read",
		"invoice_recipient:invoice_recipient:read", "product_tax:product_tax:read",
		"quote:quote:read", "sale:quote:read",
	} {
		execLegacy(t, app, `INSERT INTO permissions (id, code, module) VALUES ($1,$2,'sale')`, uuid.New(), code)
	}
	// mail_template: the invoice-sent key moves, other keys stay.
	execLegacy(t, app, `INSERT INTO mail_template (id, tenant_id, key, locale) VALUES ($1,$2,'sale.invoice_sent','en')`, uuid.New(), tenant)
	execLegacy(t, app, `INSERT INTO mail_template (id, tenant_id, key, locale) VALUES ($1,$2,'sale.quote_sent','en')`, uuid.New(), tenant)
	// report_archive is never touched, even though it has a table_name.
	execLegacy(t, app, `INSERT INTO report_archive (id, tenant_id, table_name) VALUES ($1,$2,'invoice')`, uuid.New(), tenant)

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}

	// Every renamed table_name / entity anchor now carries the new name,
	// no old name survives, and the unrelated quote rows are untouched.
	for _, table := range []string{"picture", "attachment", "notebook_page", "chatter_message"} {
		for _, pair := range renames {
			if n := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1 AND table_name=$2`, tenant, pair[1]); n != 1 {
				t.Errorf("%s: table_name=%q count = %d, want 1", table, pair[1], n)
			}
			if n := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1 AND table_name=$2`, tenant, pair[0]); n != 0 {
				t.Errorf("%s: stale table_name=%q count = %d, want 0", table, pair[0], n)
			}
		}
		if n := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1 AND table_name='quote'`, tenant); n != 1 {
			t.Errorf("%s: unrelated table_name='quote' count = %d, want 1", table, n)
		}
	}
	for _, table := range []string{"saved_filter", "graph_field", "user_view_layout", "role_view_permission"} {
		for _, pair := range renames {
			if n := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1 AND entity=$2`, tenant, pair[1]); n != 1 {
				t.Errorf("%s: entity=%q count = %d, want 1", table, pair[1], n)
			}
			if n := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1 AND entity=$2`, tenant, pair[0]); n != 0 {
				t.Errorf("%s: stale entity=%q count = %d, want 0", table, pair[0], n)
			}
		}
		if n := queryInt(t, app, `SELECT count(*) FROM `+table+` WHERE tenant_id=$1 AND entity='quote'`, tenant); n != 1 {
			t.Errorf("%s: unrelated entity='quote' count = %d, want 1", table, n)
		}
	}

	// app_settings keys: three prefixes rewritten, the rest unchanged.
	for _, want := range []string{
		"views.account_move.fields", "views.account_move.graph",
		"views.account_move_line.fields", "views.account_tax.graph",
	} {
		if n := queryInt(t, app, `SELECT count(*) FROM app_settings WHERE tenant_id=$1 AND key=$2`, tenant, want); n != 1 {
			t.Errorf("app_settings key %q count = %d, want 1", want, n)
		}
	}
	for _, stale := range []string{
		"views.invoice.fields", "views.invoice.graph", "views.sale_line.fields", "views.sale_tax.graph",
	} {
		if n := queryInt(t, app, `SELECT count(*) FROM app_settings WHERE tenant_id=$1 AND key=$2`, tenant, stale); n != 0 {
			t.Errorf("app_settings stale key %q count = %d, want 0", stale, n)
		}
	}
	for _, want := range []string{
		"views.sale_line_tax.fields", "views.invoice_recipient.fields", "views.product_tax.fields",
		"views.quote.fields", "sale.quote",
	} {
		if n := queryInt(t, app, `SELECT count(*) FROM app_settings WHERE tenant_id=$1 AND key=$2`, tenant, want); n != 1 {
			t.Errorf("app_settings key %q count = %d, want 1 (unchanged)", want, n)
		}
	}

	// permissions codes: both segments rewritten, others unchanged.
	for _, want := range []string{
		"account_move:account_move:read", "account_move_line:account_move_line:write",
		"account_move_line_tax:account_move_line_tax:read", "account_tax:account_tax:read",
		"account_move_recipient:account_move_recipient:read", "account_product_tax:account_product_tax:read",
	} {
		if n := queryInt(t, app, `SELECT count(*) FROM permissions WHERE code=$1`, want); n != 1 {
			t.Errorf("permissions code %q count = %d, want 1", want, n)
		}
	}
	for _, stale := range []string{
		"invoice:invoice:read", "sale_line:sale_line:write", "sale_line_tax:sale_line_tax:read",
		"sale_tax:sale_tax:read", "invoice_recipient:invoice_recipient:read", "product_tax:product_tax:read",
	} {
		if n := queryInt(t, app, `SELECT count(*) FROM permissions WHERE code=$1`, stale); n != 0 {
			t.Errorf("permissions stale code %q count = %d, want 0", stale, n)
		}
	}
	for _, want := range []string{"quote:quote:read", "sale:quote:read"} {
		if n := queryInt(t, app, `SELECT count(*) FROM permissions WHERE code=$1`, want); n != 1 {
			t.Errorf("permissions unrelated code %q count = %d, want 1", want, n)
		}
	}

	// mail_template and report_archive.
	if n := queryInt(t, app, `SELECT count(*) FROM mail_template WHERE tenant_id=$1 AND key='accounting.invoice_sent' AND locale='en'`, tenant); n != 1 {
		t.Errorf("mail_template accounting.invoice_sent count = %d, want 1", n)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM mail_template WHERE tenant_id=$1 AND key='sale.invoice_sent'`, tenant); n != 0 {
		t.Errorf("mail_template stale sale.invoice_sent count = %d, want 0", n)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM mail_template WHERE tenant_id=$1 AND key='sale.quote_sent'`, tenant); n != 1 {
		t.Errorf("mail_template unrelated sale.quote_sent count = %d, want 1", n)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM report_archive WHERE tenant_id=$1 AND table_name='invoice'`, tenant); n != 1 {
		t.Errorf("report_archive table_name='invoice' count = %d, want 1 (never touched)", n)
	}
}

func TestMigrateLegacySaleEmptyLegacyTables(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)
	createAnchorTables(t, app)
	defer dropAnchorTables(t, app)

	// Fresh database: legacy tables exist but hold no rows, and the
	// permissions catalog already carries both the legacy and the
	// accounting codes.
	for _, code := range []string{"invoice:invoice:read", "account_move:account_move:read"} {
		execLegacy(t, app, `INSERT INTO permissions (id, code, module) VALUES ($1,$2,'sale')`, uuid.New(), code)
	}

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}
	if !tableExists(t, app, "invoice") || tableExists(t, app, "legacy_invoice") {
		t.Error("empty legacy tables must be left untouched: invoice should still exist, legacy_invoice should not")
	}
	for _, code := range []string{"invoice:invoice:read", "account_move:account_move:read"} {
		if n := queryInt(t, app, `SELECT count(*) FROM permissions WHERE code=$1`, code); n != 1 {
			t.Errorf("permissions code %q count = %d, want 1 (untouched)", code, n)
		}
	}
}

func TestMigrateLegacySalePermissionTargetAlreadyExists(t *testing.T) {
	ctx := context.Background()
	app := openIsolatedTestDB(t)
	testdb.MigrateModules(t, app, "company", "accounting")
	createLegacyTables(t, app)
	defer dropLegacyTables(t, app)
	createAnchorTables(t, app)
	defer dropAnchorTables(t, app)
	// Mirror idx_permissions_code so a colliding re-key would fail.
	execLegacy(t, app, `CREATE UNIQUE INDEX idx_permissions_code_test ON permissions (code)`)

	tenant, companyID := uuid.New(), uuid.UUID{}
	if err := app.DB.QueryRow(ctx,
		`INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Test Co', true) RETURNING id`, tenant).Scan(&companyID); err != nil {
		t.Fatalf("insert company: %v", err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"account_move", "company"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})

	f := func(v float64) *float64 { return &v }
	invoiceID := uuid.New()
	insertLegacyInvoice(t, app, invoiceID, tenant, "draft", "INV-2026-collision", nil, f(100), f(20), f(120), time.Now().UTC())
	for _, code := range []string{"invoice:invoice:read", "account_move:account_move:read"} {
		execLegacy(t, app, `INSERT INTO permissions (id, code, module) VALUES ($1,$2,'sale')`, uuid.New(), code)
	}

	if err := MigrateLegacySale(ctx, app.DB); err != nil {
		t.Fatalf("MigrateLegacySale: %v", err)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM account_move WHERE id=$1`, invoiceID); n != 1 {
		t.Errorf("account_move row missing after migration")
	}
	if !tableExists(t, app, "legacy_invoice") || tableExists(t, app, "invoice") {
		t.Error("migration should have renamed invoice to legacy_invoice")
	}
	// The pre-seeded target survives exactly once; the legacy row is
	// kept rather than deleted or re-keyed onto the duplicate.
	if n := queryInt(t, app, `SELECT count(*) FROM permissions WHERE code='account_move:account_move:read'`); n != 1 {
		t.Errorf("target code count = %d, want exactly 1", n)
	}
	if n := queryInt(t, app, `SELECT count(*) FROM permissions WHERE code='invoice:invoice:read'`); n != 1 {
		t.Errorf("legacy code count = %d, want 1 (kept, not deleted)", n)
	}
}
