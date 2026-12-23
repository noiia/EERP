# Point of Sale: setup guide

The Point of Sale app sells at markets from a tablet or touch PC and keeps working
offline for cash. Why it is built this way and the French compliance mapping:
[ADR-045](adr/ADR-045-point-of-sale.md).

## Setup

1. Activate the **Point of Sale** module (Settings → Apps). Product catalog comes from
   Warehouse; every product is on the till unless *Hidden from the till* is ticked.
2. Settings → Integrations → SumUp: API key, merchant code, affiliate key (write-only).
   For development use SumUp's **Virtual Solo**.
3. Create a **market** (name, ticket header/footer, payment methods), then *Set password*.
4. On the till device (Chrome or Edge 111+): open `/app/pos`, pick the market, register
   the device once online (it gets a code such as `T01` and a non-extractable key).
5. Till → Settings: pair the printer, enter the Solo's pairing code, test print.

## A market day

- **Open:** *New collection* asks the opening cash float the first time of the day.
- **Pay:** the amount starts at what is left to pay; Backspace edits it, typing replaces it
  (in cents: 1, 2, 5, 0 is 12,50), *Max* brings the full remainder back. A USB keyboard or
  numpad types the amount too.
- **Close the day:** *Close session* on the till's home screen (or *Former collections* →
  the session → *Close session*), count the cash, confirm. It needs the connection: the till sends every sale first, then the server
  computes the Z report, which prints.
- **Back to the ERP:** Till → *Settings* (password) → *Leave the till*. The browser's Back
  button only relocks the till, by design.

## Sync and card flow

Tickets are signed on the device and synced in batches (see the sequence diagram in the
ADR). Card payments need the connection; the till polls the status every 2 s.

```mermaid
flowchart LR
    Pay[Pay by card] -->|online| Start[POST card_payments]
    Start --> Wait{status}
    Wait -->|successful| Ticket[Ticket signed]
    Wait -->|failed or cancelled| Pay
    Wait -->|pending > 2 min| Choice[Keep waiting / Cancel on reader]
```

## Permissions of a cashier role

Derived from the routes (`module:resource:action`):

| Permission | Why |
|---|---|
| `pos:markets:read` | market bootstrap (catalog, taxes, company; after the first download a till asks only for the changes, `?since=`; downloads are paged, `?limit=`/`?after=`, and `?search=` finds products not downloaded yet) |
| `pos:markets:write` | pair the SumUp reader (and set the password) |
| `pos:devices:write` | register the browser |
| `pos:sync:write` | sync tickets and events |
| `pos:sessions:write` | close a session (Z report) from the till |
| `pos:card_payments:read`, `pos:card_payments:write` | start, poll and cancel card payments |
| `pos:products:write` | show or hide products from Settings (one by one, or in bulk) |
| `pos:archive:read` | fiscal archive download (managers) |
| `product:product:read` | the Settings product list |
| `pos_market:pos_market:read`, `pos_session:pos_session:read`, `pos_ticket:pos_ticket:read`, `pos_ticket_line:pos_ticket_line:read`, `pos_ticket_payment:pos_ticket_payment:read`, `pos_event:pos_event:read`, `pos_device:pos_device:read`, `pos_closure:pos_closure:read` | the ERP lists |
| `pos_session:pos_session:write` | *Close session* on the ERP session form (administrators, orphaned sessions) |

A role without `pos:markets:read` cannot open the till. Admins (`*:*:*`) have all of it.
Any user of the tenant holding `pos:sessions:write` can close **any** session of the
tenant from a till, not only one their device opened; grant it to cashiers you trust
with every till.

## Products on the till

Settings → *Products on the till* (online, `pos:products:write`) lists products
server-paginated (10/25/50 per page), searchable by name, with a per-product
*On the till* switch. Selection survives page changes: pick rows, then show or
hide them in bulk (at most 500 selected ids at a time). When a whole page is
selected and more products match, *Select all … products matching the search*
switches to an all-matching selection: hiding or showing it asks for
confirmation and updates every live product whose name contains the search
text. Every change refreshes the till's catalog.

