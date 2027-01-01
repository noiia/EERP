// Package devseed is the backend half of Settings → Developer's "full"
// demo-data volume: ~100 000 rows per business table, written with
// set-based SQL (INSERT … SELECT FROM generate_series) so it takes seconds
// instead of the hours a per-row HTTP seed would. The "light" volume stays
// the frontend's own generic-API seed (core-front/apps/shell/src/lib/dev-seed.ts).
//
// Development-only and once per group per tenant: the handler refuses
// outside environment "development", and a marker setting per group
// (MarkerKey) keeps a later run from doubling data (groups.go).
package devseed

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// MarkerKey prefixes the tenant-level app_settings keys recording which
// groups were seeded (MarkerKey + "." + group); the bare key, written before
// groups existed, means every group.
const MarkerKey = "dev.seed.full"

// Result is one table's seeded row count.
type Result struct {
	Entity  string `json:"entity"`
	Created int64  `json:"created"`
}

// ErrAlreadySeeded: every selected group was already seeded for the tenant.
// seededCRM matches the CRM rows this seed wrote: those of a seeded contact
// (the contacts' emails end in .seed.example; a CRM row has no email).
const seededCRM = `contact_id IN (SELECT id FROM contact WHERE tenant_id = $1 AND email LIKE '%.seed.example')`

var ErrAlreadySeeded = fmt.Errorf("the selected demo data was already seeded for this workspace")

// step is one set-based statement; entity names its Result row ("" = none).
type step struct {
	entity string
	sql    string
}

// analyze indexes a temp table's dense idx and refreshes planner statistics
// for it and the tables it was built from: fresh bulk-loaded tables have no
// stats, and the planner then picks nested loops that turn 100k × 100k joins
// into minutes.
// analyze2 refreshes statistics of bulk-loaded tables (no temp table).
func analyze2(tables ...string) []step {
	out := make([]step, 0, len(tables))
	for _, t := range tables {
		out = append(out, step{sql: "ANALYZE " + t})
	}
	return out
}

func analyze(temp string, tables ...string) []step {
	out := []step{{sql: "CREATE UNIQUE INDEX ON " + temp + " (idx)"}, {sql: "ANALYZE " + temp}}
	for _, t := range tables {
		out = append(out, step{sql: "ANALYZE " + t})
	}
	return out
}

// Progress receives the seed's completion (0–100) and current step label.
type Progress func(pct int, label string)

// Validate runs the checks SeedWithProgress would fail on before writing anything:
// ErrUnknownGroup, or ErrAlreadySeeded when nothing selected is left to seed.
func Validate(ctx context.Context, db *orm.DB, tenantID uuid.UUID, groups []string) error {
	seeded, err := seededGroups(ctx, db, tenantID)
	if err != nil {
		return err
	}
	seed, _, err := plan(groups, seeded)
	if err != nil {
		return err
	}
	if len(seed) == 0 {
		return ErrAlreadySeeded
	}
	return nil
}

// SeedWithProgress writes the full volume for tenantID: n rows each of contacts, CRM
// leads, products, variants, quotes, invoices and bills (with payments for
// the paid ones), rent receipts and event bookings (quote and move lines at
// 2 per document, move-line tax tags on a share of them), plus extra
// companies, the tax catalog, tags, 1 property
// per 100 receipts, and n/100 events with n/10 sessions — restricted to the
// selected groups (nil = all) and their dependencies, skipping groups this
// tenant already seeded (groups.go). Then Graph views and calculated fields
// for every list-view entity that ends up over GraphThreshold rows
// (graphs.go), and — with a store (nil = none) — a sample picture on every
// picture field of the rows seeded now (pictures.go). One transaction: all or
// nothing. ErrAlreadySeeded when every selected group was already seeded.
// progress (nil = silent) is told after every statement: one step per
// statement of the selected groups (and the prepare steps of the ones they
// use), then the pictures and graph passes.
func SeedWithProgress(ctx context.Context, db *orm.DB, store SampleStore, tenantID uuid.UUID, n int, groups []string, progress Progress) ([]Result, error) {
	if progress == nil {
		progress = func(int, string) {}
	}
	byGroup, err := groupSteps()
	if err != nil {
		return nil, err
	}
	var results []Result
	err = db.Transaction(ctx, func(tx *orm.Tx) error {
		seeded, err := seededGroups(ctx, tx, tenantID)
		if err != nil {
			return fmt.Errorf("devseed: markers: %w", err)
		}
		seed, prepare, err := plan(groups, seeded)
		if err != nil {
			return err
		}
		if len(seed) == 0 {
			return ErrAlreadySeeded
		}
		// Deterministic data run to run (random() is seeded per session).
		if _, err := tx.Exec(ctx, `SELECT setseed(0.42)`); err != nil {
			return fmt.Errorf("devseed: setseed: %w", err)
		}
		total, groupCount := 2, 0 // pictures + graphs
		for _, g := range AllGroups {
			if seed[g.Key] {
				groupCount++
			}
			for _, s := range byGroup[g.Key] {
				if seed[g.Key] || (prepare[g.Key] && s.prepare()) {
					total++
				}
			}
		}
		done, groupIndex := 0, 0
		for _, g := range AllGroups {
			if !seed[g.Key] && !prepare[g.Key] {
				continue
			}
			label := "Preparing " + g.Label
			if seed[g.Key] {
				groupIndex++
				label = fmt.Sprintf("Seeding %s (%d/%d)", g.Label, groupIndex, groupCount)
			}
			for _, s := range byGroup[g.Key] {
				if !seed[g.Key] && !s.prepare() {
					continue
				}
				progress(done*100/total, label)
				done++
				args := []any{tenantID, n}
				if !strings.Contains(s.sql, "$1") { // ANALYZE / CREATE INDEX take no parameters
					args = nil
				}
				tag, err := tx.Exec(ctx, s.sql, args...)
				if err != nil {
					return fmt.Errorf("devseed: %s: %w", s.entity, err)
				}
				if s.entity != "" {
					results = append(results, Result{Entity: s.entity, Created: tag.RowsAffected()})
				}
			}
			if seed[g.Key] {
				// uuid.Nil (the site-wide slot), not NULL: the boot backfill moves NULL rows.
				if _, err := tx.Exec(ctx, `INSERT INTO app_settings (tenant_id, company_id, key, value) VALUES ($1, $2, $3, $4)`,
					tenantID, uuid.Nil, markerKey(g.Key), time.Now().UTC().Format(time.RFC3339)); err != nil {
					return err
				}
			}
		}
		progress(done*100/total, "Adding pictures")
		done++
		if store != nil {
			pictureResults, err := seedPictures(ctx, tx, store, tenantID, seed)
			if err != nil {
				return err
			}
			results = append(results, pictureResults...)
		}
		progress(done*100/total, "Building graph views")
		graphResults, err := seedGraphs(ctx, tx, tenantID)
		if err != nil {
			return err
		}
		results = append(results, graphResults...)
		return nil
	})
	return results, err
}

