# ADR-048: Warehouse stock

Status: Accepted · 2026-12-15 · design:
[2026-12-15 warehouse stock](../superpowers/specs/2026-12-15-warehouse-stock-design.md) · guide:
[Warehouse stock](../warehouse-stock.md)

## Context

The warehouse module only held a catalog. The business needs per-location quantities, a value per
company, and a trace of every change, without a bypass that lets stock drift from its history.

## Decision

Three approaches were weighed:

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Stored `stock_quant` + per-company `stock_cost`, written by one Go service in a transaction | Rules in one tested place; generic list and Graph work on quants. Quants must be read-only on the generic surface. |
| B | Same table kept by triggers | Cannot be bypassed, but average cost and company rules become hard-to-test plpgsql. |
| C | No stored stock, sum done lines on read | Never drifts, but every list, graph and bootstrap re-sums history. |

- **Only `ValidateMove` writes quants and costs.** Their generic POST/PUT/DELETE/restore answer 405
  `IMMUTABLE`.
- **Cost is per company**, a weighted average updated on receptions; a location is valued at its
  owner's cost, and every quant of the key is revalued when it changes.
- **Visibility is a row scope** on the active company (owned or shared locations), like the project
  module ([ADR-038](ADR-038-row-level-access.md)).
- **Deviation: "On hand" and "Average cost" are not stored fields.** The spec put them on the
  product list and form. They are the product form's Stock page, reading row-scoped quants and costs
  through the generic API: a stored per-product total would have to be scoped per active company,
  which a column cannot be, and would duplicate what the quants already say.
- `company_id` on moves and locations is server-owned (active company on create, immutable).
- Locks are taken move, then costs, then quants, in sorted key order: no advisory lock, no deadlock.
- **Locations and their shares belong to the owning company.** The generic create applies no row
  scope, so `stock_location_company` and `stock_location` writes go through guards: only the owner
  (or `warehouse:locations:admin`) edits, deletes, restores or shares a location; a market or a
  location holding stock can't be deleted.
- **A restocking between two owners revalues at the source's cost**: the destination owner's average
  takes the incoming quantity at the source owner's cost (the reception formula), so moving goods
  between companies never silently revalues them at the destination's old cost (0 if none).

## Consequences

Sale, inter-company and POS flows (later phases) call the exported `ValidateMove`. Units are not
converted. Negative stock is allowed and flagged, never refused. `product` now carries a row scope
(`product_company`), so product reads are no longer served by the Redis read cache
([ADR-022](ADR-022-optional-redis-query-cache.md): row-scoped tables are never cached). The upgrade tool needs no step: new
tables and a defaulted `product.type` (`DEFAULT 'stocked'`, so raw inserts are stocked too)
created by `Migrate`.
