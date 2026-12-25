# Accounting (invoicing) — design

Project A of two. Project B, the purchase app, builds on it
([2026-12-23-purchase-design.md](2026-12-23-purchase-design.md)).

## Why

EERP's only invoice is sale's customer invoice (`invoice`, `sale_line`, `sale_tax`…). A purchase
app needs vendor bills that are matched against ordered and received quantities, paid partially,
and credited. Instead of a second invoice model next to sale's, one `accounting` module owns
every invoice-like document: customer invoices, customer credit notes, vendor bills and vendor
credit notes, plus their payments and taxes. Sale, event and purchase create documents through it.

## Goals / non-goals / anti-goals

- Goals: one move model with a direction; draft → posted → cancelled; numbering at post; partial
  payments with a payment state; credit notes reversing a posted document; customer and vendor
  taxes per product; every existing invoice, line, tax, recipient, picture, chatter message,
  saved filter, view setting and role right carried over with **its id unchanged**.
- Non-goals: chart of accounts, journals, journal entries, bank reconciliation, FEC export,
  foreign currency, payment terms with installments, reset of a posted document to draft.
- Anti-goals: an issued (archived) invoice PDF becoming unreachable; an instance that cannot start
  after pulling this code; a role losing a right it had on invoices; two numbering sequences
  colliding on one number.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| A | Accounting registers the existing `invoice`/`sale_line`/`sale_tax` tables in place | No data move, but the old sale names stay forever |
| **B (picked)** | New `account_*` tables, data copied with ids preserved, anchors re-keyed | Clean names; one large, tested data migration |
| C | Separate `vendor_bill` table beside sale's invoice | Two invoice models — contradicts the goal |

The user picked **B** knowing its cost: `report_archive` rows are immutable (French legal duty),
so archive reads alias the old table name instead of rewriting it.

## Module

`core/modules/accounting`: `type: go`, `app_mode: true`, `depends: [company, contact, warehouse]`,
menu icon `scale-balanced`. `sale` and `propertymanagement` gain `accounting` in `depends`;
`event` depends on it through `sale`.

## Data model (generic CRUD unless stated)

- `account_move`: `move_type` (`out_invoice` | `out_refund` | `in_invoice` | `in_refund`, required,
  immutable after create), `company_id` (server-owned: the caller's active company, immutable),
  `number` (empty while draft, set at post, immutable), `state` (`draft` | `posted` | `cancelled`,
  read-only, changed only by actions), `is_sent` (read-only), `payment_state` (`not_paid` |
  `partial` | `paid`, read-only), `partner_id` (contact), snapshots `partner_name`,
  `partner_email`, `partner_address_*` (7 columns), `issue_date`, `due_date`, `delivery_date`,
  `pricing_date`, `subject`, `reference` (customer reference), `vendor_reference` (the vendor's own
  bill number), `origin_table` / `origin_id` / `origin_ref` (the document it came from: `quote`,
  `purchase_order`, `event_booking`), `reversed_move_id` (credit note → the document it reverses),
  `amount_untaxed`, `amount_tax`, `amount_total`, `amount_paid`, `amount_residual` (all read-only),
  `payment_method`, `payment_terms`, `legal_notice`, `logo`, the optional `issuer_*` overrides.
- `account_move_line`: `move_id`, `variant_id`, `name` (snapshot of the variant name), `quantity`,
  `uom_id`, `unit`, `unit_price`, `tax_rate` (legacy, kept for copied rows), `subtotal`, `total`,
  `price_list_id`, `price_locked` (last four read-only).
- `account_move_line_tax`: `move_line_id`, `tax_id` (hand-mounted POST/DELETE, recompute).
- `account_move_recipient`: `move_id`, `contact_id` (unique live pair).
- `account_tax`: `name`, `kind` (`percentage` | `fixed`), `rate`, `amount`, `type_tax_use`
  (`sale` | `purchase`, default `sale`).
- `account_product_tax` (customer taxes) and `account_product_supplier_tax` (vendor taxes):
  `product_id`, `tax_id`, unique live pair each. Two tables, so each is a plain tags field.
- `account_payment`: `move_id`, `company_id` (from the move), `date`, `amount` (> 0), `method`
  (`cash` | `card` | `transfer` | `cheque` | `online`), `reference`, `provider` (nullable, e.g.
  `payment_stripe`). PUT answers 405; DELETE soft-deletes and recomputes the move.
- `account_sequence` (excluded, hand-written): `(tenant_id, company_id, kind, year, last)`;
  kinds and prefixes `out_invoice` INV, `out_refund` RINV, `in_invoice` BILL, `in_refund` RBILL
  (`INV-2026-0001`). Other modules may use their own kind through `accounting.NextNumber`.

## Behavior

- **Lines**: today's sale line rules move unchanged (variant snapshot, unit resolution, price
  lists, product taxes linked on create, tax-included mode, totals recomputed on every line or
  tax write). The taxes a line inherits are the product's customer taxes on `out_*` moves and its
  vendor taxes on `in_*` moves. Lines of a non-draft move are read-only (409 `NOT_DRAFT`).
- **Post** `POST /api/v1/account_move/:id/post`: draft with ≥ 1 line → posted, number taken from
  the company's yearly sequence for its `move_type`, `issue_date` defaults to today, out-moves
  re-priced first (today's confirm rule). Else 409 `NOT_DRAFT` / 422 `NO_LINES`.
- **Cancel** `POST …/:id/cancel`: draft → cancelled; posted → cancelled only while no live
  payment (409 `HAS_PAYMENTS`). Cancelled is final (no reset).
- **Delete**: only a draft (409 `NOT_DRAFT`). Drafts have no number, so deleting one leaves no gap.
- **Send** `POST …/:id/send`: posted out-moves only, as today's invoice Send (PDF + one mail per
  recipient, templates `accounting.invoice_sent` / `accounting.credit_note_sent`), sets `is_sent`.
