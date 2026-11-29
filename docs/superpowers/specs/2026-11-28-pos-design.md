# Point of Sale (POS) module — v1 design

Status: draft for approval · 2026-11-28

## Intent

Sell on site at **outdoor markets** from a touch screen: an Android tablet, or a
Windows / Linux / macOS computer with a touch screen, running **Chrome or Edge**.
Each sale issues a **ticket** (receipt) that can be printed on a receipt printer,
and can be paid with **several methods at once** (e.g. 30 € = 20 € cash + 10 € card),
cards going through a **SumUp** terminal.

The connection at a market is unreliable, but the device is back online at least
once a day (end of the market). The till sells in **France**, so it must meet the
French anti-fraud rules for cash register software (CGI art. 286 I-3° bis,
BOI-TVA-DECLA-30-10-30: *inaltérabilité, sécurisation, conservation, archivage* —
"ISCA").

## Goals

- A touch-first till usable with fingers, in daylight, by staff with no ERP training.
- **Cash sales keep working offline**; card payments need the connection.
- Tickets that can't be edited or deleted, chained so tampering shows, closed daily
  (Z report), kept 6 years, exportable as an archive.
- SumUp Solo connector (Cloud API).
- Direct printing to an 80 mm ESC/POS printer, browser print as fallback.
- Products come from `warehouse`; all are on the till by default, each can be removed.

## Non-goals (v1)

- Barcode scanning (no hardware to test — see Later).
- Card payments while offline; SumUp refunds through the API (refund by hand in the
  SumUp app, the cancellation ticket records it).
- Stock movements, customer accounts / loyalty, discounts, tips, invoices from a ticket,
  emailed tickets, several tablets sharing one session.
- iPad / Safari (no USB or Bluetooth access from the browser).
- Getting an NF525 certificate (see Compliance).

## Anti-goals

- A ticket that EERP rewrites after the fact — fixing, re-pricing or renumbering a
  synced ticket breaks compliance. The server **verifies and stores**, never edits.
- Losing a sale because the network dropped.
- Charging a card twice because a SumUp answer was lost.
- A customer reaching the ERP from the unattended tablet.

## Approaches considered

1. **Offline-first till, tickets signed on the device (picked).** The till is a
   shell-owned page (like Teams) with a service worker and IndexedDB. The device
   numbers, chains and signs each ticket itself; the server verifies the chain on
   sync and stores it immutably. The only way to keep selling offline *and* print a
   ticket that is final when printed.
2. **Server-numbered tickets with an offline queue.** Simpler server, but an offline
   ticket would be printed before it has its final number and fingerprint — not
   compliant. Rejected.
3. **Tickets as `sale` invoices.** Reuses numbering and PDFs, but invoices are
   editable drafts numbered server-side per company — neither offline nor immutable.
   Rejected (an "invoice from ticket" action can come later).
4. **Native Android app with the SumUp SDK** (offline card). Leaves the web stack and
   the desktop targets. Rejected for v1 (user chose option B: cash offline only).

## Concepts

```mermaid
flowchart LR
    Market["pos_market<br/>(till setup: name, password,<br/>SumUp reader, header/footer)"]
    Device["pos_device<br/>(one registered browser,<br/>code T01, public key)"]
    Session["pos_session<br/>(open float → close count,<br/>Z report)"]
    Ticket["pos_ticket<br/>(+ lines, payments)<br/>immutable, chained"]
    Event["pos_event<br/>(audit journal)"]
    Market --> Session
    Device --> Session
    Session --> Ticket
    Device --> Event
```

- **Market** (`pos_market`): one till setup — name ("Saturday market, Toulouse"),
  **market password**, SumUp reader id, ticket header/footer, receipt printer
  preference, payment methods offered (cash, card, check).
- **Device** (`pos_device`): a browser registered once by a staff user (gets a short
  code `T01`, generates a **non-extractable ECDSA P-256 key pair** with WebCrypto in
  IndexedDB and sends EERP the public key). Ticket chain, numbering and grand total
  are **per device**, because devices number offline independently.
- **Session** (`pos_session`): opening a market on a device; opening float counted,
  closing cash counted, difference recorded, **Z report** produced.
