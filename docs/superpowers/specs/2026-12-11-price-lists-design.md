# Price lists — design (#112)

## Why

A business sells the same product at different prices: negotiated prices for some clients,
cheaper unit prices from a quantity upward, prices valid only over a period (a promotion, a
yearly tariff). Today a sale line's unit price is always the product's (or its variant's) one
price, captured when the line is written (`snapshotFromVariant` in `modules/sale`). Price
lists make that price depend on who buys, how many, and when.

## Goals / non-goals / anti-goals

- Goals: price lists mapping products to prices, applying by **timeline** and/or **mapped
  clients**, with **quantity breaks**; each order chooses whether prices are taken **now** or
  as of its **delivery date**; quote and invoice lines are priced from the winning list.
- Non-goals: POS (prices on the till, offline), property management billing and event
  bookings keep their current prices; multi-currency lists; discounts on the document total.
- Anti-goals: a line silently keeping a stale price after its pricing inputs changed; a quote
  accepted into an invoice being re-priced (the customer accepted those prices).

## Approaches

1. **Lists with timeline + client mapping, priority number** (picked): one list kind covers
   client prices, promotions and tariffs; staff rank lists explicitly.
2. A price-list field on each contact: simple, but can't express "these 3 clients" or a
   period without one list per client.
3. Lowest price wins / client beats general: no extra field, but either forbids a promotion
   above a negotiated price or makes clients miss promotions. Rejected by the user for **C**.

## Data model (module `sale`, generic CRUD)

- `price_list`: `name`, `active` (default true), `date_start` / `date_end` (nullable DATE —
  open-ended on either side), `priority` (int; default **20** when the list has clients,
  **10** otherwise, filled at creation when absent), `description`.
- `price_list_client`: junction `price_list_id` → `contact_id` (unique live pair). A list
  with **no** clients is **general** (applies to every customer).
- `price_list_item`: `price_list_id`, `product_id` (required), `variant_id` (nullable — set
  = only that variant), `min_quantity` (≥ 0, default 0), `kind` `fixed` | `discount`,
  `price` (fixed unit price, excl. tax as product prices are) or `discount_percent`
  (0–100, off the product/variant base price). A fixed `price` is entered the same way
  product prices are, so it follows the workspace tax mode (`tax.price_mode`) like them
  (*builder's call*). Validation 422: variant must belong to the
  product; kind/value consistent; negative values refused.
- `quote` and `invoice` gain `delivery_date` (nullable DATE) and `pricing_date`
  (`now` | `delivery`, default `now`).
- Lines (`sale_line`, `quote_line`) gain `price_list_id` (nullable, read-only): the list that
  priced the line, shown on the line.

## Resolution (pure function, server-side)

For a line (variant V of product P, quantity q) on an order (customer C, pricing date d):

1. **d** = the order's `delivery_date` when `pricing_date = delivery` and it is set, else
   today as a UTC date (*builder's call: no workspace timezone exists yet*).
2. **Candidate lists**: active, `date_start ≤ d ≤ date_end` (nulls open), and either general
   or mapped to C **or to a company C belongs to** (`contact_company`).
3. **Matching items** in those lists: `product_id = P` and (`variant_id` null or = V) and
   `min_quantity ≤ q`.
4. **Winner**: highest list `priority`; tie → latest `date_start` (null oldest); tie → most
   recently created list. Within the winning list: a variant-specific item beats a
   product-wide one, then the highest `min_quantity`.
5. Unit price = item `price`, or base price × (1 − `discount_percent`/100), rounded to the
   currency's 2 decimals. No match → base price (today's behavior), `price_list_id` null.

## When lines are (re)priced

Decided with the user: editing a price list never re-prices existing documents by itself
(**1A**); with `pricing_date = now`, "now" is **the day the document is confirmed** (**2B**) —
draft prices are provisional until then.

- **Confirm re-prices.** `POST /quote/:id/confirm` and `/invoice/:id/confirm` re-price every
  unlocked line as of the pricing date (today for `now`, the delivery date for `delivery`)
  inside the confirm transaction, before freezing the document.
- **"Update prices"** (`POST /api/v1/{quote|invoice}/:id/reprice`, `<table>:<table>:write`,
  drafts only — else 409 `NOT_DRAFT`) re-prices every unlocked line from today's lists; a form
  header button on draft quotes and invoices. The way to pick up an edited list.

- A line is priced when created and when its variant or quantity changes (today's snapshot
  points).
- Changing an order's `customer_id`, `delivery_date` or `pricing_date` re-prices all its
  **draft** lines in the same transaction (totals recomputed as today). Confirmed / sent /
  paid documents are not re-priced (their prices are a commitment).
- Lines of a non-draft document keep their unit price when edited (*builder's call*: the
  price is a commitment once confirmed).
- An invoice created by accepting a quote never re-prices the lines copied from the quote:
  they carry `price_locked = true` (new `sale_line` column, read-only), skipped by confirm and
  Update prices; lines added to it later are priced normally (*builder's call*).
- Accepting a quote copies its lines' prices and `price_list_id` onto the invoice (no
  re-pricing), and copies `delivery_date` / `pricing_date`.
- `sale.CreateInvoice` (events) is unchanged.

## UI (module views, descriptors)

- Sales → Configuration → **Price lists**: list + form (timeline, priority, clients tags,
  items one2many with product, variant, min quantity, kind, price/discount).
- Quote and invoice forms: **Delivery date** and **Pricing date** (radio "Now" / "Delivery
  date"); with `delivery` and no delivery date, a hint "No delivery date: prices use today".
- Line tables: a read-only **Price list** column.

## Cross-cutting

- MCP: the three tables are generic CRUD (auto-discovered); `delivery_date`/`pricing_date`
  and the line's `price_list_id` appear in their models; verify in catalog tests.
- Upgrade tool: new tables and nullable columns only — created by boot migration; no step.
- Permissions: route-derived `price_list:price_list:*` etc.; seeded sale roles get them like
  the other sale tables.
- Docs: CLAUDE.md `core/modules/sale` paragraph; i18n (sale module `.po`).

## Left to the builder

Exact rounding helper reuse; form layout; whether the resolver loads candidates in one query
or per line (one query per write is enough at these volumes).
