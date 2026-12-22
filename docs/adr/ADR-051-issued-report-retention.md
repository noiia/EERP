# ADR-051: Issued report PDFs: recorded, shown in the chatter, kept

## Status

Accepted

## Context

Generated report PDFs were never backed up: `internal/reports` stored them in S3 without a
database row, so neither a `/database/management` extract nor an automated backup
([ADR-044](ADR-044-automated-backups.md)) could find them, on the grounds that a PDF can be
regenerated from the database. That holds for a quote, not for an invoice: a French seller must
keep each invoice exactly as it was issued (Code de commerce L123-22, CGI art. 289), and a
regenerated PDF follows today's layout, company details and data. Rent receipts have the same
need. Users also had no way to see, later, which PDF went out and to whom.

## Decision

- **Every output is recorded.** A download from the form (`POST /reports/:name/:id/pdf`) or a
  PDF rendered for an email (sale's Send, which calls `Handler.Record` inside its own
  transaction, beside the mail enqueues) is stored under its own object key and recorded in
  `report_archive`: tenant, report, record table and id, issuing user, object key, size, the
  SHA-256 of the bytes, and the recipients for a send.
- **Shown in the chatter.** A report names the record it is about with
  `reports.RegisterTarget(report, Target{Table, Also})` in its module's `Register()` (`Also`
  adds anchors — a rent receipt also shows on its property). Each output posts one
  `chatter_message` of kind `report` per anchor, in the same transaction, carrying the
  `report_archive` id; its body lists the recipients. Clients can't post that kind. A report
  without a target is recorded but shown nowhere.
- **Served by** `GET /api/v1/reports/outputs/:id` (`?download=1` for an attachment): another
  tenant's or an invisible record's output is a 404, a caller without `report:<name>:read` gets
  a 403 (the entry stays visible in the feed, the document doesn't), a missing object is a 404
  `FILE_GONE`.
- **Kept as issued** for the reports in the code variable `reports.PersistedReports`
  (`core/internal/reports/archive.go`): `sale.invoice` and `propertymanagement.rentReceipt`.
  `internal/dbmanage`'s manifest lists only their `report_archive` rows, so extracts and
  backups carry those objects, restored byte for byte. Other reports' PDFs are not in backups:
  after a restore their chatter entries answer `FILE_GONE`.
- `report_archive` (`core/modules/reportarchive`) is append-only: off the generic CRUD surface,
  and a trigger refuses UPDATE and DELETE.
- A failed record fails the output: an invoice sent but not kept would break the duty.

```mermaid
flowchart LR
    Out["Download / Send"] --> Render --> Record["Record (one transaction)"]
    Record --> S3[("S3: reports/…/ns.pdf")] & Row[("report_archive")] & Chat[("chatter_message kind=report")]
    Row -->|"report in PersistedReports"| Manifest["dbmanage manifest"] --> Zip["extract / backup zip"]
    Chat --> Feed["chatter: thumbnail, preview, download"] --> Get["GET /reports/outputs/:id"]
```

## Consequences

- Each output is a new object and a new chatter entry: storage grows with every download, by
  design.
- Adding a kept report is one entry in the map; outputs made before that are not in backups.
- Removing a row takes database-owner action (dropping the trigger) — intended.
- MCP: `GET /reports/outputs/:id` is admitted with the `reports` root, like `/reports/pdf`; the
  chatter list gains an additive `report` field. `report_archive` stays excluded.
- The frontend draws the first page with pdf.js (`pdfjs-dist`, loaded only when a thumbnail
  mounts) and previews the whole PDF in the browser's own viewer, in an iframe. That route
  (`/api/reports/outputs/`) is the only one EERP lets a same-origin page frame: `proxy.ts`'s
  CSP answers `frame-ancestors 'self'` and the gateway `X-Frame-Options: SAMEORIGIN` there,
  `'none'`/`DENY` everywhere else. Pitfall: a new framed route needs both changes.
- Every open tab showing one of the output's anchors re-reads its chatter live. The chatter
  panel tells the presence socket which record it shows (`{"type":"watch","table","record"}`,
  sent again on every reconnect, empty table = none); Go keeps it only when the caller's row
  scope shows the record (`orm.CanSeeRecord`). Once the output's transaction commits,
  `Handler.Announce` (`WithLive(hub)`; sale's Send calls it too) sends
  `{"type":"chatter_refresh","table","record_id"}` to the sockets watching each anchor
  (`Hub.SendToWatchers`). Pitfalls: the hub is per process (ADR-019), so with several
  `core-back` replicas only the tabs on the replica that made the PDF refresh; a frame sent
  during a socket drop is lost until the next read.