- **Ticket** (`pos_ticket` + `pos_ticket_line` + `pos_ticket_payment`): a sale or a
  cancellation (negative, referencing the original).
- **Event** (`pos_event`): the audit journal (JET) — session open/close, cancellation,
  reprint (duplicate), device registration, config change, failed password, sync,
  chain error. Chained and signed like tickets.

## User flow

1. Staff signs in to EERP (needs connection; the session cookie lasts 6 h, refreshable
   7 days — enough for a market day), opens **Point of Sale**, picks a market.
   The till downloads and caches the market config, products, variants, taxes,
   pictures, company identity.
2. **Market password** unlocks the till. From then on the tablet is locked to the
   till screens (fullscreen, ERP navigation hidden, leaving or settings need the
   password again). OS-level kiosk (Android screen pinning, Chrome `--kiosk`) is
   documented as the recommended hardening; the app can't enforce it.
3. Home: **New collection**, **Former collections**, **Settings**.
   - First "New collection" of the day opens a session (enter float).
4. **New collection** screen:

   ```
   ┌──────────────────────────────────────────────────────────┐
   │ [ 🔍 Search products…                          ]  T01 ●  │
   ├───────────────────────────────────┬──────────────────────┤
   │ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐│ Honey 500g   2 × 8,00│
   │ │ pic  │ │ pic  │ │ pic  │ │ pic  ││          16,00 €  [−]│
   │ │Honey │ │Jam   │ │Candle│ │Soap  ││ Jam fig      1 × 6,50│
   │ │8,00 €│ │6,50 €│ │12,00€│ │4,00 €││           6,50 €  [−]│
   │ └──────┘ └──────┘ └──────┘ └──────┘│                      │
   │ …                                 │ Total TTC    22,50 €  │
   │                                   │ [      PAY      ]     │
   └───────────────────────────────────┴──────────────────────┘
   ```
   Products grid on the left (big tiles, picture, tax-included price), search on top,
   basket on the right (tap a tile = +1, +/−, long-press for quantity, product with
   variants opens a variant picker). `●` shows online/offline and unsynced count.
5. **Payment** screen: remaining amount large; buttons per method. Cash: numeric
   keypad + quick notes (5/10/20/50 €), shows change; card: amount defaults to the
   remainder, editable (split), sends to SumUp, waits; check: amount. Payments add up
   until the remainder is 0, then the ticket is finalized and the **"Print ticket?"**
   prompt shows (French law since 1 Aug 2023: paper receipts only on request).
6. **Former collections**: sessions → tickets; reprint (printed as **DUPLICATA**,
   counted), cancel (issues a cancellation ticket, requires the market password),
   close the session (cash count → Z report printed).
7. **Settings** (password-protected): printer pairing + test print, SumUp reader
   status, product visibility on the till (list with toggles), device info, force sync.

## Offline model

- Service worker (hand-written, `apps/shell/public/pos-sw.js`, scope `/app/pos`)
  caches the till's app shell and product pictures. No other route changes behavior.
- IndexedDB holds: cached catalog/config, the device key, the chain head
  (last number, last hash, grand totals), unsynced tickets and events.
- **Sync**: whenever online, the till POSTs unsynced tickets/events in order; the
  server answers which numbers it accepted. Closing a session requires the
  connection (the Z report is computed by the tablet and confirmed by the server
  against the synced tickets). The till warns at open if yesterday's session was
  never closed / synced.