// Pitfall: an uncorrelated LATERAL (SELECT … random()) is evaluated ONCE,
// not per row — every row gets the same value. Per-row variety comes from
// random() in the select list, or a hash of the row's generate_series index.
//
// Every statement takes $1 = tenant id, $2 = n (Postgres needs both used or
// typed, hence the occasional "$2::int IS NOT NULL" no-op). Temp tables
// (ON COMMIT DROP) give the seeded rows a dense 1..n index so later steps can
// pick "a random contact/variant" with a cheap equi-join instead of ORDER BY
// random(). Money columns are rounded to cents; tax rates are 0..1 fractions
// like the app's own (sale.computeLineTotal).
var steps = slices.Concat([]step{
	{"company", `
INSERT INTO company (tenant_id, name, address_number, address_street, address_zip_code, address_city, address_country, phone, email, currency, is_default)
SELECT $1, v.name, v.num, v.street, v.zip, v.city, v.country, v.phone, v.email, v.currency, false
FROM (VALUES
  ('Northwind Europe SAS', 12, 'Rue de la Paix', '75002', 'Paris', 'France', '+33 1 55 00 00 00', 'contact@northwind-eu.example', 'EUR'),
  ('Northwind UK Ltd', 221, 'Baker Street', 'NW1 6XE', 'London', 'United Kingdom', '+44 20 7946 0000', 'hello@northwind-uk.example', 'GBP'),
  ('Northwind Americas Inc', 350, 'Fifth Avenue', '10118', 'New York', 'United States', '+1 212 555 0100', 'sales@northwind-us.example', 'USD')
) AS v(name, num, street, zip, city, country, phone, email, currency)
WHERE $2::int IS NOT NULL`},

	{"", `
CREATE TEMP TABLE seed_companies ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY is_default DESC, name) AS idx, id, name, address_number, address_street, address_zip_code, address_city, address_country, phone, email
FROM company WHERE tenant_id = $1 AND deleted_at IS NULL AND $2::int IS NOT NULL`},
}, analyze("seed_companies", "company"), []step{

	// Seeded taxes stay at rank 0 (the insert names no rank column): all
	// taxes share one rank, so the seed's rate-sum formulas below stay exact.
	// The purchase taxes carry distinct names so the product-tax picks by
	// name below never match two rows.
	{"account_tax", `
INSERT INTO account_tax (tenant_id, name, kind, rate, amount, type_tax_use)
SELECT $1, v.name, v.kind, v.rate, v.amount, v.use
FROM (VALUES
  ('VAT 20%', 'percentage', 0.2, 0, 'sale'), ('VAT 10%', 'percentage', 0.1, 0, 'sale'),
  ('VAT 5.5%', 'percentage', 0.055, 0, 'sale'), ('VAT 2.1%', 'percentage', 0.021, 0, 'sale'),
  ('Local levy 1%', 'percentage', 0.01, 0, 'sale'), ('Eco-participation', 'fixed', 0, 0.5, 'sale'),
  ('Purchase VAT 20%', 'percentage', 0.2, 0, 'purchase'), ('Purchase VAT 10%', 'percentage', 0.1, 0, 'purchase')
) AS v(name, kind, rate, amount, use)
WHERE $2::int IS NOT NULL`},

	{"product", `
INSERT INTO product (tenant_id, name, reference, unit_price, created_at)
SELECT $1,
  (ARRAY['Premium','Compact','Industrial','Eco','Pro','Smart','Classic','Heavy-duty','Wireless','Modular','Organic','Deluxe'])[1 + i % 12]
    || ' ' || (ARRAY['drill','consulting hour','server rack','desk','sensor','cable','license','pump','valve','lamp','router','chair','panel','filter','battery','training day','printer','monitor','bracket','gasket'])[1 + (i / 12) % 20]
    || ' ' || i,
  'SEED-' || lpad(i::text, 6, '0'),
  round((5 + random() * 1995)::numeric, 2),
  now() - random() * interval '730 days'
FROM generate_series(1, $2) AS i`},

	// Each product's VAT, picked from its seed number (6 in 10 at 20%, 2 at
	// 10%, 1 at 5.5%, 1 at 2.1%), linked to the catalog's matching tax — none
	// without the tax catalog group.
	{"account_product_tax", `
INSERT INTO account_product_tax (tenant_id, product_id, tax_id)
SELECT p.tenant_id, p.id, t.id
FROM product p
JOIN account_tax t ON t.tenant_id = p.tenant_id AND t.kind = 'percentage' AND t.deleted_at IS NULL
  AND t.name = CASE WHEN substring(p.reference from 6)::int % 10 < 6 THEN 'VAT 20%'
                    WHEN substring(p.reference from 6)::int % 10 < 8 THEN 'VAT 10%'
                    WHEN substring(p.reference from 6)::int % 10 < 9 THEN 'VAT 5.5%' ELSE 'VAT 2.1%' END
WHERE p.tenant_id = $1 AND p.reference LIKE 'SEED-%' AND $2::int IS NOT NULL`},

	// Each product's vendor tax, picked from its seed number like the
	// customer one above (6 in 10 at 20%, the rest at 10%), so bills can
	// be taxed from account_product_supplier_tax.
	{"account_product_supplier_tax", `
INSERT INTO account_product_supplier_tax (tenant_id, product_id, tax_id)
SELECT p.tenant_id, p.id, t.id
FROM product p
JOIN account_tax t ON t.tenant_id = p.tenant_id AND t.kind = 'percentage' AND t.deleted_at IS NULL
  AND t.name = CASE WHEN substring(p.reference from 6)::int % 10 < 6 THEN 'Purchase VAT 20%' ELSE 'Purchase VAT 10%' END
WHERE p.tenant_id = $1 AND p.reference LIKE 'SEED-%' AND $2::int IS NOT NULL`},

	{"product_variant", `
INSERT INTO product_variant (tenant_id, product_id, name, unit_price, created_at)
SELECT $1, p.id, p.name || ' — ' || (ARRAY['S','M','L','XL','Standard','Plus'])[1 + (row_number() OVER (ORDER BY p.reference))::int % 6],
  CASE WHEN random() < 0.3 THEN round((p.unit_price * (0.9 + random() * 0.3))::numeric, 2) END,
  p.created_at
FROM product p WHERE p.tenant_id = $1 AND p.reference LIKE 'SEED-%' AND $2::int IS NOT NULL`},

	// ~5% of the variants carry an extra tax of their own (sale's variant_tax).
	{"variant_tax", `
INSERT INTO variant_tax (tenant_id, variant_id, sale_tax_id)
SELECT $1, v.id, t.id
FROM product_variant v JOIN product p ON p.id = v.product_id
JOIN LATERAL (SELECT id FROM account_tax WHERE tenant_id = $1 AND name = 'VAT 5.5%' AND deleted_at IS NULL ORDER BY created_at LIMIT 1) t ON true
WHERE v.tenant_id = $1 AND p.reference LIKE 'SEED-%' AND abs(hashtext(v.id::text)) % 100 < 5
  AND NOT EXISTS (SELECT 1 FROM account_product_tax pt WHERE pt.product_id = p.id AND pt.tax_id = t.id AND pt.deleted_at IS NULL)
  AND $2::int IS NOT NULL`},

	{"", `
CREATE TEMP TABLE seed_variants ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY p.reference) AS idx, v.id, p.id AS product_id, v.name, ''::text AS unit,
  COALESCE(v.unit_price, p.unit_price) AS price
FROM product_variant v JOIN product p ON p.id = v.product_id
WHERE v.tenant_id = $1 AND p.reference LIKE 'SEED-%' AND $2::int IS NOT NULL`},
}, append(analyze("seed_variants", "product", "product_variant"), step{sql: "CREATE UNIQUE INDEX ON seed_variants (id)"}), []step{

	{"contact", `
INSERT INTO contact (tenant_id, name, email, company, status, kind, created_at)
SELECT $1, f.first || ' ' || l.last,
  lower(f.first || '.' || l.last || '.' || i) || '@' || lower(replace(c.company, ' ', '')) || '.seed.example',
  c.company,
  (ARRAY['lead','prospect','customer','customer','churned'])[1 + i % 5],
  'contact',
  now() - random() * interval '1095 days'
FROM generate_series(1, $2) AS i
CROSS JOIN LATERAL (SELECT (ARRAY['Ava','Liam','Maya','Noah','Elena','Lucas','Sofia','Mateo','Nina','Kenji','Zoe','Omar','Ines','Theo','Amara','Felix'])[1 + i % 16] AS first) f
CROSS JOIN LATERAL (SELECT (ARRAY['Bennett','Nguyen','Kowalski','Okafor','Rossi','Dubois','Larsen','Haddad','Petrova','Silva','Andersen','Moreau','Kimura','Novak','Adeyemi','Costa'])[1 + (i / 16) % 16] AS last) l
CROSS JOIN LATERAL (SELECT (ARRAY['Northwind Logistics','Bluepeak Robotics','Cedarline Foods','Vantage Analytics','Solara Energy','Ironhall Manufacturing','Driftwood Studio','Meridian Health','Quillfeather Media','Basalt Construction','Fernbridge Capital','Amberwood Retail'])[1 + (i / 7) % 12] AS company) c`},

	{"", `
CREATE TEMP TABLE seed_contacts ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY created_at, id) AS idx, id, name, email, company
FROM contact WHERE tenant_id = $1 AND email LIKE '%.seed.example' AND $2::int IS NOT NULL`},
}, analyze("seed_contacts", "contact"), []step{

	{"crm", `
INSERT INTO crm (tenant_id, name, company, status, contact_id, phone, notes, satisfaction, deals, score, created_at)
SELECT $1, c.name, c.company, s.status, c.id,
  '+1 555 ' || lpad((c.idx % 10000)::text, 4, '0'),
  (ARRAY['Introduced via the autumn trade show.','Wants a pilot before committing to the full package.','Existing customer looking to expand seats.','Referred by an existing account.','Following up after a stalled quarter.','Comparing us against two other vendors.'])[1 + c.idx % 6],
  round((1 + random() * 4)::numeric, 1),
  (random() * 20)::bigint,
  CASE s.status WHEN 'incoming' THEN 1 WHEN 'running' THEN 2 WHEN 'won' THEN 3 ELSE 0 END,
  now() - random() * interval '730 days'
FROM seed_contacts c
CROSS JOIN LATERAL (SELECT (ARRAY['incoming','running','running','won','lost','closed'])[1 + c.idx % 6] AS status) s
WHERE $2::int IS NOT NULL`},

	{"tag", `
INSERT INTO tag (tenant_id, name)
SELECT $1, v.name FROM (VALUES ('VIP'), ('Newsletter'), ('Hot lead'), ('Enterprise'), ('Churn risk'), ('Partner')) AS v(name)
WHERE $2::int IS NOT NULL`},

	{"crm_tag", `
INSERT INTO crm_tag (tenant_id, crm_id, tag_id)
SELECT $1, r.id, t.id
FROM (SELECT id, row_number() OVER (ORDER BY id) AS idx FROM crm WHERE tenant_id = $1 AND ` + seededCRM + `) r
JOIN (SELECT id, row_number() OVER (ORDER BY created_at DESC, id) - 1 AS idx FROM tag WHERE tenant_id = $1 ORDER BY created_at DESC, id LIMIT 6) t
  ON t.idx = r.idx % 6
WHERE $2::int IS NOT NULL`},

	{"quote", `
INSERT INTO quote (tenant_id, number, issue_date, due_date, subject, customer_id, customer_name, customer_email,
  customer_address_city, customer_address_country, status,
  issuer_name, issuer_address_number, issuer_address_street, issuer_address_zip_code, issuer_address_city, issuer_address_country, issuer_phone, issuer_email,
  payment_method, payment_terms, created_at)
SELECT $1, 'SQ-' || lpad(i::text, 6, '0'), d.issued, d.issued + interval '30 days',
  (ARRAY['Annual maintenance','Equipment renewal','Consulting engagement','Pilot project','Support extension','Training programme'])[1 + i % 6],
  c.id, c.name, c.email,
  (ARRAY['Paris','London','New York','Berlin','Madrid','Montreal'])[1 + i % 6], (ARRAY['France','United Kingdom','United States','Germany','Spain','Canada'])[1 + i % 6],
  (ARRAY['draft','sent','sent','accepted','accepted','declined','expired'])[1 + i % 7],
  co.name, co.address_number, co.address_street, co.address_zip_code, co.address_city, co.address_country, co.phone, co.email,
  (ARRAY['Bank transfer','Credit card','Check'])[1 + i % 3], (ARRAY['Net 30','Net 15','Due on receipt'])[1 + i % 3],
  d.issued
FROM generate_series(1, $2) AS i
CROSS JOIN LATERAL (SELECT date_trunc('day', now()) - ((i::bigint * 2654435761) % 730) * interval '1 day' AS issued) d
JOIN seed_contacts c ON c.idx = 1 + (i::bigint * 7919) % $2
JOIN seed_companies co ON co.idx = 1 + i % (SELECT count(*) FROM seed_companies)`},

	{"", `
CREATE TEMP TABLE seed_quotes ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY number) AS idx, id, number, status FROM quote WHERE tenant_id = $1 AND number LIKE 'SQ-%' AND $2::int IS NOT NULL`},
}, analyze("seed_quotes", "quote"), []step{

	{"quote_line", `
INSERT INTO quote_line (tenant_id, quote_id, variant_id, variant_name, quantity, unit, unit_price, subtotal, total)
SELECT $1, q.id, v.id, v.name, l.qty, v.unit, v.price, round((l.qty * v.price)::numeric, 2), round((l.qty * v.price)::numeric, 2)
FROM seed_quotes q CROSS JOIN generate_series(1, 2) AS k
JOIN seed_variants v ON v.idx = 1 + (q.idx * 31 + k * 7919) % $2
CROSS JOIN LATERAL (SELECT 1 + (q.idx * 5 + k * 3) % 10 AS qty) l`},
}, analyze2("quote_line"), []step{
	// A line's taxes are its variant's: the product's plus the variant's own.
	{"quote_line_tax", `
INSERT INTO quote_line_tax (tenant_id, quote_line_id, sale_tax_id)
SELECT $1, l.id, x.sale_tax_id
FROM quote_line l JOIN seed_quotes sq ON sq.id = l.quote_id JOIN seed_variants v ON v.id = l.variant_id
JOIN LATERAL (SELECT tax_id AS sale_tax_id FROM account_product_tax WHERE product_id = v.product_id AND deleted_at IS NULL
              UNION SELECT sale_tax_id FROM variant_tax WHERE variant_id = v.id AND deleted_at IS NULL) x ON true
WHERE $2::int IS NOT NULL`},
	{"", `
UPDATE quote_line l SET total = round((l.subtotal * (1 + x.rate) + x.fixed)::numeric, 2)
FROM (SELECT qlt.quote_line_id,
             sum(CASE WHEN t.kind = 'fixed' THEN 0 ELSE t.rate END) AS rate,
             sum(CASE WHEN t.kind = 'fixed' THEN t.amount ELSE 0 END) AS fixed
      FROM quote_line_tax qlt JOIN account_tax t ON t.id = qlt.sale_tax_id
      WHERE qlt.tenant_id = $1 GROUP BY qlt.quote_line_id) x
WHERE l.id = x.quote_line_id AND $2::int IS NOT NULL`},
	{"", `
UPDATE quote q SET subtotal = s.sub, tax_amount = round((s.tot - s.sub)::numeric, 2), total = s.tot
FROM (SELECT l.quote_id, sum(l.subtotal) AS sub, sum(l.total) AS tot
      FROM quote_line l JOIN seed_quotes sq ON sq.id = l.quote_id GROUP BY l.quote_id) s
WHERE q.id = s.quote_id AND q.tenant_id = $1 AND $2::int IS NOT NULL`},

	// Seeded moves are posted directly (numbered INV-… from their own
	// sequence, not the account_sequence one posting uses), so the volume
	// reads as settled history: recent ones are sent, older ones paid,
	// overdue or cancelled in the old status vocabulary, mapped here to
	// is_sent / payment_state.
	{"account_move", `
INSERT INTO account_move (tenant_id, move_type, company_id, number, state, is_sent, payment_state,
  partner_id, partner_name, partner_email, partner_address_city, partner_address_country,
  issue_date, due_date, subject, reference, origin_table, origin_id, origin_ref,
  amount_untaxed, amount_tax, amount_total, amount_paid, amount_residual,
  issuer_name, issuer_address_number, issuer_address_street, issuer_address_zip_code, issuer_address_city, issuer_address_country, issuer_phone, issuer_email,
  payment_method, payment_terms, created_at)
SELECT $1, 'out_invoice', co.id, 'INV-' || lpad(i::text, 6, '0'), 'posted',
  CASE WHEN d.issued > now() - interval '30 days' THEN i % 2 = 1 ELSE i % 6 < 4 END,
  CASE WHEN d.issued > now() - interval '30 days' THEN 'not_paid'
       WHEN i % 6 < 3 THEN 'paid' ELSE 'not_paid' END,
  c.id, c.name, c.email,
  (ARRAY['Paris','London','New York','Berlin','Madrid','Montreal'])[1 + i % 6], (ARRAY['France','United Kingdom','United States','Germany','Spain','Canada'])[1 + i % 6],
  d.issued, d.issued + interval '30 days',
  (ARRAY['Annual maintenance','Equipment renewal','Consulting engagement','Pilot project','Support extension','Training programme'])[1 + i % 6],
  'PO-' || (200000 + i),
  CASE WHEN q.status = 'accepted' THEN 'quote' ELSE '' END,
  CASE WHEN q.status = 'accepted' THEN q.id END,
  CASE WHEN q.status = 'accepted' THEN q.number ELSE '' END,
  0, 0, 0, 0, 0,
  co.name, co.address_number, co.address_street, co.address_zip_code, co.address_city, co.address_country, co.phone, co.email,
  (ARRAY['Bank transfer','Credit card','Check'])[1 + i % 3], (ARRAY['Net 30','Net 15','Due on receipt'])[1 + i % 3],
  d.issued
FROM generate_series(1, $2) AS i
CROSS JOIN LATERAL (SELECT date_trunc('day', now()) - ((i::bigint * 40503) % 730) * interval '1 day' AS issued) d
JOIN seed_contacts c ON c.idx = 1 + (i::bigint * 104729) % $2
JOIN seed_companies co ON co.idx = 1 + i % (SELECT count(*) FROM seed_companies)
LEFT JOIN seed_quotes q ON q.idx = i`},

	{"", `
CREATE TEMP TABLE seed_moves ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY number) AS idx, id FROM account_move WHERE tenant_id = $1 AND number LIKE 'INV-%' AND $2::int IS NOT NULL`},
}, analyze("seed_moves", "account_move"), []step{

	{"account_move_line", `
INSERT INTO account_move_line (tenant_id, move_id, variant_id, name, quantity, unit, unit_price, subtotal, total)
SELECT $1, inv.id, v.id, v.name, l.qty, v.unit, v.price,
  round((l.qty * v.price)::numeric, 2), round((l.qty * v.price)::numeric, 2)
FROM seed_moves inv CROSS JOIN generate_series(1, 2) AS k
JOIN seed_variants v ON v.idx = 1 + (inv.idx * 17 + k * 104729) % $2
CROSS JOIN LATERAL (SELECT 1 + (inv.idx * 7 + k * 3) % 10 AS qty) l`},

	// A line's taxes are its variant's (product's + variant's own); a quarter
	// of the lines also carry the 1% local levy, ~15% the fixed
	// eco-participation — tags on top, all at rank 0, so they sum like
	// accounting.ComputeLineTotal. The pick hashes
	// the line id rather than calling random(): the planner pushes a
	// volatile random() filter down into the 6-row account_tax scan, drawing
	// once per TAX instead of once per line (all lines or none).
	{"account_move_line_tax", `
INSERT INTO account_move_line_tax (tenant_id, move_line_id, tax_id)
SELECT $1, l.id, x.tax_id
FROM account_move_line l JOIN seed_moves si ON si.id = l.move_id JOIN seed_variants v ON v.id = l.variant_id
JOIN LATERAL (SELECT tax_id FROM account_product_tax WHERE product_id = v.product_id AND deleted_at IS NULL
              UNION SELECT sale_tax_id AS tax_id FROM variant_tax WHERE variant_id = v.id AND deleted_at IS NULL) x ON true
WHERE $2::int IS NOT NULL`},
	{"account_move_line_tax", `
INSERT INTO account_move_line_tax (tenant_id, move_line_id, tax_id)
SELECT $1, l.id, t.id
FROM account_move_line l JOIN seed_moves si ON si.id = l.move_id
JOIN LATERAL (SELECT id, name FROM account_tax WHERE tenant_id = $1 AND name IN ('Local levy 1%', 'Eco-participation') ORDER BY created_at DESC) t ON true
WHERE ((t.name = 'Local levy 1%' AND abs(hashtext(l.id::text)) % 100 < 25)
    OR (t.name = 'Eco-participation' AND abs(hashtext(l.id::text || 'eco')) % 100 < 15))
  AND $2::int IS NOT NULL`},
}, analyze2("account_move_line", "account_move_line_tax"), []step{
	{"", `
UPDATE account_move_line l SET total = round((l.subtotal * (1 + x.rate) + x.fixed)::numeric, 2)
FROM (SELECT ml.move_line_id,
             sum(CASE WHEN t.kind = 'fixed' THEN 0 ELSE t.rate END) AS rate,
             sum(CASE WHEN t.kind = 'fixed' THEN t.amount ELSE 0 END) AS fixed
      FROM account_move_line_tax ml JOIN account_tax t ON t.id = ml.tax_id
      WHERE ml.tenant_id = $1 GROUP BY ml.move_line_id) x
WHERE l.id = x.move_line_id AND $2::int IS NOT NULL`},

	{"", `
UPDATE account_move m SET amount_untaxed = s.sub, amount_tax = round((s.tot - s.sub)::numeric, 2), amount_total = s.tot,
  amount_paid = CASE WHEN m.payment_state = 'paid' THEN s.tot ELSE 0 END,
  amount_residual = CASE WHEN m.payment_state = 'paid' THEN 0 ELSE s.tot END
FROM (SELECT l.move_id, sum(l.subtotal) AS sub, sum(l.total) AS tot
      FROM account_move_line l JOIN seed_moves si ON si.id = l.move_id GROUP BY l.move_id) s
WHERE m.id = s.move_id AND m.tenant_id = $1 AND $2::int IS NOT NULL`},

	// Bills: the vendor twin of the invoices above — n posted in_invoice
	// moves (BILL-), 2 lines each taxed from the product's vendor taxes.
	// Older ones are paid or half-paid; recent ones are not paid.
	{"account_move", `
INSERT INTO account_move (tenant_id, move_type, company_id, number, state, is_sent, payment_state,
  partner_id, partner_name, partner_email, partner_address_city, partner_address_country,
  issue_date, due_date, subject, reference, origin_table, origin_id, origin_ref,
  amount_untaxed, amount_tax, amount_total, amount_paid, amount_residual,
  issuer_name, issuer_address_number, issuer_address_street, issuer_address_zip_code, issuer_address_city, issuer_address_country, issuer_phone, issuer_email,
  payment_method, payment_terms, created_at)
SELECT $1, 'in_invoice', co.id, 'BILL-' || lpad(i::text, 6, '0'), 'posted',
  CASE WHEN d.issued > now() - interval '30 days' THEN i % 2 = 1 ELSE i % 6 < 4 END,
  CASE WHEN d.issued > now() - interval '30 days' THEN 'not_paid'
       WHEN i % 6 < 2 THEN 'paid' WHEN i % 6 = 2 THEN 'partial' ELSE 'not_paid' END,
  c.id, c.name, c.email,
  (ARRAY['Paris','London','New York','Berlin','Madrid','Montreal'])[1 + i % 6], (ARRAY['France','United Kingdom','United States','Germany','Spain','Canada'])[1 + i % 6],
  d.issued, d.issued + interval '30 days',
  (ARRAY['Supplier delivery','Raw materials restock','Cloud hosting','Freight','Maintenance contract','Office supplies'])[1 + i % 6],
  'SUP-' || (300000 + i),
  '', NULL, '',
  0, 0, 0, 0, 0,
  co.name, co.address_number, co.address_street, co.address_zip_code, co.address_city, co.address_country, co.phone, co.email,
  (ARRAY['Bank transfer','Credit card','Check'])[1 + i % 3], (ARRAY['Net 30','Net 15','Due on receipt'])[1 + i % 3],
  d.issued
FROM generate_series(1, $2) AS i
CROSS JOIN LATERAL (SELECT date_trunc('day', now()) - ((i::bigint * 40503) % 730) * interval '1 day' AS issued) d
JOIN seed_contacts c ON c.idx = 1 + (i::bigint * 104729) % $2
JOIN seed_companies co ON co.idx = 1 + i % (SELECT count(*) FROM seed_companies)`},

	{"", `
CREATE TEMP TABLE seed_bills ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY number) AS idx, id FROM account_move WHERE tenant_id = $1 AND number LIKE 'BILL-%' AND $2::int IS NOT NULL`},
	{"", `CREATE UNIQUE INDEX ON seed_bills (idx)`},
	{"", `ANALYZE seed_bills`},
	{"", `ANALYZE account_move`},

	{"account_move_line", `
INSERT INTO account_move_line (tenant_id, move_id, variant_id, name, quantity, unit, unit_price, subtotal, total)
SELECT $1, inv.id, v.id, v.name, l.qty, v.unit, v.price,
  round((l.qty * v.price)::numeric, 2), round((l.qty * v.price)::numeric, 2)
FROM seed_bills inv CROSS JOIN generate_series(1, 2) AS k
JOIN seed_variants v ON v.idx = 1 + (inv.idx * 23 + k * 7919) % $2
CROSS JOIN LATERAL (SELECT 1 + (inv.idx * 11 + k * 5) % 10 AS qty) l`},

	{"account_move_line_tax", `
INSERT INTO account_move_line_tax (tenant_id, move_line_id, tax_id)
SELECT $1, l.id, x.tax_id
FROM account_move_line l JOIN seed_bills si ON si.id = l.move_id JOIN seed_variants v ON v.id = l.variant_id
JOIN LATERAL (SELECT tax_id FROM account_product_supplier_tax WHERE product_id = v.product_id AND deleted_at IS NULL) x ON true
WHERE $2::int IS NOT NULL`},

	{"", `
UPDATE account_move_line l SET total = round((l.subtotal * (1 + x.rate) + x.fixed)::numeric, 2)
FROM (SELECT ml.move_line_id,
             sum(CASE WHEN t.kind = 'fixed' THEN 0 ELSE t.rate END) AS rate,
             sum(CASE WHEN t.kind = 'fixed' THEN t.amount ELSE 0 END) AS fixed
      FROM account_move_line_tax ml JOIN account_tax t ON t.id = ml.tax_id
      WHERE ml.tenant_id = $1 GROUP BY ml.move_line_id) x
WHERE l.id = x.move_line_id AND l.move_id IN (SELECT id FROM seed_bills) AND $2::int IS NOT NULL`},

	{"", `
UPDATE account_move m SET amount_untaxed = s.sub, amount_tax = round((s.tot - s.sub)::numeric, 2), amount_total = s.tot,
  amount_paid = CASE WHEN m.payment_state = 'paid' THEN s.tot
                     WHEN m.payment_state = 'partial' THEN round((s.tot * 0.5)::numeric, 2) ELSE 0 END,
  amount_residual = s.tot - CASE WHEN m.payment_state = 'paid' THEN s.tot
                     WHEN m.payment_state = 'partial' THEN round((s.tot * 0.5)::numeric, 2) ELSE 0 END
FROM (SELECT l.move_id, sum(l.subtotal) AS sub, sum(l.total) AS tot
      FROM account_move_line l JOIN seed_bills si ON si.id = l.move_id GROUP BY l.move_id) s
WHERE m.id = s.move_id AND m.tenant_id = $1 AND $2::int IS NOT NULL`},

	// One payment per move that has been paid, in full or half — the
	// amount_paid the totals above recorded, dated a week after issue.
	{"account_payment", `
INSERT INTO account_payment (tenant_id, move_id, company_id, date, amount, method, reference)
SELECT $1, m.id, m.company_id, m.issue_date + interval '7 days', m.amount_paid,
  (ARRAY['transfer','card','cheque'])[1 + abs(hashtext(m.id::text)) % 3],
  'PAY-' || lpad((row_number() OVER (ORDER BY m.number))::text, 6, '0')
FROM account_move m
WHERE m.tenant_id = $1 AND m.amount_paid > 0 AND (m.number LIKE 'INV-%' OR m.number LIKE 'BILL-%') AND m.deleted_at IS NULL
  AND $2::int IS NOT NULL`},

	{"property_management", `
INSERT INTO property_management (tenant_id, name, address_number, address_street, address_zip_code, address_city, address_country, floor_area, loan_amount, rent_price, created_at)
SELECT $1, 'Seed property ' || lpad(i::text, 4, '0'), 1 + i % 200,
  (ARRAY['Maple Street','Harbor Row','Rue Victor Hugo','Kings Road','Elm Avenue','Canal Street'])[1 + i % 6], lpad((10000 + i)::text, 5, '0'),
  (ARRAY['Paris','London','Lyon','Manchester','Bordeaux','Leeds'])[1 + i % 6], (ARRAY['France','United Kingdom'])[1 + i % 2],
  round((20 + random() * 180)::numeric, 1), round((50000 + random() * 450000)::numeric, 0), round((400 + random() * 2600)::numeric, 0),
  now() - interval '9 years'
FROM generate_series(1, greatest($2 / 100, 1)) AS i`},
}, analyze2("property_management"), []step{
	// Rent receipts: exactly n, spread over the properties round-robin and
	// walking back one month per round (100 months for the full volume). A
	// quarter of the properties are commercial leases with 20% VAT; rent
	// drifts ±5% month to month.
	{"property_management_rent_receipt", `
INSERT INTO property_management_rent_receipt (tenant_id, property_management_id, period, generated_at, property_name, property_address,
  floor_area, uom, tenant_names, rent_price, subtotal, tax_amount, total, created_at)
SELECT $1, p.id, to_char(m.month, 'YYYY-MM'), m.month + interval '2 days', p.name,
  p.address_number || ' ' || p.address_street || ', ' || p.address_zip_code || ' ' || p.address_city,
  p.floor_area, 'm²', c.name, r.rent, r.rent, round((r.rent * p.rate)::numeric, 2), round((r.rent * (1 + p.rate))::numeric, 2),
  m.month + interval '2 days'
FROM generate_series(0, $2 - 1) AS i
CROSS JOIN LATERAL (SELECT count(*) AS n FROM property_management WHERE tenant_id = $1 AND name LIKE 'Seed property %') pc
JOIN (SELECT id, name, address_number, address_street, address_zip_code, address_city, floor_area, rent_price,
             row_number() OVER (ORDER BY name) - 1 AS idx, CASE WHEN row_number() OVER (ORDER BY name) % 4 = 0 THEN 0.2 ELSE 0 END AS rate
      FROM property_management WHERE tenant_id = $1 AND name LIKE 'Seed property %') p ON p.idx = i % pc.n
CROSS JOIN LATERAL (SELECT date_trunc('month', now()) - (i / pc.n) * interval '1 month' AS month) m
CROSS JOIN LATERAL (SELECT round((p.rent_price * (0.95 + (((i / pc.n) * 7919 + p.idx * 104729) % 1000) / 10000.0))::numeric, 2)::float8 AS rent) r
JOIN seed_contacts c ON c.idx = 1 + (p.idx * 97 + i / pc.n) % $2`},

	{"property_management_rent_receipt_line", `
INSERT INTO property_management_rent_receipt_line (tenant_id, rent_receipt_id, name, unit_price, tax_rate, tax_label, subtotal, total)
SELECT $1, r.id, 'Rent ' || r.period, r.subtotal, CASE WHEN r.tax_amount > 0 THEN 0.2 ELSE 0 END,
  CASE WHEN r.tax_amount > 0 THEN 'VAT 20%' ELSE '' END, r.subtotal, r.total
FROM property_management_rent_receipt r
WHERE r.tenant_id = $1 AND r.property_name LIKE 'Seed property %' AND $2::int IS NOT NULL`},
}, eventSteps)
