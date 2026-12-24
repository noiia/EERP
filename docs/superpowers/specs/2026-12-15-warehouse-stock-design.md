# Warehouse stock, movements, inter-company flows and POS stock — design

Date: 2026-12-15. Status: draft for approval.

## Intent

The warehouse app only knows a catalog (`product`, `product_variant`, `product_uoms`).
The business needs to know **how much of each product sits where, and what it is worth**,
for **each company** of the workspace, and to trace every change: goods received from
suppliers, delivered to customers, discarded, moved between warehouses and POS markets,
and sold from one company to another. The POS sells from a market's own stock and keeps
working offline; the stock must follow it without breaking the offline-first,
tamper-evident design of [ADR-045](../../adr/ADR-045-point-of-sale.md).

## Goals

- **Product type**: `stocked` (default), `consumable`, `service`.
- **Product availability per company**: every company by default, or only listed ones.
- **Stock locations**: warehouses owned by one company, optionally shared with others;
  one location per POS market.
- **Quantity on hand** per location and product, and its **money value** at a weighted
  average cost **per company**.
- A **stock movement** form: *receive from*, move type, destination, planned date,
  effective date, original document, and delivery details; a notebook page of lines
  (product variant, asked quantity, done quantity, number of packages, unit); a line
  opens its own form.
- Move types: **reception**, **delivery**, **discard**, **restocking**.
- **Sale**: confirming an invoice creates a *planned* delivery from the company's default
  warehouse, validated by a person once shipped.