- **Catalog freshness**: refreshed on open and whenever online; a ticket keeps the
  price it was sold at (that's the legal record), the server never re-prices.
- **Card while offline**: card button disabled. A card payment in flight when the
  connection drops stays *pending*: the ticket can't finalize until its status is
  resolved (see SumUp). The cashier may cancel it (terminate) and take cash instead.

## Ticket integrity (France ISCA)

Per ticket, the device builds a canonical JSON (fixed key order, amounts as integer
cents, dates RFC 3339 UTC) and computes:

- `number` = previous + 1, per device, gapless (`T01-000123`).
- `hash` = SHA-256(canonical ticket ‖ previous hash); the first ticket chains from
  the device's registration hash.
- `signature` = ECDSA P-256 over `hash`, with the device's private key.
- `grand_total_perpetual` (cumulative signed TTC since device registration) and
  per-session totals updated.

The server, on sync, for each ticket in order: verifies number continuity, hash,
signature (public key on `pos_device`), arithmetic (lines → VAT breakdown → total,
payments = total, cash change ≥ 0) — then stores it. **Any failure is never
"fixed"**: the batch stops, a `chain_error` event is recorded, the device and an
admin notification (`internal/notify`, category `pos`) flag it. Stored tickets,
lines, payments, events, sessions once closed: **no update, no delete** (generic
CRUD read-only; Postgres trigger refusing UPDATE/DELETE on these tables as the
backstop).

**Closures**: Z per session (daily), plus monthly and yearly closures computed
server-side over the per-device chain, each signed by the server (key derived from
`master_key`) and recorded as events.

**Archive**: `GET /api/v1/pos/archive?device=&from=&to=` → a zip of the period's
tickets, events and closures as JSON + a signed manifest, plus a standalone
verification note (how to re-check the chain). Kept 6 years: data is never purged
by EERP; the existing automated backups ([ADR-044](../../adr/ADR-044-automated-backups.md))
cover it.

**Mandatory ticket content**: company name, address, SIRET, VAT number (from
`company`), market name, date/time, ticket number, device code, lines (name,
qty, unit price TTC, VAT rate), VAT breakdown per rate, total TTC, payments and
change, "DUPLICATA n°x" on reprints, software name + version
(`internal/version`), first 8 characters of the hash.

**Certification**: the module is built to the ISCA requirements; the publisher
(you) signs the *attestation individuelle de l'éditeur* (re-allowed by loi
n° 2026-103 — check the BOI version in force before relying on it). The ADR lists
what that attestation commits to: no feature allowing to edit/delete a ticket, no
"training mode" recording outside the chain, version tracking of the software.

## Pricing

Same rules as `sale`: product unit price (tax-excluded), product taxes
(`product_tax`), variant price override + variant extra rate, workspace
`tax.price_mode`. The till displays and charges **tax-included** prices. The
computation is a small pure TS function in the till, pinned to Go's
`sale.computeLineTotal` by a shared JSON fixture (same technique as
`risk_pert_fixture.json`), so a ticket matches what an invoice would say.

## Products on the till

