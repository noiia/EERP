# ADR-045: Point of sale — offline-first till with device-signed, chained tickets

Status: accepted · 2026-11-28 · builds on [ADR-028](ADR-028-payment-providers.md)
(payment providers) and [ADR-044](ADR-044-automated-backups.md) (backups) · design:
[2026-11-28 POS](../superpowers/specs/2026-11-28-pos-design.md) · setup: [pos.md](../pos.md)

## Context

The Point of Sale app sells at outdoor markets from a touch screen (Android tablet or a
desktop with Chrome/Edge), with several payment methods per ticket and cards on a SumUp
Solo reader. Two constraints drive everything:

- **The connection is unreliable** (the device is online at least once a day). A sale
  must never be lost, and a printed ticket must already be final.
- **France's anti-fraud rules for cash register software** (CGI art. 286 I-3° bis,
  BOI-TVA-DECLA-30-10-30) require *inaltérabilité, sécurisation, conservation,
  archivage* ("ISCA").

## Approaches considered

1. **Offline-first till, tickets numbered, chained and signed on the device (picked).**
   The server verifies and stores, and never edits. The only approach where an offline
   ticket is final when printed.
2. Server-numbered tickets with an offline queue. An offline ticket would be printed
   before it has its number and fingerprint. Rejected.
3. Tickets as `sale` invoices. Invoices are editable drafts numbered server-side.
   Rejected (an "invoice from ticket" action can come later).
4. Native Android app with the SumUp SDK (offline card). Leaves the web stack and the
   desktop targets. Rejected for v1: cash works offline, cards need the connection.

## Decision

The till is a shell-owned page (`/app/pos/till`) with IndexedDB (`eerp-pos`) and a
service worker. Each browser is a **device** (`pos_device`, code `T01`…) holding a
non-extractable ECDSA P-256 key. Per device, two independent chains (tickets, events)
start at the genesis hash `sha256("eerp-pos-genesis:" + device_id)`; every record has a
gapless number, `hash = SHA-256(canonical JSON ‖ previous hash)` and an ECDSA signature
over the hash. The canonical form is shared with Go through JSON vectors
(`chain_vectors.json`, `pricing_fixture.json`): integer cents, integer basis points, no
floats.

```mermaid
sequenceDiagram
    participant T as Till (IndexedDB)
    participant B as Next BFF (/api/pos)
    participant G as Go /api/v1/pos/sync
    participant D as PostgreSQL
    T->>T: sell offline, number + chain + sign, queue
    T->>B: POST batch (≤ 200 tickets, ≤ 200 events)
    B->>G: relay with the staff session
    G->>D: lock device, read chain head
    G->>G: check continuity, hash, signature, arithmetic, card lines
    alt every record valid
        G->>D: insert (append-only tables)
        G-->>T: accepted numbers
    else any failure
        G->>D: roll back, then record the block on pos_device (once per ticket number)
        G-->>T: 409 CHAIN_ERROR, nothing "fixed"
        Note over T: persistent "Sync refused" banner, sales go on locally
    end
```

### Integrity (ISCA mapping)

| ISCA | How |
|---|---|
| Inaltérabilité | `pos_ticket`, `_line`, `_payment`, `pos_event`, `pos_closure` are append-only: generic writes answer 405 `IMMUTABLE`, a Postgres trigger refuses `UPDATE`/`DELETE`, the hash chain shows tampering. Sessions and devices are plain rows: only sync and the close route write them, and sessions are **not signed** (their Z report is recomputed from the chained tickets). |
| Sécurisation | ECDSA P-256 per device (public key on `pos_device`), verified on every record at sync; a failure refuses the whole batch and never repairs. The refusal is recorded on the device (`blocked_number`, `blocked_reason`, `blocked_at`, read-only on the ERP device form, cleared by the next accepted sync) and announced once to the `pos` category's audience, not on every 30 s retry. |
| Conservation | Nothing is purged by EERP; history stays at least 6 years; [ADR-044](ADR-044-automated-backups.md) backups cover it. |
| Archivage | `GET /api/v1/pos/archive?device=&from=&to=`: a zip of the period's tickets, events and closures plus a manifest signed with an HMAC derived from `master_key`, with a verification note. Monthly and yearly closures (`RunClosures`, hourly ticker) are HMAC-sealed totals recorded in `pos_closure`. |

### Rulings worth knowing

- **Grand total is signed**: a cancellation subtracts (cumulative signed TTC). An absolute
  perpetual total would be an extra column if an auditor asks.
- **Sales are non-negative; refunds exist only as cancellation tickets** (negated lines
  and payments, referencing the original; one cancel per ticket).