- **Inter-company**: goods change company only through a real order (A's invoice to B),
  governed by an admin-defined **rule per company pair**.
- **POS**: tickets lower the market's stock; "Prepare offline day" restocks the market
  before a long offline period; closing a session proposes a return of what is left,
  gaps booked as discard. Selling is never blocked by stock (warn and allow); negative
  stock is flagged after sync.
- **Graph**: default Graph view on stock: per location and global.

## Non-goals

- A purchase app (supplier orders, supplier invoices). B's side of an inter-company order
  is its planned reception only.
- Lots / serials, expiry, bins, multi-step routes, reservations of planned stock,
  partial validation with backorders.
- FIFO / standard cost, currency conversion of costs, accounting entries.
- Unit conversion: `product_uoms` has no ratios. Stock is counted in the product's own
  unit; a line in another unit moves its quantity as-is (known limit).

## Anti-goals

- A POS sale must **never** be refused because of stock.
- Nothing may edit or delete a POS chain table (`pos_ticket*`, `pos_event`, …): stock rows
  are created *from* them, never stored on them.
- Stock never changes except through the validate service.
- Goods never silently cross from one company to another: a restocking between
  warehouses of different companies that aren't shared is refused.

## Constraints

- Module dependencies: `sale` and `pos` already depend on `warehouse`; `warehouse` must
  not import either. Sale and POS call an exported warehouse Go service.
- Generic CRUD + descriptors for every ERP screen; dedicated routes only for actions.
- MCP: new CRUD tables are discovered automatically; new dedicated staff routes need
  admission in `mcpbridge.New` and documentation in `docs/mcp.md`.
- New tables/columns only (nullable or defaulted) → expected: no `tools/eerp-upgrade`
  step. Still run `make test-upgrade`. Moving `warehouse.settings` from the tenant slot to
  per-company **is** a data reshape: either keep it tenant-wide (chosen below) or add a step.
- `make test` coverage floors (core 85 %, frontend 80 %).

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Stored `stock_quant` table + per-company average cost, updated by a Go **validate** service in one transaction | All rules (average cost, revaluation, negative flag, discard of gaps, inter-company checks) in one tested Go place; generic list/Graph work on `stock_quant`. Quants and done lines must be read-only on the generic surface so nothing bypasses the service. |
| B | Same table kept by Postgres triggers (project's pattern) | Cannot be bypassed, but average cost, company rules and POS flags become plpgsql: hard to test, poor errors. |
| C | No stored stock; sum of done lines on read | Never drifts, but every list/graph/bootstrap re-sums history; Graph needs a custom endpoint. |

Chosen by the user: **A**.

For the inter-company flow, *paired movements without invoice* was rejected by the user:
companies are distinct entities and need a real order.

## Decided design

### Data model

```mermaid
erDiagram
    company ||--o{ stock_location : owns
    stock_location ||--o{ stock_location_company : "shared with"
    stock_location ||--o{ stock_quant : holds
    stock_move ||--o{ stock_move_line : has
    stock_location ||--o{ stock_move : "from / to"
    company ||--o{ stock_cost : ""
    product ||--o{ product_company : "available in"
    company ||--o{ intercompany_rule : "seller / buyer"
```

**Product (warehouse, extended)**
- `product.type`: `stocked` | `consumable` | `service`; default and backfill `stocked`.
  Only `stocked` keys get quants and costs; `consumable` lines appear on moves but touch
  no quant; `service` lines never appear on a move.
- `product_company` (generic CRUD junction, unique live `(product_id, company_id)`): no
  live row = available in every company; rows = only those companies. Pickers, sale lines
  and the POS bootstrap filter on the **active company** (the market's company for POS).
  Writing a sale line or move line whose product is not available in the document's
  company → 422.

**Locations**
- `stock_location`: `name`, `kind` (`warehouse` | `market`), `company_id` (owner,
  required for warehouses; a market takes its market's company, may be null), `active`.
  A generic create with `kind = market` → 422 (POS creates them).
- `stock_location_company` (junction, unique live): companies the location is shared with.
- **Visible locations of a company** = owned or shared. Every move/quant read through the
  generic surface is restricted to locations visible to the caller's active company
  (an `orm.WithRowScope`).

**Stock**
- `stock_quant`: `location_id`, `product_id`, `variant_id` (nullable), `quantity`
  (`numeric(14,3)`, may be negative), `value` (maintained), `negative` (bool). Unique live
  `(location_id, product_id, variant_id)` hand-written in `Migrate()` (NULL-safe).
  Generic CRUD read-only (writes 405). Row-scoped as above.
- `stock_cost`: `company_id`, `product_id`, `variant_id`, `average_cost`
  (`numeric(14,4)`), unique live. Excluded from writes. A location's stock is valued at
  its **owner company's** cost; a market without company uses the tenant's default
  company.
- **On hand** shown on product/variant forms and lists = the sum of quants over the
  active company's visible warehouses. The stock list filtered on several locations
  shows their sum (generic filter/aggregate).

**Movements**
- `stock_move`:
  - `reference`: a per-company yearly sequence (`MV-2026-00001`), like sale numbering.
  - `move_type`: `reception` | `delivery` | `discard` | `restocking`.
  - `company_id`.
  - `partner_id` (contact): the *receive from* for a reception, the customer for a
    delivery.
  - `source_location_id` and `destination_location_id`, per the table below.
  - `status`: `planned` | `done` | `cancelled`.
  - `planned_date` and `effective_date` (the effective date is set by validate).
  - Origin: `origin_table` + `origin_id` (the emitting record: `invoice`, `pos_session`,
    `stock_move`) + `origin_ref` (free text, e.g. a supplier delivery note).
  - `counterpart_move_id`: the inter-company twin.
  - **Delivery details** (all nullable): delivery address (the 7 `address_*` columns, the
    `address` widget, prefilled from the partner), `carrier`, `tracking_number`,
    `weight` + `weight_uom_id` (a weight-type `product_uoms` row), `shipping_date`,
    `incoterm` (closed selection of the 11 Incoterms 2020), `delivery_note`.

  Location rules (422 on write):

  | type | source | destination |
  |---|---|---|
  | reception | partner (no location) | location |
  | delivery | location | partner / none |
  | discard | location | none (scrap) |
  | restocking | location | another location, **same company or shared with the source's owner** |

- `stock_move_line`: `move_id`, `product_id`, `variant_id`, `asked_qty`, `done_qty`
  (taken from `asked_qty` at validate when empty), `packages` (int), `uom_id` (defaults to
  the product's), `unit_cost` (reception: typed, default the company's current average
  cost; other types: stamped at validate). A one2many on the move form's notebook page;
  clicking a row opens the line form (`/warehouse/move_lines/:id`), with the product and
  its fields. Lines of a `done`/`cancelled` move are read-only (422).

### The validate service (`core/modules/warehouse/stock.go`)

`stock.Validate(ctx, tx, tenant, moveID)` is exported and called by the HTTP action, sale
and POS:

1. Lock the move `FOR UPDATE`; it must be `planned` (409 `NOT_PLANNED`).
2. Upsert, then lock, the affected quants and cost rows, ordered by key (no deadlocks).
3. Reception, per stocked line, in the destination owner's company:
   `cost = (max(onhand,0) × cost + done × unit_cost) / (max(onhand,0) + done)`, where
   on-hand = that company's owned quants of the key. Add the quantity to the destination
   quant.
4. Other types: subtract from the source quant (and add to the destination for a
   restocking) and stamp `unit_cost` with the current cost.
5. **Revalue**: after a cost changes, set `value = quantity × cost` on **every** quant of
   that key owned by that company, so the totals never drift. Recompute `negative`.
6. Set `status = done` and `effective_date = now()`, unless the caller set it.
7. Negative quants are allowed. The answer lists them as warnings, and the form shows them.

Routes (dedicated, permission-derived, MCP-admitted):
- `POST /api/v1/stock_move/:id/validate`
- `POST /api/v1/stock_move/:id/cancel` (planned only)

A generic `PUT` on a done move → 422. `DELETE` only on planned or cancelled moves.

### Settings

`warehouse.settings` stays in the tenant-wide slot (no data reshape). It gains
`default_warehouses: {<company id>: <location id>}`. A company with none → invoice
confirm creates no delivery and posts a chatter note on the invoice.

### Sale

- `invoice.company_id` (new, nullable): set at creation from the creator's active
  company, the one that already picks its number. Old invoices stay null and are treated
  as the default company.
- **Confirm** (`WorkflowHandler.confirm`, invoices, same transaction): create a planned
  `delivery` from the company's default warehouse, partner = the customer, delivery
  address = the customer's, one line per stocked/consumable `sale_line`, origin =
  invoice. No delivery when there is no such line. Idempotent: skipped if a
  **non-cancelled** delivery already exists for the invoice.
- **Cancel**: the invoice PUT override, on a transition to `cancelled`, cancels its
  still-planned delivery. A done delivery stays, with a chatter note on the invoice.
- `sale.CreateInvoice` (event bookings) creates no delivery (services).
- **Price lists per company**: `price_list.company_id` (nullable). Null = every company,
  so existing lists keep applying. `quote.company_id` is added like `invoice.company_id`.
  Pricing (`pricelist.go`'s winner selection, confirm, *Update prices*) only considers the
  lists of the document's company, plus the null ones. A company-specific list and a
  global one compete by the usual priority rules. The price list form gets a *Company*
  field, filtered to the user's companies. Quote acceptance copies the quote's company
  to the invoice.

### Inter-company

- `company.contact_id` (new): the contact standing for a company when another company
  sells to it. It is created on demand (`kind = company`, the company's name and address).
- `intercompany_rule` (generic CRUD, admins): `seller_company_id`, `buyer_company_id`
  (unique live pair, distinct), `pricing` (`cost` | `cost_markup` | `price_list`),
  `markup_percent`, `price_list_id`, `auto_reception` (bool, default true),
  `buyer_warehouse_id` (a warehouse visible to the buyer).
- **Flow**: a user of A creates an invoice whose customer is B's company contact.
  - No rule for (A, B) → confirm is 422 `NO_INTERCOMPANY_RULE`.
  - Line prices come from the rule: cost and markup are based on A's average cost; a
    `price_list` rule uses that list (which must belong to A or to
    every company). They are applied at confirm (like repricing), and
    the lines are locked.
  - Confirm creates A's planned delivery as usual.
  - Validating that delivery creates B's twin `reception` (`counterpart_move_id` both
    ways, origin = A's delivery, same lines and done quantities, `unit_cost` = the
    invoice line's price excl. tax, delivery details copied) into `buyer_warehouse_id`:
    `planned`, or left for a person to create when `auto_reception` is false.
  - B validates the reception on arrival, which sets B's average cost.
  - The reverse direction (B → A) is the same flow with the (B, A) rule.

### POS

- **Market location**: `pos_market.location_id`, created with the market and backfilled
  by `Migrate` for existing markets.
- **Bootstrap** filters products on the market's company. It answers the market
  location's quants (`stock: {<product>[:<variant>]: qty}`), which the till caches.
- **Sync**: once a batch is stored, its ticket lines (stocked only) become a validated
  `delivery` from the market location, one per session and batch, with origin
  `pos_session`. `cancel` tickets add their quantities back. Each ticket is counted
  exactly once: the move line carries `pos_ticket_id`, with a unique index. Quants that
  turn negative → one notification per (location, key) to the `pos` category audience.
- **Short disconnection**: no change. Tickets already queue locally, and the till lowers
  its cached stock locally.
- **Prepare offline day** (till, online only): pick a warehouse visible to the market's
  company and enter quantities per product → `POST /api/v1/pos/markets/:id/restock`
  (`pos:stock:write`). This creates and validates a restocking warehouse → market, and the
  till refreshes its cache.
- **Offline selling**: the till shows each product's remaining cached quantity. At ≤ 0
  it shows a non-blocking warning and sells anyway.
- **Return at close**: after a successful close (online), the till shows the market's
  remaining quantities, prefilled. The cashier enters the counted quantities and a
  destination warehouse → `POST /api/v1/pos/markets/:id/return`, which creates and
  validates:
  - a restocking market → warehouse for the counted quantities;
  - a `discard` for the positive gaps (expected − counted).

  The cashier may skip the return. Restock and return are till routes, not admitted to
  MCP (like `pos/sync`).

### Graph and screens

- `settings.RegisterGraphPreset("stock_quant", …)`, seeded per company where no layout
  exists: *value by location* (bar, grouped by `location_id`), *total stock value*
  (stat, global), *quantity by product* (bar; the search bar narrows it to locations).
- Warehouse menu:
  - Stock: the quants list, Graph view by default.
  - Movements: list, plus a kanban by status, plus the form.
  - Locations.
  - Configuration: inter-company rules, plus the default warehouse in Settings → Apps.
- Move form: *Validate* and *Cancel* header buttons; pages *Lines* and *Delivery details*.
- Product form: `type`, the *Companies* tags field, read-only *On hand* and *Average
  cost* (the active company's).

### Permissions & MCP

Routes derive `stock_move:stock_move:*`, `stock_location:…`, `intercompany_rule:…`.
`validate`/`cancel` are admitted to MCP; the catalog picks the new tables up. Write tests
for tenant and company isolation, including MCP denial.

## Delivery order (phases, one PR each)

1. Product type and company availability; locations; quants and costs; moves, lines and
   the validate service; screens; Graph.
2. Sale: `invoice.company_id` / `quote.company_id`, price lists per company, delivery on
   confirm, cancel hook, default warehouses.
3. Inter-company rules and flow.
4. POS: market locations, sync deductions, restock, offline warning, return at close.

## Left to the builder

- Rendering the origin link on the form (a read-only label linking to
  `origin_table/origin_id`).
- How the active company reaches the row scope (the context's active company, as sale
  numbering resolves it).
- The light demo seed: two warehouses, a reception, a delivery, an inter-company rule.
- Docs: a `docs/warehouse-stock.md` guide, an ADR (stock and inter-company), the
  `docs/pos.md` market-day update, the CLAUDE.md warehouse paragraph, `docs/mcp.md`.
