# Purchase — design

Project B of two; it needs the accounting module
([2026-12-23-accounting-design.md](2026-12-23-accounting-design.md)) for vendor bills.

## Why

A business that buys goods has no place in EERP to ask vendors for prices, order from them, follow
what arrived and check their bills against it. Stock receptions exist (`stock_move`), but nothing
creates them from an order, and nothing knows what a vendor charges.

## Goals / non-goals / anti-goals

- Goals: request for quotation (RFQ) → purchase order (PO) → reception → vendor bill, with
  vendor pricelists, approval above an amount, locking, purchase agreements (blanket orders and
  calls for tender with alternative RFQs), reordering rules, receipt reminders and a vendor
  portal; partial receptions with backorders.
- Non-goals: foreign currency, dropshipping, multi-step receptions, landed costs, sale delivery on
  confirm (stock phase 2), purchasing from the point of sale, vendor e-invoicing.
- Anti-goals: stock or cost changed by anything but `warehouse.ValidateMove`; a bill silently
  billing more than was received (per the product's policy) without a visible warning; a vendor
  seeing another vendor's orders.

## Module

`core/modules/purchase`: `type: go`, `app_mode: true`, `depends: [company, contact, warehouse,
accounting]`, menu icon `cart-shopping`. Notify category `purchase` (approvals, reminders).

## Data model (generic CRUD unless stated)

- `purchase_order`: `number` (`PO-2026-0001`, taken at create from `accounting.NextNumber` kind
  `purchase_order`, immutable), `company_id` (server-owned), `partner_id` (vendor contact),
  `partner_name` / `partner_email` snapshots, `partner_reference`, `user_id` (buyer, default
  caller), `state` (`draft` | `sent` | `to_approve` | `purchase` | `done` | `cancelled`,
  read-only), `date_order`, `date_approve` (read-only), `date_planned`, `destination_location_id`
  (a warehouse location of the company), `requisition_id`, `alternative_group_id`, `origin`,
  `notes`, `payment_terms`, `receipt_reminder` (bool), `reminder_days` (int ≥ 0),
  `reminder_sent_at`, `vendor_confirmed_at`, `receipt_status` (`none` | `pending` | `partial` |
  `full`), `invoice_status` (`no` | `to_invoice` | `invoiced`), `amount_untaxed`, `amount_tax`,
  `amount_total` (the last seven read-only except `receipt_reminder`/`reminder_days`).
- `purchase_order_line`: `order_id`, `product_id`, `variant_id`, `name`, `quantity`, `uom_id`,
  `unit`, `unit_price`, `discount` (percent 0–100), `date_planned`, `subtotal`, `total`,
  `qty_received`, `qty_billed`, `qty_to_bill` (last five read-only; `qty_received` writable on
  service lines only).
- `purchase_order_line_tax`: `line_id`, `tax_id` (vendor taxes, hand-mounted, recompute).
- `product_supplierinfo` (vendor pricelist): `partner_id`, `product_id`, `variant_id`,
  `company_id`, `vendor_product_name`, `vendor_product_code`, `min_qty`, `price`, `discount`,
  `delay` (lead days), `date_start`, `date_end`, `sequence`.
- `purchase_requisition` (agreement): `number` (`AGR-2026-0001`), `kind` (`blanket_order` |
  `call_for_tender`), `partner_id`, `company_id`, `user_id`, `date_start`, `date_end`, `state`
  (`draft` | `confirmed` | `done` | `cancelled`), `reference`, `notes`.
- `purchase_requisition_line`: `requisition_id`, `product_id`, `variant_id`, `quantity`,
  `uom_id`, `unit_price`, `qty_ordered` (read-only).
- `purchase_reorder_rule`: `company_id`, `product_id`, `variant_id`, `location_id`, `min_qty`,
  `max_qty`, `multiple_qty`, `partner_id`, `active`, `auto` (bool), `qty_forecast`,
  `qty_to_order`, `last_run_at` (last three read-only).
- Extensions (`orm.ExtendSchema`): `product.purchase_method` (`received` default when NULL |
  `ordered`), `stock_move.backorder_of_id` (warehouse-owned, P2), `stock_move_line.purchase_line_id`,
  `account_move_line.purchase_line_id`, `account_move.purchase_mismatch` (bool, read-only).
- Setting `purchase.settings` (`settings.Def`, `GET|PUT /api/v1/settings/purchase`,
  `settings:purchase:*`): `approval_enabled`, `approval_min_amount`, `lock_confirmed`,
  `default_reminder_days`, `reorder_enabled`.

## Behavior

- **Line pricing**: on line create/update, the unit price comes from the best
  `product_supplierinfo` row of the order's vendor (company match or none, variant row over product
  row, `min_qty <= quantity`, dates covering `date_order`, then lowest `sequence`, then highest
  `min_qty`), else the confirmed blanket order line of the order's `requisition_id`, else the
  product's `unit_price`; `date_planned` = `date_order` + `delay` days. Taxes = the product's
  vendor taxes. Totals roll up to the order like sale's.