`orm.ExtendSchema("product", {pos_hidden BOOLEAN})` from the POS module —
nullable, `NULL`/false = on the till (default "all mapped"). Toggled in the till's
Settings screen and on the product form (view extension, like sale's Taxes field).
The till downloads only products with `pos_hidden IS NOT TRUE`.

## Payments: SumUp connector

New interface beside the hosted-checkout `payment.Provider` (unchanged):

```go
// internal/payment — terminal (card-present) providers
type TerminalProvider interface {
    Configured(ctx, tenant) (bool, error)
    PairReader(ctx, tenant, pairingCode, name string) (Reader, error)
    Readers(ctx, tenant) ([]Reader, error)
    StartPayment(ctx, tenant, readerID string, req TerminalPayment) (clientTxID string, err error)
    Status(ctx, tenant, clientTxID string) (TerminalStatus, error) // pending|successful|failed|cancelled
    Cancel(ctx, tenant, readerID string) error
    ParseWebhook(ctx, tenant, body, header) (TerminalEvent, error)
}
func RegisterTerminal(module string, p TerminalProvider)
```

Module `core/modules/payment_sumup` (`type: go`, no app), over the REST API with
plain `net/http` (the official `sumup-go` SDK exists; plain HTTP matches
payment_stripe — builder's call). Settings `integrations.sumup` (API key,
affiliate key, merchant code; write-only, `settings:integrations:*`) at
`GET|PUT /api/v1/settings/integrations/sumup`.

- Pairing: the Solo shows a pairing code → entered in the till Settings →
  `POST /readers` → reader id stored on the market.
- Payment: `POST /api/v1/pos/card_payments {market, amount, ticket_ref}` → server
  calls the reader checkout (with the affiliate key), stores a `pos_card_payment`
  row (pending, `client_transaction_id`), returns its id. The till polls
  `GET /api/v1/pos/card_payments/:id` every 2 s; the webhook
  (`POST /api/v1/public/payments/payment_sumup/webhook`, event
  `solo.transaction.updated`, matched on `client_transaction_id`) updates the row,
  and `Status` is queried as fallback when no webhook arrived (dev, no public HTTPS).
- **No double charge**: a pending card payment is never re-sent; after a lost
  answer the till re-asks its status first. Cancel = terminate on the reader, then
  re-check status (a payment can succeed during the cancel).
- Sandbox: SumUp's **Virtual Solo** for dev and tests.

## Printing

`core-front` till library `pos/printer/`:

- ESC/POS encoder (text, bold, double size, alignment, cut, logo raster, cash
  drawer kick reserved), French code page (CP858 for €).
- Transports, chosen in Settings and remembered per device: **WebUSB**
  (Android Chrome; on Windows needs the WinUSB driver), **Web Serial** (desktop
  Chrome/Edge: USB-serial and Bluetooth Classic RFCOMM), **Web Bluetooth** (BLE
  printers, Android + desktop).
- Fallback: browser print of an 80 mm HTML ticket (`@page { size: 80mm auto }`).
- Hardware recommendation in the docs: an 80 mm ESC/POS printer with USB + BLE
  (builder to name 2–3 models verified to work with each transport before the
  user buys one).

## API (beyond read-only generic CRUD on pos tables)

| Route | Purpose |
|---|---|
| `GET /api/v1/pos/markets/:id/bootstrap` | config + catalog + taxes + company, for the cache |
| `POST /api/v1/pos/devices` | register a device (public key) → code, genesis hash |
| `POST /api/v1/pos/sync` | ordered tickets/events batch → accepted numbers / error |
| `POST /api/v1/pos/sessions/:id/close` | confirm Z report |
| `POST|GET /api/v1/pos/card_payments[/:id]`, `POST …/:id/cancel` | SumUp flow |
| `POST /api/v1/pos/markets/:id/readers` | pair a SumUp reader |
| `GET /api/v1/pos/archive` | fiscal archive zip |

Permissions derived from routes (`pos:*`); a "POS cashier" role seeded with what a
till needs. Market password stored as PBKDF2-SHA256 (salt, iterations) so the
device verifies it offline with WebCrypto; 5 failures → 30 s lockout, logged as an
event. MCP: tickets/sessions/events readable through the catalog; sync, device
registration and card payments are device-only and excluded from MCP (docs/mcp.md
updated).

## Testing

- Go: chain verification (good chain, gap, altered line, bad signature, reordered
  batch, replay), immutability trigger, closures, SumUp provider against an
  `httptest` fake + webhook signature, no-double-charge state machine, pricing
  fixture.
- Front: pricing fixture, ESC/POS encoder byte output, canonical JSON + hash
  vectors shared with Go, offline queue (fake IndexedDB), payment split state.
- Coverage floors per CLAUDE.md.

## Deliverables

Module `core/modules/pos` (`type: go`, `app_mode: true`, `depends: [warehouse, sale, company]`),
`core/modules/payment_sumup`, shell pages under `apps/shell/app/app/pos/`,
ADR-045 (POS & French fiscal compliance), docs page, MCP docs, `.po` strings.

## Left to the builder

Exact SumUp API paths/versions (docs show both `v0` and `v0.1`), the printer
models, the ESC/POS library choice (write vs. adopt a small encoder), service worker
caching details, whether a closed session is a separate table or a closure event.

## Later (proposed improvements)

1. **Barcode scanning** — most USB/Bluetooth scanners type like a keyboard, so the
   search bar + an "Enter = add exact reference match" rule gives it for nearly free;
   camera scanning (BarcodeDetector API) on Android after.
2. SumUp refunds through the API from a cancellation ticket.
3. Digital ticket by email / QR code (paper-free by default).
4. Invoice from a ticket (customer asks for a *facture*) via `sale.CreateInvoice`.
5. Stock decrement when warehouse gets stock levels.
6. Discounts (line / ticket), with reason, in the chain.
7. Favorites / categories / quick keys on the product grid.
8. Cash drawer opening on cash payment.
9. Sales dashboard per market (Graph presets), best sellers, hourly sales.
10. Several devices per market at once; SumUp Tap to Pay on the tablet (native).
11. NF525 certification if a client requires it.
