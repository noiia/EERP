# Warehouse stock

## Why

The warehouse app began as a catalog. A business also needs to know how much of each product sits
where, what it is worth, and why it changed. Stock here is **stored** (`stock_quant`), and a single
Go service changes it, so every rule (average cost, revaluation, negative flag) lives in one tested
place. Design: [ADR-048](adr/ADR-048-warehouse-stock.md).

## Model

```mermaid
erDiagram
    company ||--o{ stock_location : owns
    stock_location ||--o{ stock_location_company : "shared with"
    stock_location ||--o{ stock_quant : holds
    stock_move ||--o{ stock_move_line : has
    company ||--o{ stock_cost : "average cost"
    product ||--o{ product_company : "available in"
```

- **Product type** (`product.type`): `stocked` (default) moves quants and costs; `consumable`
  appears on moves but never touches a quant; `service` never appears on a move. A product linked
  to no company (`product_company`) is available everywhere, else only in the linked companies.
- **Location** (`stock_location`): a `warehouse` owned by one company, optionally shared with others
  (`stock_location_company`). `kind = market` is reserved for POS and refused on a generic create.
- **Quant** (`stock_quant`): quantity and value of a product (variant) at a location; may be
  negative, then `negative = true`. **Cost** (`stock_cost`): one weighted average per company and
  product (variant). Both are read-only on the generic API (405 `IMMUTABLE`).
- **Move** (`stock_move`) with lines (`stock_move_line`: asked, done, packages, unit, unit cost) and
  delivery details. Types and their locations: reception (no source, destination), delivery
  (source, no destination), discard (source, no destination), restocking (two different
  locations, same company or shared with the source's owner). The form shows only the locations
  the type uses, and a location sent for a type that doesn't use it is cleared, not refused (a
  form may still hold it from before the type changed).

`company_id` on moves and locations is **server-owned**: the caller's active company on create,
immutable afterwards.

**Ownership.** Only the company owning a location (its `company_id`, else the default company) edits,
deletes or restores it, and only it creates, edits, deletes or restores its shares: a company the
location is merely shared with gets 403, a company that doesn't see it 404 (422 `location_id` on a
share create). A share's `company_id` must be a live company of the tenant (422) and its
`location_id` never changes (422). Why: a share opens the location's stock and moves to the other
company, so a write the generic create would let through (it applies no row scope) must not let a
company grant itself someone else's warehouse. The `warehouse:locations:admin` permission (held by
`*:*:*`) bypasses the owner rule. A `market` location (the point of sale's) can't be deleted, nor a
location whose live quants are not all zero (409 `MARKET_LOCATION` / `LOCATION_NOT_EMPTY`).

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> planned
    planned --> done: POST /stock_move/:id/validate
    planned --> cancelled: POST /stock_move/:id/cancel
```

Only a planned move can be edited, validated, cancelled or deleted. Lines of a done or cancelled
move are read-only (422), restore included. Line writes refuse `asked_qty <= 0` and negative
`done_qty`, `packages` or `unit_cost` (422). They also refuse (422, naming the field) a `variant_id`
that isn't a live variant of the line's product (checked on the merged line, so changing the product
of a line with a variant needs the variant changed too), an unknown `uom_id`, and a product not
available in the move's company (`product_company`). `pos_ticket_id` is the point of sale's key: it
is dropped from every client line write.

## Validation and cost

`ValidateMove` runs in one transaction: it locks the move, then the cost rows, then the quant rows
(sorted keys, so concurrent validations cannot deadlock). A second validation of the same move
gets 409 `NOT_PLANNED`; stock is counted once. An empty `done_qty` takes `asked_qty`.

On a reception, per stocked line, in the destination owner's company:

```
new cost = (max(onhand, 0) x cost + done x unit_cost) / (max(onhand, 0) + done)
```

Example: 10 units at 4.00 on hand, then a reception of 10 at 6.00 gives (10x4 + 10x6) / 20 = 5.00.
On-hand is clamped at 0, so negative stock never skews the average. Other types subtract from the
source (and add to the destination for a restocking) and stamp `unit_cost` with the source owner's
current cost.

A **restocking between two owners** (the destination shared with the source's owner) applies the
reception formula to the destination owner's cost, with `unit_cost` = the source owner's cost: the
goods arrive at what they were worth. Example: the destination owner holds 10 at 5.00 and receives
10 from a source valued at 3.00: its cost becomes 4.00. A same-owner restocking changes no cost.

`ValidateMove` re-checks the stored move's type and locations first: a malformed move (a raw write,
another module's bug) is `ErrInvalidMove` (HTTP 422), never a panic.
After a cost changes, **every** quant of that company and key is revalued (`value = quantity x cost`).

The answer is `{record, negative}`; `negative` lists only the quants **this move** touched.

## Visibility

A user sees the locations their **active company** owns or is shared with, and the quants, costs and
moves that follow them (an `orm.WithRowScope`). Products follow `product_company`. Anonymous website
reads carry no identity and stay unrestricted. A shared warehouse is valued at its **owner's** cost.

"On hand" and "Average cost" on the product form are its **Stock** page (row-scoped quants and costs
of the visible warehouses), not stored fields.

## Screens

Warehouse menu: Stock (quants), Movements (list, kanban by status, form with *Validate* / *Cancel*
and pages *Lines*, *Delivery details*), Locations. The stock list has seeded default Graph tiles
(total value, value by location, quantity by product).

## Pitfalls and known limits

- Typed `Repository[T]` reads bypass the row scope; use the generic handlers or `orm.CanSeeRecord`.
- Quants and costs change only through `ValidateMove`; never write them by hand.
- Units are not converted: a line in another unit moves its quantity as-is.
- The stock list offers Graph but opens on List (the engine has no default-view-mode key).
- The negative-stock warning returned by validate is not shown in the form yet.
- A reception's value is only as good as its typed `unit_cost`; it defaults to the current cost.
