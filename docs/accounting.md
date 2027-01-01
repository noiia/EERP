# Accounting

## Why

One module owns every invoice-like document: customer invoices and credit
notes, vendor bills and credit notes, their payments and taxes. Sale
keeps quotes and price lists; event bookings and purchase orders raise
moves through accounting. Design decision:
[ADR-056](adr/ADR-056-accounting-moves.md); design spec:
[2026-12-23-accounting-design.md](superpowers/specs/2026-12-23-accounting-design.md).

## Model

```mermaid
erDiagram
    account_move ||--o{ account_move_line : has
    account_move_line ||--o{ account_move_line_tax : taxed by
    account_tax ||--o{ account_move_line_tax : applies to
    account_move ||--o{ account_move_recipient : emailed to
    account_move ||--o{ account_payment : paid by
    account_product_tax }o--|| product : customer taxes
    account_product_supplier_tax }o--|| product : vendor taxes
```

- **Move** (`account_move`): `move_type` (`out_invoice` | `out_refund` |
  `in_invoice` | `in_refund`), `company_id` (server-owned: the caller's
  active company), `number` (empty while draft, set at post),
  `state` (`draft` | `posted` | `cancelled`), `is_sent`, `payment_state`
  (`not_paid` | `partial` | `paid`), partner snapshots (`partner_name`,
  `partner_email`, `partner_address_*`), dates, `origin_table` /
  `origin_id` / `origin_ref` (the document it came from), `reversed_move_id`
  (credit note to the document it reverses), read-only amount rollups
  (`amount_untaxed`, `amount_tax`, `amount_total`, `amount_paid`,
  `amount_residual`), `payment_method`, `payment_terms`, `legal_notice`,
  `logo` and optional `issuer_*` overrides.
- **Line** (`account_move_line`): `variant_id`, name/unit/price snapshots,
  `quantity`, `uom_id`, `tax_rate` (legacy, kept for copied rows; live
  computation goes through `account_move_line_tax` links), read-only
  `subtotal`/`total`, `price_list_id`, `price_locked`. Lines of a
  non-draft move are read-only (409 `NOT_DRAFT`).
- **Tax** (`account_tax`): `kind` `percentage` (0..1 ratio) or `fixed`
  (flat amount), `type_tax_use` `sale` (customer) or `purchase`
  (vendor), `rank` ordering the cascade: each rank applies to the base
  plus the taxes of previous ranks, same rank summed. `account_product_tax`
  links a product to its customer taxes (used on `out_*` moves),
  `account_product_supplier_tax` to its vendor taxes (`in_*` moves).
- **Payment** (`account_payment`): `move_id`, `company_id` (copied from
  the move), `date`, `amount`, `method` (`cash` | `card` | `transfer` |
  `cheque` | `online`), `reference`, optional `provider`. Payments are
  immutable: PUT and restore answer 405; DELETE soft-deletes and
  recomputes the move.
- **Sequence** (`account_sequence`, excluded from the API): one counter
  per (tenant, company, kind, year).

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> posted: POST /api/v1/account_move/:id/post
    draft --> cancelled: POST /api/v1/account_move/:id/cancel
    posted --> cancelled: POST /api/v1/account_move/:id/cancel<br/>(no live payment)
    posted --> posted: POST /api/v1/account_payment<br/>(partial or full)
    state "new draft credit note<br/>(new move)" as newCreditNote
    posted --> newCreditNote: POST /api/v1/account_move/:id/reverse<br/>(creates a new draft;<br/>original stays posted)
    newCreditNote --> posted: POST /api/v1/account_move/:id/post
