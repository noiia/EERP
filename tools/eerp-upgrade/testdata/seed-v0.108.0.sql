-- Seed for a v0.108.0 database, one fresh tenant. Bookings keep contact_id NULL,
-- like data written before every booking had a contact.
INSERT INTO contact (id, tenant_id, name, email, company, status, kind) VALUES
 ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000001', 'Acme', 'acme@example.com', '', 'customer', 'company');
INSERT INTO product (id, tenant_id, name, description, reference, unit_price) VALUES
 ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', 'Widget', '', 'PRD-00001', 10);
INSERT INTO product_variant (id, tenant_id, product_id, name, unit_price) VALUES
 ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a1', 'Default', 10);
INSERT INTO quote (id, tenant_id, number, subject, customer_id, customer_name, customer_email) VALUES
 ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-000000000001', 'Q-2026-0001', 'Demo', '00000000-0000-4000-8000-0000000000c1', 'Acme', 'acme@example.com');
INSERT INTO quote_line (id, tenant_id, quote_id, variant_id, variant_name, quantity, unit, tax_rate, unit_price) VALUES
 ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000b1', 'Default', 2, 'u', 0.2, 10);
INSERT INTO event (id, tenant_id, name, kind, timezone, published) VALUES
 ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000001', 'Open day', 'sessions', 'Europe/Paris', true);
INSERT INTO event_session (id, tenant_id, event_id, starts_at, ends_at, capacity, seats_taken) VALUES
 ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000e1', '2026-12-01 10:00+00', '2026-12-01 11:00+00', 10, 3);
INSERT INTO event_booking (id, tenant_id, event_id, session_id, seats, email, name, status, starts_at) VALUES
 ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000e2', 3, 'visitor@example.com', 'Visitor', 'confirmed', '2026-12-01 10:00+00');
INSERT INTO website_page (id, tenant_id, slug, title, published) VALUES
 ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-000000000001', 'about', 'About', true);
-- A paid legacy invoice for the accounting migration proof (Task 4): the
-- migration needs a default company for the tenant, else it refuses to run.
-- sale_tax has no rank column in v0.108.0 (added by the current boot
-- migration with DEFAULT 0), so rank is deliberately omitted here.
INSERT INTO company (id, tenant_id, name, currency, is_default) VALUES
 ('00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000001', 'Acme Co', 'EUR', true);
INSERT INTO sale_tax (id, tenant_id, name, kind, rate, amount) VALUES
 ('00000000-0000-4000-8000-000000000020', '00000000-0000-4000-8000-000000000001', 'VAT 20%', 'percentage', 0.2, 0);
INSERT INTO invoice (id, tenant_id, number, subject, customer_id, customer_name, customer_email, customer_address_complement, customer_address_street, customer_address_zip_code, customer_address_city, customer_address_state, customer_address_country, status, reference, quote_id, subtotal, tax_amount, total, payment_method, payment_terms, legal_notice) VALUES
 ('00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000001', 'INV-2026-0001', 'Demo invoice', '00000000-0000-4000-8000-0000000000c1', 'Acme', 'acme@example.com', '', '', '', '', '', '', 'paid', '', '00000000-0000-4000-8000-0000000000d1', 20, 4, 24, 'transfer', '', '');
-- tax_rate stays 0: the tax is carried by the sale_line_tax link below, and
-- a non-zero tax_rate would make sale.Migrate's legacy-tax conversion add a
-- second link before the accounting migration copies the table.
INSERT INTO sale_line (id, tenant_id, invoice_id, variant_id, variant_name, quantity, unit, tax_rate, unit_price, total, subtotal) VALUES
 ('00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-0000000000b1', 'Default', 2, 'u', 0, 10, 24, 20);
INSERT INTO sale_line_tax (id, tenant_id, sale_line_id, sale_tax_id) VALUES
 ('00000000-0000-4000-8000-000000000032', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000020');
INSERT INTO invoice_recipient (id, tenant_id, invoice_id, contact_id) VALUES
 ('00000000-0000-4000-8000-000000000033', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-0000000000c1');
INSERT INTO picture (id, tenant_id, table_name, record_id, field, object_key, mime, size) VALUES
 ('00000000-0000-4000-8000-000000000040', '00000000-0000-4000-8000-000000000001', 'invoice', '00000000-0000-4000-8000-000000000030', 'logo', 'logos/invoice.jpg', 'image/jpeg', 1234);
INSERT INTO chatter_message (id, tenant_id, table_name, record_id, author_id, author_email, kind, body) VALUES
 ('00000000-0000-4000-8000-000000000041', '00000000-0000-4000-8000-000000000001', 'invoice', '00000000-0000-4000-8000-000000000030', '00000000-0000-4000-8000-000000000050', 'author@example.com', 'message', 'Invoice paid');
