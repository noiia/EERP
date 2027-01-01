# ADR-056: One accounting module owns every invoice-like document

## Status

Accepted.

## Context

EERP's only invoice was sale's customer invoice (`invoice`, `sale_line`,
`sale_tax`, `invoice_recipient`, `product_tax`). A purchase app needs vendor
bills that are matched against ordered and received quantities, paid
partially, and credited. A second invoice model next to sale's would split
numbering, payments, taxes and reports between two implementations of the
same document.

Existing data also constrains the shape of any move: every invoice, line,
tax, recipient, picture, chatter message, saved filter, view setting and
role right must keep its id, and issued invoice PDFs are kept as issued
under a French legal duty ([ADR-051](ADR-051-issued-report-retention.md)).
An instance that cannot start after pulling the new code, or a role that
loses a right it had on invoices, is not acceptable.

## Decision

One Go module, `core/modules/accounting` (`app_mode: true`, depends on
`company`, `contact`, `warehouse`), owns every invoice-like document as an
`account_move` with a `move_type`:

| `move_type` | Document |
| --- | --- |
| `out_invoice` | Customer invoice |
| `out_refund` | Customer credit note |
| `in_invoice` | Vendor bill |
| `in_refund` | Vendor credit note |

Tables: `account_move`, `account_move_line`, `account_move_line_tax`,
`account_move_recipient`, `account_tax`, `account_product_tax`,
`account_product_supplier_tax`, `account_payment` and the excluded
`account_sequence` numbering counter. Sale keeps quotes and price lists;
its Invoices menu entry opens the Accounting list, and quote Accept
creates an `out_invoice`. Other modules (event bookings, purchase orders)
raise moves through the exported Go API (`CreateMove`, `Post`, `Cancel`,
`RegisterPayment`, `NextNumber`) and react to line writes through
`OnLinesChanged`. See the guide: [Accounting](../accounting.md).

### Approaches

| | Approach | Trade-off |
|---|---|---|
| A | Accounting registers the existing `invoice`/`sale_line`/`sale_tax` tables in place | No data move, but the old sale names stay forever and vendor bills inherit a customer-shaped model |
| **B (picked)** | New `account_*` tables, data copied with ids preserved, anchors re-keyed, old tables renamed `legacy_*` | Clean names and one direction per document; one large, tested data migration |
| C | Separate `vendor_bill` table beside sale's invoice | Two invoice models — contradicts the goal |

### Why B

B is the only approach that gives bills and credit notes first-class
numbering, payment states and tax direction (`type_tax_use`
`sale`/`purchase`, customer taxes on `out_*` moves, vendor taxes on
`in_*` moves) without keeping sale's names. The cost is one migration,
`accounting.MigrateLegacySale`, run from the module's `Migrate()` and as
an `eerp-upgrade` step (release `0.254.0`, `accounting: move sale
invoices`). It copies rows with ids preserved, maps statuses
(`draft` stays draft; `confirmed`/`overdue`/`sent`/`paid` become
`posted`, `sent`/`paid` also `is_sent`, `paid` gaining one synthetic
`account_payment`; `cancelled` stays cancelled), re-keys the anchors
that name tables (`picture`, `attachment`, `notebook_page`,
`chatter_message`, `saved_filter`, `graph_field`, `user_view_layout`,
`role_view_permission`, `app_settings` view keys, permission codes and
`mail_template` keys), then renames the old tables to `legacy_*`. It is
a no-op unless `invoice` exists and `legacy_invoice` does not, so a
second run changes nothing.

### Immutable archive alias

`report_archive` is immutable (a trigger refuses UPDATE/DELETE) and is
never rewritten. Reads therefore alias the old names instead: report
`sale.invoice` resolves to the `account_move` record and the
`accounting.invoice` report, and both names stay in
`reports.PersistedReports` (`core/internal/reports/archive.go`), so PDFs
issued before the move still download from the move's chatter and are
still carried by extracts and backups. The alias is read-only: new
output uses `accounting.invoice`. The same principle keeps
`event_booking.invoice_id` and propertymanagement's `sale_tax_id`
column names and values untouched.

## Consequences

- Drafts carry no number; a number is minted at post from the company's
  yearly sequence for its `move_type` (`INV`/`RINV`/`BILL`/`RBILL`).
  Deleting a draft therefore leaves no gap. Cancelled is final: a posted
  document cannot go back to draft.
- The direct-start floor becomes `0.254.0`: an instance upgrading past
  it must run the migration step (or the module's `Migrate()`, which
  runs the same function, so an older instance still starts directly in
  practice). The `legacy_*` tables are kept one release for safety and
  dropped by a later upgrade step.
- Payments are append-only records (`account_payment`); deleting one
  soft-deletes it and recomputes the move's `amount_paid`,
  `amount_residual` and `payment_state` in the same transaction.
- Overdue is a filter, not a state: a posted, unpaid move past its
  `due_date`.
- Non-goals: chart of accounts, journals, journal entries, bank
  reconciliation, FEC export, foreign currency, instalment payment
  terms, resetting a posted document to draft.

## Pitfalls

- Never read `sale.invoice` as a live report name: it is the archive
  alias only. New code registers and renders `accounting.invoice`.
- `MigrateLegacySale` copies legacy numbers verbatim, including drafts,
  but only new posts take numbers from `account_sequence`; do not
  assume a draft's empty number is a missing value.
- A posted move with a live payment cannot be cancelled (409
  `HAS_PAYMENTS`); remove the payment first if that is intended.