```

- **Post** (`POST /api/v1/account_move/:id/post`): a draft with at least
  one line becomes `posted`; its number is taken from the company's
  yearly sequence for its `move_type`, `issue_date` defaults to today,
  and out-moves are re-priced first. Refusals: 409 `NOT_DRAFT`, 422
  `NO_LINES`.
- **Cancel** (`POST …/:id/cancel`): a draft, or a posted move with no
  live payment, becomes `cancelled` (409 `HAS_PAYMENTS`). Cancelled is
  final: there is no reset to draft.
- **Delete**: only a draft (409 `NOT_DRAFT`).
- **Send** (`POST …/:id/send`): posted out-moves only. Renders the PDF
  and queues one mail per recipient (the partner plus every
  `account_move_recipient`), then sets `is_sent`. Templates:
  `accounting.invoice_sent` / `accounting.credit_note_sent`.
- **Reprice** (`POST …/:id/reprice`): draft out-moves only, re-prices
  lines from the workspace's price lists.
- **Overdue** is not stored: a posted, unpaid move past `due_date`. It
  is a search-bar filter, not a state.

## Numbering

Numbers are never typed and are minted at post, not at create:

| `move_type` | Prefix | Example |
| --- | --- | --- |
| `out_invoice` | `INV` | `INV-2026-0001` |
| `out_refund` | `RINV` | `RINV-2026-0001` |
| `in_invoice` | `BILL` | `BILL-2026-0001` |
| `in_refund` | `RBILL` | `RBILL-2026-0001` |

One atomic upsert per (tenant, company, kind, year), restarting at 1
each January; concurrent posts never get the same number. Drafts have
no number, so deleting a draft leaves no gap. `accounting.NextNumber`
only accepts the four `move_type` kinds above: any other kind is
rejected with an `unknown sequence` error. A custom kind first needs an
entry in the closed `sequenceKinds` map in
`core/modules/accounting/sequence.go` (in the accounting package),
assigning it a number prefix.

## Payments

`POST /api/v1/account_payment` records a payment against a posted move
(409 `NOT_POSTED`) with `0 < amount <= amount_residual` (422
`OVERPAYMENT`). `amount_paid`, `amount_residual` and `payment_state`
(`not_paid` / `partial` / `paid`) are recomputed in the same
transaction. The Register payment dialog defaults the amount to
`amount_residual` and the date to today. A payment on a credit note
records the refund. Deleting a payment soft-deletes it and recomputes
the move the same way.

## Credit notes

`POST /api/v1/account_move/:id/reverse` turns a posted `out_invoice` or
`in_invoice` into a new draft `out_refund` or `in_refund`: same partner,
lines (price locked) and taxes, `reversed_move_id` set to the original.
It answers 201 with the new move. Post the credit note like any other
move to number it.

## Hooks for other modules

Exported Go functions in `core/modules/accounting` (all run in the
caller's transaction, with the tenant explicit):

```go
// CreateMove inserts a draft move with one line per MoveRequestLine
// through ex and returns the new move's id.
func CreateMove(ctx context.Context, ex orm.Executor, req MoveRequest) (uuid.UUID, error)

// Post posts a draft move, numbering it from its stored company's sequence.
func Post(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error

// Cancel cancels a draft move, or a posted move with no live payment.
func Cancel(ctx context.Context, ex orm.Executor, tenant, id uuid.UUID) error

// RegisterPayment records a payment against a posted move inside tx.
func RegisterPayment(ctx context.Context, tx *orm.Tx, tenant, moveID uuid.UUID, p Payment) (uuid.UUID, error)

// NextNumber takes the next number of kind's sequence for (tenant, company).
// kind must be one of the four registered move_type kinds; see Numbering.
func NextNumber(ctx context.Context, ex orm.Executor, tenant, company uuid.UUID, kind string, at time.Time) (string, error)

// ResolveTaxes resolves tax ids to their AccountTax rows.
func ResolveTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, ids []uuid.UUID) ([]AccountTax, error)

// OnLinesChanged registers fn, called in the same transaction after any
// line write, post, cancel or reverse. Register once at startup (init/boot
// level); there is no unregistration, so calling it per creation would
// accumulate duplicate callbacks.
func OnLinesChanged(fn func(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error)
```

Registration happens once, at startup, separately from any creation
flow (purchase recomputes billed quantities this way):

```go
// init / boot: register the callback exactly once.
accounting.OnLinesChanged(func(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error {
    // Recompute downstream state from the move's current lines.
    return nil
})
```

Example: a booking that creates and posts a move inside a transaction.
The callback registered above fires on its own after the line write and
the post; do not register it here:

```go
moveID, err := accounting.CreateMove(ctx, tx, accounting.MoveRequest{
    MoveType:  "out_invoice",
    CompanyID: companyID,
    PartnerID: &partnerID,
    Lines: []accounting.MoveRequestLine{{
        VariantID: variantID,
        Quantity:  1,
        UnitPrice: &price,
    }},
})
if err != nil {
    return err
}
if err := accounting.Post(ctx, tx, tenant, moveID); err != nil {
    return err
}
```

`MoveRequestLine.UnitPrice`, when set, overrides the variant's base
price; each line snapshots the variant, inherits its product's taxes
for the move's direction, and is recomputed server-side. Price-list
pricing is pluggable: `accounting.RegisterLinePricer` installs a
`LinePricer`, and `app.go` registers sale's implementation.

## Pitfalls

- Drafts have no number. Do not fill `number` by hand or assume an
  empty number is a missing value; it is minted at post.
- Overdue is a filter, not a state. Do not store it or add a state
  value for it.
- Lines of a posted or cancelled move are read-only. To change them,
  reverse the move and post a corrected credit note.
- A posted move with a live payment cannot be cancelled (409
  `HAS_PAYMENTS`); remove the payment first if that is intended.
- `sale.invoice` is only the archive alias for PDFs issued before the
  accounting move. New code uses the `accounting.invoice` report.