- **A cancel belongs to the current open session**, which may differ from the original's.
- **Per-line tax rounding** (`round((total − subtotal)·qty·100)`, half away from zero,
  as Go's `math.Round`): the Z VAT breakdown sums lines; the server only sums.
- **Closure periods are UTC** (shortcut): month boundaries differ by 1–2 h from Paris time.
- **A closure waits 7 days after its period ends** (`LateGrace`), so tickets sold offline
  in it can still arrive, and **is held while an open session overlaps its period**;
  admins are notified (`pos` category) and the next tick retries.
- **A ticket can still reach a sealed period** (a till offline for more than 7 days).
  It is stored as is with `late = true` (set at insert, so the append-only rule holds),
  left out of the sealed totals, and announced once per device and period. The closure
  is never rewritten.
- **A deleted market still takes its sessions' tickets**: sync checks the market exists
  in the tenant, deleted or not, so deleting one never blocks a till.
- **An orphaned session** (its till lost or reset) is closed from the ERP: *Close session*
  on the session form, `POST /api/v1/pos_session/:id/close` (`pos_session:pos_session:write`).
  It takes the device's server head as `last_number`; `closing_count` is optional, and
  without it the Z report records no cash difference (`closing_count`/`difference` null).
  The till refuses *Reset this device* while a session is open, so this stays the exception.
- A Z report's ticket count includes cancels. `ALREADY_CLOSED` on a retried close closes
  the session locally without a Z (none can be fetched).
- A synced ticket keeps the price it was sold at; the server never re-prices.
- `tax_included` is the workspace setting, applied to the market's company.

### Card payments (SumUp Solo, Cloud API)

`payment.TerminalProvider` (beside the hosted-checkout `Provider`) is implemented by
`core/modules/payment_sumup`: API key + merchant code + affiliate key in
`integrations.sumup`, reader pairing by the code the Solo displays. States:

```mermaid
stateDiagram-v2
    [*] --> pending: POST card_payments
    [*] --> failed: SumUp refused (4xx)
    pending --> successful: status re-read
    pending --> failed: failed / REFUNDED
    pending --> cancelled: cancel on reader, or 10 min with no transaction
    successful --> [*]
    failed --> [*]
    cancelled --> [*]
```

- Final states are written by a conditional `UPDATE` (pending → final only).
- The SumUp callback is **only a nudge**: the status is always re-read from SumUp.
- An ambiguous start (timeout, 5xx) answers 202 and stays pending; it is resolved by
  `foreign_transaction_id` (the row id sent with the checkout). **That lookup is
  unconfirmed on a live SumUp account**: lost-answer rows may need manual reconciliation.
- A second start on a market while one is pending is 409 `CARD_PENDING`; after 2 minutes
  the till offers *Keep waiting* or *Cancel on reader* and never treats an unknown
  outcome as failed.
- Sync accepts a card line only with the `card_payment_id` of a successful payment of the
  same device and amount, used once. **Cancel tickets' card lines carry no id**: the
  refund is done by hand in the SumUp app and the till records it on the cashier's word.
- Dev and tests use SumUp's Virtual Solo.

### Till behavior

Sync batches are ≤ 200 records; closing a session needs the connection and a drained
queue (a `closing` mark blocks sales while the answer is unknown). Synced tickets move
to a local `history` store (60 days) so reprints (`DUPLICATA n°`) and cancels work
offline. An interrupted card sale is restored on the next unlock; only *successful*
cards are ever discarded (after a refund in SumUp). The market password (PBKDF2-SHA256,
verified offline) is **UX friction, not security**: the kiosk hardening is the OS's job.
The service worker (`/app/pos/`, production only, cache per market) serves the till
shell offline; after an upgrade it needs one online visit of the till before an offline
reload works again. A sync batch answered 413 is halved (down to one record) and retried. Chrome/Edge 111+ only.

## Attestation individuelle de l'éditeur

The module is built to ISCA, not certified. The publisher signs the individual
attestation (re-allowed by loi n° 2026-103; **check the BOFIP version in force before
relying on it**), which commits to:

- no feature to edit or delete a ticket or event (no API, no SQL path, trigger-enforced);
- no training mode recording outside the chain;
- version tracking: every ticket prints the software name, `EERP_VERSION` and the first
  8 characters of its hash.

## Consequences

- A rejected chain cannot be repaired: the device is flagged and an admin must decide.
- Clearing a browser's site data loses unsynced tickets and the device key.
- Tampering with a synced ticket in SQL is detected by the chain/archive, not prevented
  for a superuser.

## Pitfalls

Never add an edit path for the five immutable tables; never put floats in the canonical
form; a new field in the canonical JSON must change Go and TS together with the shared
vectors; the closure ticker and its notifications run only while the module is active.