### How products reach a till

Opening the till never waits for the whole catalog. The first time, it opens on the first
2000 products and downloads the others in the background; afterwards it opens at once on the
products it stored and asks only for what changed since. A download cut short resumes where
it stopped.

```mermaid
flowchart LR
    Open[Open the till] --> Stored{Catalog stored?}
    Stored -->|yes| Sell[Lock screen, sell]
    Stored -->|no| First[First 2000 products] --> Sell
    Sell -.->|background| Rest[Remaining pages or changes, stored page by page]
    Rest -.-> Sell
```

While a bar shows under the search field, the products are still updating: a search then also
asks the server, so a product not stored yet can be found and sold.

Pitfall: until that update ends, a tile can show the price stored at the last opening, and a
product already in the basket keeps the price it was added at.

## Printers

Buy an **80 mm ESC/POS** printer with **USB and BLE**. Browser support differs per
transport: WebUSB (Android Chrome; Windows needs the WinUSB driver), Web Serial (desktop;
USB-serial/COM driver, or Bluetooth Classic RFCOMM), Web Bluetooth (BLE printers).
**Classic-Bluetooth-only printers do not work from an Android browser.** No printer model
has been hardware-tested for this module: verify a candidate against these criteria
before buying a fleet. Without a paired printer the till falls back to the browser's
80 mm print dialog. Paper tickets print only when the customer asks.

The receipt starts with the company logo (the company form's logo), converted to black
and white for the printer, then the market's *Ticket header*. Check how it looks in
**Settings → Apps → Point of Sale → Receipt preview**: a sample sale, per market (the market
needs its password set). A new logo reaches a till the next time it opens online.

## Kiosk hardening

The market password only adds friction; lock the device itself: Android **screen
pinning**, or Chrome/Edge `--kiosk` on desktop pointing at `/app/pos/till?market=<id>`.

## Pitfalls

- Clearing site data loses unsynced tickets and the device key. Never do it before a sync.
- Each EERP database has its own till data on the device (device key, sessions, tickets):
  switching the server to another database never mixes them, and switching back finds the
  first database's open session and unsynced tickets intact. A till offline after a switch
  keeps working on the database it last reached.
- After an upgrade, open the till once online: the new service worker must cache the new
  version before an offline reload works.
- A refused sync shows a red *Sync refused* banner on the till and on the device form
  (*Sync refusal*). Sales go on locally, but nothing reaches the server until the chain is
  fixed: contact the publisher, never clear the device.
- A database deleted and recreated, or restored from an extract older than the till's
  registration, no longer knows the till's device: every sync answers 404 `DEVICE_UNKNOWN`,
  the till shows *This device isn't registered in this database* and can't close its session.
  *Reset this device* (Settings) then goes through, dropping its open session and unsynced
  events (they can never reach this database), unless it holds a sale or a card payment:
  that stays an administrator's decision.
- A till offline for more than a week can deliver tickets into a month already sealed:
  they are kept, flagged *Arrived after its closure*, and administrators are notified.
- A session whose till is lost or reset stays open and holds its month's closure: close
  it with *Close session* on its ERP form.
- Closing a session needs the connection and an empty queue.
- Refunds are done in the SumUp app; the cancellation ticket only records them.
- A card payment that stays pending may still succeed: check SumUp before cashing again.
- Lost-answer card rows (start answered nothing) may need manual reconciliation; the
  lookup by reference is unconfirmed on a live account.
- Archives and monthly/yearly closures: download with `GET /api/v1/pos/archive` and keep
  them with your backups ([ADR-044](adr/ADR-044-automated-backups.md)).

Not exposed to MCP: device, sync, session-close, archive and card routes (see
[mcp.md](mcp.md)).
