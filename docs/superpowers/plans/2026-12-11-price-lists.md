# Price lists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quote and invoice lines take their unit price from the winning price list (timeline, mapped clients, quantity breaks, priority), priced as of "now" (confirmation day) or the order's delivery date.

**Architecture:** Three generic-CRUD tables in `core/modules/sale` plus new columns on quote/invoice/lines. One resolver (`pricelist.go`): a pure winner-picking function and a DB loader. Line handlers call it when a line is written; one `repriceDocument` function re-prices a draft's unlocked lines and is called by confirm, the new `/reprice` route and the quote/invoice PUT guard.

**Tech Stack:** Go (Echo, `core/orm`), PostgreSQL, TypeScript descriptors (`@eerp/core-front`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-price-lists-design.md`

## Global Constraints

- Winner: highest `priority`; tie → latest `date_start` (NULL oldest); tie → latest `created_at`. Inside the winning list: variant-specific item beats product-wide, then highest `min_quantity`.
- Candidate list: `active`, not deleted, `date_start ≤ d ≤ date_end` (NULL = open, both bounds inclusive), general (no live client) or mapped to the customer or to a company the customer belongs to (`contact_company`, live rows).
- Price: `fixed` → `price`; `discount` → base × (1 − `discount_percent`/100); rounded `math.Round(x*100)/100`. No match → base price (`resolveUnitPrice`), `price_list_id` NULL.
- d = `delivery_date` when `pricing_date = 'delivery'` and set, else today; both as a UTC date.
- Priority defaults: column default **10**; linking the first client to a list still at 10 sets it to **20**.
- Non-draft documents and `price_locked` lines are never re-priced; editing such a line keeps its `unit_price` and `price_list_id`.
- POS, property management, event bookings (`sale.CreateInvoice`) unchanged.
- New tables/nullable columns only: no `tools/eerp-upgrade` step.
- Commits: `git -c user.name=noiia -c user.email=edwin.lecomte31@gmail.com commit`, message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Go tests from `core/` with `export PATH=$PATH:/usr/local/go/bin` and `CONFIG=/home/noia/development/EERP/eerp-config.json`; DB tests seed under a fresh `uuid.New()` tenant and delete only those rows.

## Review Focus

- A document with no `customer_id` (typed customer name only) → only general lists apply (Task 1 test `no customer`).
- An item for variant B on a line for variant A of the same product → ignored (Task 1 test `other variant`).
- Inactive list, soft-deleted list/item/client link → ignored (Task 2 DB test).
- Another tenant's list → never applies (Task 2 DB test).
- Customer changed on a confirmed document → no re-pricing (Task 4 test).

---

### Task 1: Models and the pure resolver

**Files:**
- Modify: `core/modules/sale/module.go` (models, `Register`, `Migrate`)
- Create: `core/modules/sale/pricelist.go`
- Test: `core/modules/sale/pricelist_test.go`

**Interfaces:**
- Produces:
  - `type PriceList struct{ model.BaseModel; TenantID uuid.UUID; Name string; Active bool; DateStart, DateEnd *time.Time; Priority int; Description *string }` — table `price_list`; `active` and `priority` SQL defaults `true` / `10` (set in `Migrate` with `ALTER COLUMN … SET DEFAULT`, as the ORM has no default tag).
  - `type PriceListClient struct{ BaseModel; TenantID; PriceListID, ContactID uuid.UUID }` — `price_list_client`, unique live `(price_list_id, contact_id)` index in `Migrate`.
  - `type PriceListItem struct{ BaseModel; TenantID; PriceListID, ProductID uuid.UUID; VariantID *uuid.UUID; MinQuantity float64; Kind string; Price, DiscountPercent *float64 }` — `price_list_item`.
  - `Quote`/`Invoice`: `DeliveryDate *time.Time \`db:"delivery_date"\``, `PricingDate *string \`db:"pricing_date"\`` (NULL reads as `now`).
  - `SaleLine`/`QuoteLine`: `PriceListID *uuid.UUID \`db:"price_list_id"\``; `SaleLine.PriceLocked *bool \`db:"price_locked"\``.
  - `type priceCandidate struct{ ListID uuid.UUID; Priority int; DateStart *time.Time; CreatedAt time.Time; VariantID *uuid.UUID; MinQuantity float64; Kind string; Price, DiscountPercent *float64 }`
  - `func pickPrice(cands []priceCandidate, variantID uuid.UUID, qty, base float64) (float64, *uuid.UUID)`
  - `func pricingDay(pricingDate *string, delivery *time.Time, now time.Time) time.Time` — midnight UTC.

- [ ] **Step 1: Write the failing tests** — `TestPickPrice` table: `no candidates` → (base, nil); `fixed` (price 8, base 10) → 8; `discount 15%` of 10 → 8.5; `rounding` discount 33.333% of 10 → 6.67; `quantity break` items min 0 → 9 and min 10 → 7 with qty 12 → 7, qty 9 → 9; `below every min` → base; `other variant` (item VariantID = B, line A) → base; `variant beats product-wide` within one list → variant item; `priority` 20 beats 10; `tie start` later `DateStart` wins, NULL loses; `tie created` later `CreatedAt` wins; `no customer` is covered by the loader (Task 2). `TestPricingDay`: nil → today UTC; `"delivery"` + date → that date; `"delivery"` + nil → today; `"now"` + date → today.
- [ ] **Step 2: Run** `go test ./modules/sale -run 'TestPickPrice|TestPricingDay'` — Expected: FAIL (undefined).
- [ ] **Step 3: Implement** the models, `Register` (three `orm.Register`), `Migrate` additions, `pickPrice` (sort candidates by the Global Constraints order, take the first list, then its best item) and `pricingDay`.
- [ ] **Step 4: Run** the same command plus `go test ./modules/sale ./internal/app -run 'TestApp_|Bind'` — Expected: PASS (app boots with the new tables; `bind_test` accepts db names as JSON keys).
- [ ] **Step 5: Commit** `feat(sale): price list models and resolver (#112)`.

### Task 2: Loading candidates, price list write rules

**Files:**
- Modify: `core/modules/sale/pricelist.go`, `core/internal/app/app.go` (routes next to the sale overrides, ~line 1239)
- Test: `core/modules/sale/pricelist_db_test.go`

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
  - `type docPricing struct{ CustomerID *uuid.UUID; Day time.Time }`
  - `func linePrice(ctx context.Context, ex orm.Executor, tenant uuid.UUID, doc docPricing, productID, variantID uuid.UUID, qty, base float64) (float64, *uuid.UUID, error)` — one SQL query loading candidates (lists joined to items for `productID`, filtered per Global Constraints, tenant-pinned, client condition `NOT EXISTS live client OR EXISTS client IN (customer, its companies)`), then `pickPrice`.
  - `func (h *PriceListHandler) ValidateItem(next echo.HandlerFunc) echo.HandlerFunc` on POST/PUT `/api/v1/price_list_item[/:id]`: merged row (PUT overlays body on the stored row) must have `kind` in `fixed|discount`; fixed → `price` ≥ 0 set; discount → 0 ≤ `discount_percent` ≤ 100; `min_quantity` ≥ 0; `variant_id` belongs to `product_id` (same tenant) — else 422 `VALIDATION_ERROR` with `fields`.
  - `func (h *PriceListHandler) BumpPriority(next echo.HandlerFunc) echo.HandlerFunc` on POST `/api/v1/price_list_client`: before `next`, `UPDATE price_list SET priority = 20 WHERE id = $1 AND tenant_id = $2 AND priority = 10 AND NOT EXISTS (live client)`.
  - `func NewPriceListHandler(db *orm.DB) *PriceListHandler`

- [ ] **Step 1: Write the failing DB tests** — `TestLinePrice`: general list applies to a customer and to `CustomerID` nil; client list applies to the mapped contact and to a person of the mapped company (`contact_company`), not to another contact; inactive list, deleted list, deleted item, deleted client link (list then counts as general only if no live link remains — assert a list whose only link is deleted applies to everyone) ignored; outside `date_start..date_end` ignored, both bounds inclusive; another tenant's list never applies. `TestPriceListItemRules` (through `buildAppWith`-style HTTP, or the middleware with an echo test context): 422 on `kind: "x"`, fixed without price, discount 120, min −1, variant of another product; 201 on valid. `TestBumpPriority`: first client → 20; list already at 15 stays 15; second client leaves 20.
- [ ] **Step 2: Run** `go test ./modules/sale -run 'TestLinePrice|TestPriceListItemRules|TestBumpPriority'` — Expected: FAIL.
- [ ] **Step 3: Implement** `linePrice`, the handler and the route wiring (`jwtMw, permMw, gate` like the neighbouring sale overrides).
- [ ] **Step 4: Run** the same — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sale): price list lookup and write rules (#112)`.

### Task 3: Lines priced from price lists

**Files:**
- Modify: `core/modules/sale/handler.go` (`Create`, `Update`, `snapshotFromVariant`), `core/modules/sale/quote_handler.go` (same)
- Test: `core/modules/sale/pricelist_lines_test.go`

**Interfaces:**
- Consumes: `linePrice`, `pricingDay`, `docPricing`.
- Produces: `func loadDocPricing(ctx context.Context, ex orm.Executor, k docKind, tenant, id uuid.UUID, now time.Time) (docPricing, string, error)` — the document's pricing inputs and its `status`. `snapshotFromVariant` (both handlers) gains a `price bool` parameter: true → `UnitPrice, PriceListID = linePrice(…, base = resolveUnitPrice(product, variant))`; false → keeps the line's current `UnitPrice`/`PriceListID`.

Rules: Create → `price = true`. Update → `price = status == "draft" && !locked`, where `locked` = stored `price_locked` (sale_line only); a client-sent `price_locked`/`price_list_id` is ignored (always taken from the stored row or the resolver).

- [ ] **Step 1: Write the failing tests** — via HTTP on a seeded tenant: a quote line for a customer with a client list (fixed 7) gets `unit_price` 7 and `price_list_id`; quantity raised past a break re-prices; a line on a `confirmed` invoice whose quantity changes keeps its unit price; a `price_locked` invoice line keeps its price on edit; a body sending `price_list_id`/`price_locked` is ignored.
- [ ] **Step 2: Run** `go test ./modules/sale -run TestLinePricing` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `go test ./modules/sale ./internal/app` — Expected: PASS (existing sale/app tests still green).
- [ ] **Step 5: Commit** `feat(sale): price lines from price lists (#112)`.

### Task 4: Re-pricing documents

**Files:**
- Modify: `core/modules/sale/workflow.go` (`confirm`, `guardOnUpdate`, `convertQuote`), `core/internal/app/app.go`
- Create: `core/modules/sale/reprice.go`
- Test: `core/modules/sale/reprice_test.go`

**Interfaces:**
- Consumes: `loadDocPricing`, `linePrice`, `computeLineTotal`, `sumLines`/`sumQuoteLines`.
- Produces:
  - `func repriceDocument(ctx context.Context, tx *orm.Tx, k docKind, tenant, id uuid.UUID, now time.Time, taxIncluded bool) error` — every live, unlocked line: new unit price + `price_list_id`, subtotal/total (invoice lines with their `sale_line_tax` taxes), then the document's subtotal/tax/total. No-op on a non-draft document.
  - `func (h *WorkflowHandler) RepriceQuote(c *echo.Context) error` / `RepriceInvoice` — `POST /api/v1/{quote|invoice}/:id/reprice`, `jwtMw, permMw, gate`; 409 `NOT_DRAFT` unless draft; answers like confirm (`h.answer`).

Wiring: `confirm` calls `repriceDocument` inside its transaction before `move`. `guardOnUpdate`: after `next` returns with status < 300, if the body named `customer_id`, `delivery_date` or `pricing_date`, run `repriceDocument` in its own transaction (Ruling recorded: the PUT response may show totals from before; the form reloads). `convertQuote`: copy `DeliveryDate`, `PricingDate`, each line's `PriceListID`, and set `PriceLocked = true`. `PricingDate` with a value outside `now|delivery` on PUT/POST → 422 (in `guardOnUpdate` and the `Number*` create middleware).

- [ ] **Step 1: Write the failing tests** — a draft quote priced at base, then a client list created, then `POST /reprice` → lines at the list price, totals updated; `/reprice` on a confirmed quote → 409 `NOT_DRAFT`; confirm re-prices (list created after the lines → confirmed lines carry list price); `pricing_date: "delivery"` + `delivery_date` inside a promotion window that today is outside → confirm uses the promotion; changing `customer_id` on a draft re-prices, on a confirmed quote does not; accept → invoice lines `price_locked`, same prices and `price_list_id`, and an edit of such a line keeps it; `pricing_date: "later"` → 422.
- [ ] **Step 2: Run** `go test ./modules/sale -run 'TestReprice|TestConfirmReprices|TestAcceptLocks'` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `go test ./modules/sale ./internal/app` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sale): re-price draft documents on confirm, on demand and on customer/date change (#112)`.

### Task 5: Frontend descriptors

**Files:**
- Create: `core/modules/sale/views/price_list_views.ts`
- Modify: `core/modules/sale/views/sale_views.ts` (routes + Configuration menu line), `quote_views.ts`, `invoice_views.ts`, `quote_line_views.ts`, `sale_line_views.ts`, `core/modules/sale/i18n/*.po|pot`
- Test: `core/modules/sale/views/sale_views.test.ts`

**Interfaces:**
- Produces: `priceListRoutes` (`/sale/price_lists`, `/sale/price_lists/:id`, permission `price_list:price_list:read`), a `Price lists` line in sale's Configuration menu (same shape as `Taxes` in `sale_tax_views.ts`).

Form: name, active, date_start, date_end, priority, description; clients = many2many tags over `price_list_client` → `contact` (same pattern as quote recipients in `quote_views.ts`); items one2many (`price_list_item`: product, variant filtered on product, min_quantity, kind selection Fixed price/Discount, price visible when fixed, discount_percent visible when discount). Quote/invoice forms: `delivery_date` (date), `pricing_date` (radio Now/Delivery date, default `now`), hint "No delivery date: prices use today" visible when `pricing_date = delivery` and no delivery date; header button **Update prices** (action `sale.repriceQuote` / `sale.repriceInvoice`, visible on draft, via the existing `runAction` pattern). Line tables: read-only `price_list_id` column "Price list".

- [ ] **Step 1: Write the failing tests** in `sale_views.test.ts`: the routes exist with the permission; the menu line; the form has the clients tags field and the items one2many with `kind`'s two options; quote and invoice forms have `delivery_date`, `pricing_date` and an `Update prices` header button visible only on draft; both line tables have a read-only `price_list_id`.
- [ ] **Step 2: Run** `cd core/modules/sale && npx vitest run views/sale_views.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the descriptors and the i18n strings (fr: Listes de prix, Date de livraison, Date de tarification, Maintenant, Mettre à jour les prix, Prix fixe, Remise, Quantité minimale, Priorité, Clients).
- [ ] **Step 4: Run** the same and `cd core-front && npx -y pnpm@12.18.0 -r typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sale): price list views and order pricing fields (#112)`.

### Task 6: MCP and documentation

**Files:**
- Modify: `core/internal/app/mcp_test.go`, `docs/mcp.md` (if sale operations are listed), `CLAUDE.md` (`core/modules/sale` paragraph)
- Test: `core/internal/app/mcp_test.go`

- [ ] **Step 1: Write the failing test** `TestApp_MCPPriceLists`: the MCP model catalog lists `price_list`, `price_list_client`, `price_list_item`; `quote` exposes `delivery_date`/`pricing_date`; `sale_line.price_list_id` is present; the operation catalog has `POST /api/v1/quote/{id}/reprice` and `/invoice/{id}/reprice`.
- [ ] **Step 2: Run** `go test ./internal/app -run TestApp_MCPPriceLists` — Expected: FAIL only if a catalog gap exists; if it passes at once, note it in the ledger (auto-discovery already covers it) and keep the test.
- [ ] **Step 3: Document** price lists in CLAUDE.md's sale paragraph (resolution order, now = confirmation day, reprice route, locked lines, pitfall: editing a list never re-prices documents — use Update prices) and docs/mcp.md if needed.
- [ ] **Step 4: Run** `make test` (alone) — Expected: green, coverage floors met.
- [ ] **Step 5: Commit** `docs(sale): price lists (#112)`.
