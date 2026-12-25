# OCR microservice with broker and workers (issue #108)

## Intent

No OCR exists in EERP. Pictures and attachments (S3 objects anchored to
records) and PDFs carry text that is currently unsearchable and
unreadable by users. This adds a standalone `tools/ocr-service`,
modeled on `tools/pdf-service`: a stateless container that turns an
image or PDF stored in S3 into text, reached over NATS request-reply
with a queue group (scaled by replica count) or direct HTTP as a
fallback, with a core-side trigger so the capability is usable now.

## Decisions (the issue leaves these open; rulings recorded here)

- **Engine and input handling.** Tesseract via `os/exec` (no Go
  binding precedent in this repo). Images go straight to `tesseract`;
  PDFs are rasterized page by page with `pdftoppm` at 300 DPI and each
  page is OCRed, then concatenated with a form feed. Defaults:
  languages `fra+eng` (`OCR_LANGUAGES`), max 20 pages (`MAX_PAGES`),
  max input 32 MiB (`MAX_INPUT_BYTES`). Input is fetched by the worker
  itself from S3 using its own `S3_*` environment, so no credentials
  ever travel in a message.
- **Wire contract.** Subject `ocr.extract`, queue group `ocr-workers`,
  version subject `eerp.version.ocr-service` (named after the service,
  like `eerp.version.pdf-service`; the issue's shorthand
  `eerp.version.ocr` is superseded by this consistency ruling).
  Request JSON: `{object_key, bucket?, language?, mime?}`. Success
  reply JSON: `{text, language, pages}`. Failure reply: empty body
  with header `X-Extract-Error` (mirrors pdf-service's
  `X-Render-Error`). HTTP fallback: `POST /extract` with the same
  JSON, returning the same JSON on success, `400` on malformed input,
  `502` on extraction failure, `413` over the size cap.
- **Where the text goes.** Nowhere persistent in v1. The core trigger
  returns the extracted text to the caller; persisting it (an
  `extracted_text` column, a dedicated `ocr_result` table, or an S3
  sidecar) and indexing it in `internal/searchindex` are separate
  decisions that need their own issue, because attachments/pictures
  are not exposed CRUD tables and `searchindex` only indexes those.
  Returning text synchronously keeps v1 honest and usable (MCP
  included) without inventing a storage shape.
- **Synchronous v1, bounded.** Core uses request-reply with a 60 s
  timeout (NATS wins when a connection exists, else HTTP), which the
  page cap keeps bounded for typical documents. Long-job async with
  `internal/notify` (publish-and-poll with durable status) is a
  follow-up, not v1: the notify `Run` handle is in-memory and there is
  no job table to poll.
- **Triggering.** A staff route `POST /api/v1/ocr/extract` by
  `object_key`, mounted only when OCR is configured (`nats_url` or
  `ocr_service_url` set), JWT + route-derived permission
  (`ocr:extract:write`). Automatic extraction on upload and backfill
  are non-goals. The `ocr` root is added to the MCP bridge allowlist,
  so the operation is exposed as a generic MCP operation immediately.
- **Version visibility.** Registered in `internal/app` exactly like
  pdf-service: `NATSProbe(nc, "ocr-service")` when connected, else
  `HTTPProbe(OCRServiceURL)`. Settings shows it with no UI change.
  Config: `types.Config.OCRServiceURL` (`ocr_service_url`, optional)
  plus entries in the three `eerp-config.*.example.json` templates.

## Service structure (mirrors pdf-service)

- `tools/ocr-service/main.go`: testable `run(ctx, args, getenv)`,
  `-healthcheck`, env `LISTEN_ADDR` (default `:8093`, next free after
  pdf 8090 / cron-builder 8091 / euro-office 8092), `NATS_URL`
  optional, `OCR_LANGUAGES`, `MAX_PAGES`, `MAX_INPUT_BYTES`, `DPI`,
  `S3_*` for the worker's own store. Mux: `GET /healthz`,
  `GET /version`, `POST /extract`. Version stamped via
  `-ldflags -X main.version=…` by `EERP_VERSION` in the Dockerfile.
- `tools/ocr-service/extractor/extractor.go`: `Extractor` interface
  (`Extract(ctx, ExtractRequest) (ExtractResult, error)`) and a
  `TesseractExtractor` shelling out to `tesseract`/`pdftoppm` with a
  temp dir per job; the transports never touch the binaries.
- `tools/ocr-service/store/store.go`: minimal S3 `Get` client over
  the same minio dependency style as core's picture store (own module,
  own `go.mod`).
- `tools/ocr-service/natsworker.go`: `QueueSubscribe("ocr.extract",
  "ocr-workers", …)` + version answer, same shape as pdf-service.
- `tools/ocr-service/Dockerfile`: `golang:1.27.5` builder, Debian
  runtime with `tesseract-ocr`, `tesseract-ocr-fra`, `poppler-utils`
  (for `pdftoppm`), and the `fonts` the OCR needs; healthcheck via
  the binary's own `-healthcheck`.
- Tests mirror pdf-service: fake extractor for `main_test.go` /
  `natsworker_test.go` (embedded NATS server), extractor tests that
  skip without `tesseract`/`pdftoppm` on PATH, and a boot test via
  `run`. Coverage gate: `.github/.testcoverage-ocr-service.yml` at
  total 85, like pdf-service.

## Integration

- `.github/services.json`: `{name: ocr-service, image:
  eerp-ocr-service, dockerfile: tools/ocr-service/Dockerfile, paths:
  [tools/ocr-service/**]}` — `test-build.yml` picks it up with no
  workflow edit.
- `compose.yml`: `ocr-service` (env `NATS_URL` + `S3_*` from the
  host `.env`-style config, `expose 8093`, `depends_on nats
  service_healthy`, binary healthcheck, no `container_name` so
  `--scale` works). `compose.prod.yml`: image override only, like
  pdf-service.
- `.github/workflows/test-check.yml`: `ocr-service-test-and-coverage`
  job mirroring pdf-service, output `ocr-service-coverage` (not added
  to `test-build.yml`'s badge outputs; the README badge set is left
  alone).
- `Makefile`: `run-ocr-tests` and `test-ocr` chains, wired into
  `make test` alongside `test-pdf`.
- `docs/adr/ADR-052-ocr-service.md`: decision record in ADR-051
  format, including the deferred storage/indexing/async decisions.

## Non-goals

- Persistence or search indexing of extracted text.
- Async/notify jobs, upload-time auto-extraction, backfill.
- Non-Tesseract engines, handwriting models, confidence scoring
  (tesseract TSV parsing deferred until a consumer needs it).
- Changing pdf-service or the reports pipeline.

## Acceptance

- `go test ./...` in `tools/ocr-service` passes (extractor tests skip
  cleanly without the binaries); coverage gate at 85 in CI.
- `docker compose config` validates; the image builds with
  `tesseract` and `pdftoppm` present.
- Core `go test ./internal/ocr/... ./internal/version/...` passes;
  `POST /api/v1/ocr/extract` forwards to NATS or HTTP and returns
  the worker's JSON; `GET /api/v1/versions` lists `ocr-service`.