- **Reprice** `POST …/:id/reprice`: draft out-moves, as today.
- **Credit note** `POST …/:id/reverse`: posted `out_invoice`/`in_invoice` → a new draft
  `out_refund`/`in_refund` with the same partner, lines (price locked) and taxes,
  `reversed_move_id` set; answers 201 with the new move.
- **Payments** `POST /api/v1/account_payment`: the move must be posted (409 `NOT_POSTED`),
  `0 < amount <= amount_residual` (422 `OVERPAYMENT`); then `amount_paid`, `amount_residual` and
  `payment_state` are recomputed in the same transaction. A payment on a credit note records the
  refund. The Stripe webhook (event bookings) records an `online` payment instead of setting a
  status; staff "Mark paid" on a booking registers a payment of the residual.
- **Overdue** is not stored: a posted, unpaid document past `due_date` (search-bar filter).
- **Hooks for other modules** (exported Go): `CreateMove(ctx, ex, MoveRequest) (uuid.UUID, error)`,
  `Post`, `Cancel`, `RegisterPayment`, `NextNumber`, `ResolveTaxes`, and
  `OnLinesChanged(func(ctx, ex, tenant, moveID) error)`, called in the same transaction after any
  line write, post, cancel or reverse (purchase recomputes billed quantities with it).

## Data migration (approach B)

`accounting.MigrateLegacySale(ctx, db)` runs from accounting's `Migrate()` and from an
eerp-upgrade step. It does nothing unless the table `invoice` exists and `legacy_invoice` does
not; otherwise, in one transaction:

1. Copy rows, ids preserved: `sale_tax` → `account_tax` (`type_tax_use = 'sale'`), `invoice` →
   `account_move` (`move_type = 'out_invoice'`, `customer_*` → `partner_*`, `subtotal` →
   `amount_untaxed`, `tax_amount` → `amount_tax`, `total` → `amount_total`, `quote_id` →
   `origin_table = 'quote'`, `origin_id`, `origin_ref` = the quote number; `company_id` = the
   tenant's default company), `sale_line` → `account_move_line`, `sale_line_tax` →
   `account_move_line_tax`, `invoice_recipient` → `account_move_recipient`, `product_tax` →
   `account_product_tax`, `sale_sequence` rows of kind `invoice` → `account_sequence`
   (kind `out_invoice`).
2. Status mapping: `draft` → draft; `confirmed`, `overdue` → posted; `sent` → posted + `is_sent`;
   `paid` → posted + `is_sent` + one `account_payment` of `amount_total` (method `transfer`, date
   = the row's `updated_at`, reference `migrated`) + `payment_state = 'paid'`; `cancelled` →
   cancelled. `amount_paid` / `amount_residual` computed.
3. Re-key anchors: `table_name` in `picture`, `attachment`, `notebook_page`, `chatter_message`;
   `entity` in `saved_filter`, `graph_field`, `user_view_layout`, `role_view_permission`;
   `app_settings` keys `views.invoice.*`, `views.sale_line.*`, `views.sale_tax.*`; permission
   names `invoice:invoice:*` etc. → `account_move:account_move:*` (and the other renamed tables);
   `mail_template` keys `sale.invoice_sent` → `accounting.invoice_sent`. Mapping:
   `invoice` → `account_move`, `sale_line` → `account_move_line`, `sale_line_tax` →
   `account_move_line_tax`, `invoice_recipient` → `account_move_recipient`, `sale_tax` →
   `account_tax`, `product_tax` → `account_product_tax`.
4. Rename the old tables to `legacy_<name>` (kept one release for safety, dropped by a later step).

`report_archive` is never touched. Report reads map the old names: table `invoice` is read as
`account_move` and report `sale.invoice` as `accounting.invoice` (permission check and chatter
anchor), and `sale.invoice` stays in `reports.PersistedReports` next to `accounting.invoice`.
`event_booking.invoice_id` keeps its name and values (same ids). Propertymanagement's
`sale_tax_id` junction column keeps its name; its tags field now targets `account_tax`.

Upgrade tool: a step `{Release: <next version>, Name: "accounting: move sale invoices",
Run: accounting.MigrateLegacySale}` plus a seed extension (one tax, one paid invoice with a line,
a tax link, a recipient, a picture row and a chatter row) asserted after the upgrade. The
direct-start floor becomes that release by the repository's rule, though `Migrate()` running the
same function means an older instance still starts directly in practice.

## Frontend

A new Accounting app: dashboard, Customers → Invoices / Credit notes, Vendors → Bills / Refunds,
Payments, Configuration → Taxes. The move form is today's invoice form generalized (partner label
"Customer"/"Vendor" by `move_type`, `vendor_reference` on in-moves), header buttons Post, Send,
Register payment (dialog: amount defaulting to the residual, date, method, reference), Add credit
note, Cancel, Update prices; a Payments page. The product form gets Customer taxes and Vendor
taxes. Sale keeps quotes and price lists; its Invoices menu entry opens the Accounting list; quote
Accept creates an `out_invoice`. Report `accounting.invoice` titles itself Invoice / Credit note
/ Bill / Refund by `move_type`.

## Left to the builder

Exact label wording and i18n entries; Graph presets for invoices and bills; whether the old
`/sale/:id` URLs (notification links) redirect to `/accounting/invoices/:id`.