- **Workflow** (actions on `/api/v1/purchase_order/:id/…`): `send` (draft/sent: RFQ PDF to the
  vendor, → sent; purchase/done: PO PDF), `confirm` (draft/sent, ≥ 1 line and a vendor: →
  `to_approve` when approval is on, `amount_total >= approval_min_amount` and the caller lacks
  `purchase_order:purchase_order:approve`, notifying approvers; else → `purchase` and receptions
  are created; `lock_confirmed` then → `done`), `approve` (to_approve → purchase, needs the approve
  permission), `lock` (purchase → done), `unlock` (done → purchase), `cancel` (not done, no
  validated reception, no posted bill; cancels planned receptions), `draft` (cancelled → draft).
  Edits: draft/sent free; purchase: lines may be added or increased (the planned reception follows,
  a quantity below `qty_received` is a 422); done/cancelled read-only (409 `LOCKED`).
- **Receptions**: confirm creates one planned `reception` per order (destination = the order's
  location, `origin_table = 'purchase_order'`, `partner_id` = vendor, unit cost = the line's
  discounted tax-excluded unit price), one line per non-service product line linked by
  `purchase_line_id`. `warehouse` exposes `OnMoveValidated(originTable, fn)`; purchase registers it
  to recompute `qty_received` and `receipt_status`. Backorders: validating with a `done_qty` below
  `asked_qty` creates a planned move for the rest (`backorder_of_id`), unless the request says
  `{"backorder": false}`.
- **Bills**: `POST …/create_bill` makes a draft `in_invoice` through `accounting.CreateMove` with
  one line per PO line whose `qty_to_bill > 0` (`qty_to_bill` = ordered or received quantity by
  the product's `purchase_method`, minus `qty_billed`), 422 `NOTHING_TO_BILL` otherwise.
  `POST /api/v1/account_move/:id/add_purchase_order {purchase_order_id}` loads the same lines on a
  draft bill. `qty_billed` = live bill lines minus refund lines of non-cancelled moves, recomputed
  through `accounting.OnLinesChanged`, which also sets `purchase_mismatch` when a bill line exceeds
  what the policy allows.
- **Agreements**: `confirm` / `close` / `cancel`; `create_order` makes a draft RFQ from the lines
  (blanket: the remaining quantity); a confirmed blanket order prices its vendor's lines;
  `qty_ordered` sums confirmed PO lines linked to it. A call for tender creates one RFQ per chosen
  vendor in one `alternative_group_id`; `POST …/alternatives {partner_ids}` adds RFQs to a group,
  `GET …/compare` lists every line of the group with best-price and best-date flags, and `confirm`
  takes `{"cancel_alternatives": true}`.
- **Reordering**: an hourly job (when `reorder_enabled`) and `POST /api/v1/purchase_reorder_rule/:id/run`
  compute `forecast = on hand at the location + planned receptions − planned deliveries + draft/sent
  RFQ quantities`; below `min_qty`, order `max_qty − forecast` rounded up to `multiple_qty`, added
  to the vendor's open draft RFQ for that company and location with `origin = 'Reordering'`, or a new
  one. Vendor = the rule's, else the first supplierinfo row; none → the rule is skipped and noted.
- **Receipt reminders**: a job queues `purchase.receipt_reminder` to the vendor `reminder_days`
  before `date_planned` for confirmed orders not fully received, once (`reminder_sent_at`).
- **Vendor portal** (website token): a visitor whose website contact is the order's vendor, or one
  of the vendor company's contacts, lists and reads its non-draft orders, downloads their PDF and
  confirms the receipt date (`vendor_confirmed_at`, optionally a new `date_planned`, chatter log,
  buyer notified); anything else is a 404.

## Reuse

Sale's document patterns (numbering, line snapshot, totals, Send with PDF and templates),
accounting's taxes, `CreateMove` and hooks, warehouse's moves and `ValidateMove`, contacts,
reports and the report archive, chatter, notify, settings `Def`, jobs, Graph presets.

## Left to the builder

Labels and i18n, Graph presets (spend by vendor, by product, by month), dashboard tiles.
