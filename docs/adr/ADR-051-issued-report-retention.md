# ADR-051: Keeping issued report PDFs as output

## Status

Accepted

## Context

Generated report PDFs were never backed up: `internal/reports` stores them in S3 without a
database row, so neither a `/database/management` extract nor an automated backup
([ADR-044](ADR-044-automated-backups.md)) could find them, on the grounds that a PDF can be
regenerated from the database. That holds for a quote, not for an invoice: a French seller must
keep each invoice exactly as it was issued (Code de commerce L123-22, CGI art. 289), and a
regenerated PDF follows today's layout, company details and data.

## Decision

- A code variable, `reports.PersistedReports` (`core/internal/reports/archive.go`), names the
  reports whose PDFs are kept. It starts with `sale.invoice`.
- Every output of such a report — a download from the form (`POST /reports/:name/:id/pdf`) or a
  PDF rendered for an email (`Handler.Render`, sale's Send) — is stored under its own object key
  and recorded in `report_archive`: tenant, report, record, issuing user, object key, size and
  the SHA-256 of the bytes.
- `report_archive` (`core/modules/reportarchive`) is append-only: off the generic CRUD surface,
  and a trigger refuses UPDATE and DELETE.
- `internal/dbmanage`'s manifest lists `report_archive`, so extracts and backups carry the
  objects, restored byte for byte.
- A failed archive fails the output: an invoice sent but not kept would break the duty.

```mermaid
flowchart LR
    Out["Download / Send"] --> Render --> Keep{"name in PersistedReports?"}
    Keep -->|yes| S3[("S3: reports/…/ns.pdf")] & Row[("report_archive")]
    Row --> Manifest["dbmanage manifest"] --> Zip["extract / backup zip"]
    Keep -->|no| Plain["stored (download) or nothing (Send)"]
```

## Consequences

- Each output of an invoice is a new object: storage grows with every download, by design.
- Adding a report (a rent receipt, for example) is one entry in the map; outputs made before
  that are not kept.
- Removing a row takes database-owner action (dropping the trigger) — intended.
- No MCP change: the table is excluded and the report routes are unchanged.
