# ADR-052: OCR as a standalone service, synchronous extraction, nothing persisted yet

## Status

Accepted

## Context

No OCR existed in EERP: pictures, attachments and PDFs stored as S3 objects carried text that was
unsearchable and unreadable by users. The extraction engine (Tesseract) has no Go binding precedent
in this repo, and rendering a PDF page by page needs a second binary (`pdftoppm` from poppler-utils),
so the work does not belong in `core` next to the business logic. `tools/pdf-service` already proved
the shape that fits: a stateless container reached over NATS with a queue group, scaling by replica
count, with direct HTTP as a fallback.

## Decision

- **Standalone service, like pdf-service.** `tools/ocr-service` is its own Go module
  (`tools/ocr-service/go.mod`), its own image (`eerp-ocr-service`, port 8093), its own CI gate
  (`.github/.testcoverage-ocr-service.yml`, total 85) and its own compose service. It holds no
  business logic, no auth and no data access: it turns an S3-stored image or PDF into text and
  returns it. Tesseract is shelled out to via `os/exec`; PDFs are rasterized page by page with
  `pdftoppm` at 300 DPI. Defaults: languages `fra+eng`, max 20 pages, max input 32 MiB.
- **Wire contract over NATS, HTTP as fallback.** Subject `ocr.extract`, queue group `ocr-workers`,
  version subject `eerp.version.ocr-service`. Request JSON `{object_key, bucket?, language?, mime?}`,
  success reply `{text, language, pages}`; failure is an empty body with the `X-Extract-Error`
  header, mirroring pdf-service's `X-Render-Error`. `POST /extract` exposes the same JSON over HTTP
  (400 malformed or missing `object_key`, 413 over the size cap, 502 extraction failure, 504 on
  deadline). NATS wins when `nats_url` is set, otherwise core falls back to `ocr_service_url`.
- **Worker-side S3 fetch.** The worker fetches the object itself, with its own `S3_*` environment
  (endpoint, region, bucket, credentials from `.env`). S3 credentials never travel in a NATS message
  or HTTP body; a request names only an object key (and optionally a bucket).
- **Callers name an attachment, never an S3 object.** `POST /api/v1/ocr/extract` takes
  `{attachment_id, language?, mime?}`. The worker reads whatever key it is given, so core resolves the
  key itself, through the same check that opens an attachment in Euro-Office
  (`attachments.Handler.OfficeSource`): the caller needs `attachments:attachments:read` on top of
  `ocr:extract:write` (else 403), and an attachment of another tenant, or anchored on a record their
  row scope hides, is a 404. `object_key`/`bucket` exist only on the core-to-worker contract.
  Pitfall: a new OCR source (pictures, Teams files) needs its own authorizing resolver; never accept
  a key from a client.
- **Synchronous core trigger.** `POST /api/v1/ocr/extract` (JWT + route-derived
  `ocr:extract:write`, mounted only when OCR and `s3_*` are configured) forwards the request and returns the
  extracted text to the caller, bounded by a 60 s request-reply timeout. The page cap keeps typical
  documents inside that bound. The `ocr` root is on the MCP bridge allowlist, so the operation is
  exposed as a generic MCP operation immediately. Version visibility follows pdf-service exactly:
  `NATSProbe` when connected, else an HTTP probe, so Settings shows it with no UI change.

## Consequences

- Scaling is replica count: `docker compose up -d --scale ocr-service=N` makes N competing
  consumers on the same queue group, with zero code change (no `container_name`, `expose` only).
- Extracted text is **not persisted** in v1: nothing is written to the database, an `ocr_result`
  table, or an S3 sidecar, and nothing is indexed in `internal/searchindex` (which only indexes
  CRUD tables, and attachments/pictures are not exposed as ones). Persistence/indexing is deferred
  to its own issue; returning text synchronously keeps v1 usable without inventing a storage shape
  a consumer has not asked for yet.
- Async extraction via `internal/notify` is deferred too: the notify `Run` handle is in-memory and
  there is no job table to poll, so a long job cannot outlive a restart. The synchronous trigger
  is the honest v1; a document that outgrows the 60 s timeout needs the job-table work first.
- Automatic extraction on upload and backfill of existing objects are non-goals: extraction only
  happens when someone calls the trigger. Adding them later is a caller, not a change to the
  service's wire contract.
- Non-Tesseract engines, handwriting models and confidence scoring (tesseract TSV parsing) are
  deferred until a consumer needs them.
