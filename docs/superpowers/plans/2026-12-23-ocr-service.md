# OCR Microservice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a standalone `tools/ocr-service` (Tesseract, NATS queue `ocr-workers` + HTTP fallback) that extracts text from S3-stored images/PDFs, wire it into CI/compose/version reporting, and expose a staff `POST /api/v1/ocr/extract` trigger in core.

**Architecture:** `tools/ocr-service` mirrors `tools/pdf-service`: a transport layer (`main.go` HTTP + `natsworker.go` NATS) over an `extractor.Extractor` interface and a minimal S3 `Get` store; the worker fetches the object itself from its own `S3_*` env. Core gains `internal/ocr` (NATS/HTTP client + Echo handler) mounted only when configured, plus a version probe registration. No persistence of extracted text in v1.

**Tech Stack:** Go 1.27.5 (`export PATH=/home/diskmth/.local/go-1.27.5/bin:$PATH`), minio-go/v7, nats.go v1.56.0, tesseract-ocr + poppler-utils (`pdftoppm`) in the runtime image.

**Spec:** `docs/superpowers/specs/2026-12-23-ocr-service-design.md`

## Global Constraints

- Wire contract, duplicated by hand on both sides: subject `ocr.extract`, queue `ocr-workers`, version subject `eerp.version.ocr-service`, error header `X-Extract-Error`. Request JSON `{object_key, bucket?, language?, mime?}`; success JSON `{text, language, pages}`.
- Defaults: `LISTEN_ADDR :8093`, `OCR_LANGUAGES fra+eng`, `MAX_PAGES 20`, `MAX_INPUT_BYTES 33554432` (32 MiB), `DPI 300`. `NATS_URL` unset = HTTP only.
- Never put S3 credentials in a NATS message or HTTP body; the worker uses its own env.
- HTTP `POST /extract`: 400 malformed/missing `object_key`, 413 over size cap, 502 extraction failure, 504 on deadline. NATS: success = JSON body, failure = header only.
- Core mount only when `nats_url` set or `ocr_service_url` non-empty; NATS wins when both. Route derives `ocr:extract:write` (group `/api/v1/ocr`, `jwtMw` + `permMw`).
- Coverage gate `.github/.testcoverage-ocr-service.yml`: total 85.
- Branch `feat/ocr-service` only. One commit per task, conventional subject, English. Extractor tests skip (not fail) when `tesseract`/`pdftoppm` are absent.

## Review Focus

- A PDF with more than `MAX_PAGES` pages is truncated to the cap and `pages` reports the count actually OCRed, not the document's total.
- A request with an empty `object_key` is rejected before any S3 or binary call, on both transports.
- `POST /extract` with a non-PDF, non-image MIME still attempts OCR as an image (tesseract decides) rather than 400ing on MIME alone; only missing/oversized input is rejected up front.
- The NATS worker answers exactly once per request, including on fetch errors (header, not silence).

---

### Task 1: Extractor + S3 store (the engine, transport-free)

**Files:**
- Create: `tools/ocr-service/go.mod`, `tools/ocr-service/go.sum` (via `go mod init ocr-service` + `go mod tidy`)
- Create: `tools/ocr-service/extractor/extractor.go`, `tools/ocr-service/extractor/extractor_test.go`
- Create: `tools/ocr-service/store/store.go`, `tools/ocr-service/store/store_test.go`

**Interfaces:**
- Produces (extractor):
  - `type ExtractRequest struct { Data []byte; Mime string; Language string; MaxPages int; DPI int; MaxInputBytes int64 }`
  - `type ExtractResult struct { Text string `json:"text"`; Language string `json:"language"`; Pages int `json:"pages"` }`
  - `type Extractor interface { Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error) }`
  - `type TesseractExtractor struct{ Binaries struct{ Tesseract, PDFToPPM string } }` with `func NewTesseractExtractor(tesseractBin, pdftoppmBin string) *TesseractExtractor`. Image path: write `Data` to a temp file, run `tesseract <file> stdout -l <lang> --psm 6`, trim trailing whitespace. PDF path (`Mime == "application/pdf"`): run `pdftoppm -png -r <DPI> -f 1 -l <MaxPages> <file> <prefix>` in a temp dir, OCR each generated PNG in sorted order, join pages with `"\f"`, set `Pages` to the number OCRed. Over `MaxInputBytes` returns an error wrapping sentinel `ErrTooLarge`. Missing binaries surface as a wrapped `exec` error (no pre-flight check).
- Produces (store):
  - `type Store interface { Get(ctx context.Context, bucket, key string) ([]byte, string, error) }` (returns bytes + content type).
  - `type Config struct { Endpoint, Region, Bucket, AccessKey, SecretKey string }`
  - `func NewS3Store(cfg Config) (Store, error)` using minio-go/v7 static V4 credentials (endpoint scheme decides Secure), mirroring `core/internal/pictures/storage.go`. `bucket` argument falls back to `cfg.Bucket` when empty.

- [ ] **Step 1: Write the failing extractor tests**

Tests: image path with a fake `tesseract` script (a shell script on `PATH`-independent temp path that echoes `hello world`) passed via `NewTesseractExtractor`; PDF path with fake `pdftoppm` (script writing `<prefix>-1.png` and `<prefix>-2.png`) + fake `tesseract` echoing the input file's basename; oversized input returns `ErrTooLarge`; real-binary tests guarded by `exec.LookPath` skip. All tests use `t.TempDir()` and write the fake scripts with mode 0755.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd tools/ocr-service && go test ./extractor/... ./store/... -v`
Expected: FAIL (packages do not exist / undefined).

- [ ] **Step 3: Implement extractor and store**

Use `os/exec.CommandContext`, a per-call `t.TempDir()`, and `io.ReadAll` caps. Keep `extractImage` and `extractPDF` as unexported helpers. Store: `client.GetObject` + `StatObject` for content type, read fully.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd tools/ocr-service && go test ./extractor/... ./store/... -count=1 -v`
Expected: PASS (real-binary tests skip without tesseract; fake-binary tests pass).

- [ ] **Step 5: Commit**

```bash
git add tools/ocr-service/go.mod tools/ocr-service/go.sum tools/ocr-service/extractor tools/ocr-service/store
git commit -m "feat(ocr-service): tesseract extractor and S3 object store"
```

---

### Task 2: HTTP + NATS transports, boot, Dockerfile

**Files:**
- Create: `tools/ocr-service/main.go`, `tools/ocr-service/main_test.go`, `tools/ocr-service/natsworker.go`, `tools/ocr-service/natsworker_test.go`, `tools/ocr-service/Dockerfile`, `tools/ocr-service/run_test.go`

**Interfaces:**
- Consumes: Task 1 `extractor.Extractor`, `store.Store`, `NewS3Store`.
- Produces: `var version = "dev"`; `func run(ctx context.Context, args []string, getenv func(string) string) error`; `func newMux(e extractor.Extractor, st store.Store, cfg extractor.Config-from-env) http.Handler` (name the config param `extractConfig`); `type extractRequestBody struct { ObjectKey string `json:"object_key"`; Bucket string `json:"bucket,omitempty"`; Language string `json:"language,omitempty"`; Mime string `json:"mime,omitempty"` }`; `const extractSubject = "ocr.extract"`, `workerQueueGroup = "ocr-workers"`, `versionSubject = "eerp.version.ocr-service"`, `errorHeader = "X-Extract-Error"`; `func runNATSWorker(nc *nats.Conn, e extractor.Extractor, st store.Store, cfg ...) (*nats.Subscription, error)`; `func answerVersion(nc *nats.Conn) (*nats.Subscription, error)`.
- Env in `run`: `LISTEN_ADDR` (default `:8093`), `NATS_URL`, `OCR_LANGUAGES` (default `fra+eng`), `MAX_PAGES` (default 20), `MAX_INPUT_BYTES` (default 33554432), `DPI` (default 300), `TESSERACT_BIN`/`PDFTOPPM_BIN` (defaults `tesseract`/`pdftoppm`), `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`. `-healthcheck` probes `GET /healthz` on `LISTEN_ADDR` like pdf-service. NATS worker only subscribes when `NATS_URL != ""`; the HTTP server always runs. Handler flow: decode body, require `object_key`, fetch via store (empty `bucket` falls back to env bucket), enforce size cap, call extractor, encode `ExtractResult`. NATS handler: same flow, reply JSON or `respondError` with the header.

- [ ] **Step 1: Write failing tests first** (fake extractor + fake store, embedded NATS via `github.com/nats-io/nats-server/v2/test` — copy the `startEmbeddedNATS`/`connect` helpers from `tools/pdf-service/natsworker_test.go`, adapted to module `ocr-service`)

Tests: `TestHealthz`, `TestVersion`, `TestExtract_Success`, `TestExtract_MissingObjectKey` (400), `TestExtract_MalformedBody` (400), `TestExtract_ExtractorError` (502), `TestExtract_TooLarge` (413, fake store returns oversized bytes), `TestExtract_Deadline` (504), `TestNATSWorker_ExtractsAndRepliesJSON`, `TestNATSWorker_RespondsWithAnErrorHeaderOnFailure`, `TestNATSWorker_RejectsAMissingObjectKey`, `TestNATSWorker_QueueGroupLoadBalances` (two workers, 20 requests, both used), `TestAnswerVersion_RepliesWithTheBuildVersion`, plus `TestRun_HealthcheckFlag` / boot smoke in `run_test.go` mirroring pdf-service's `run_test.go` (serve until ctx cancel, skip if binaries missing only for the NATS path; HTTP-only boot must not require tesseract).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd tools/ocr-service && go test ./... -v`
Expected: FAIL (no `main` package yet).

- [ ] **Step 3: Implement `main.go`, `natsworker.go`, `Dockerfile`**

Dockerfile mirrors `tools/pdf-service/Dockerfile`: `golang:1.27.5` builder with `ARG EERP_VERSION=dev` and `-ldflags "-s -w -X main.version=${EERP_VERSION}"`, runtime `debian:trixie-slim` installing `tesseract-ocr`, `tesseract-ocr-fra`, `poppler-utils`, `ca-certificates`, `EXPOSE 8093`, `HEALTHCHECK CMD ["/app/ocr-service", "-healthcheck"]`, `ENTRYPOINT ["./ocr-service"]`.

- [ ] **Step 4: Run tests and build**

Run: `cd tools/ocr-service && go test ./... -count=1 && go build -o /tmp/ocr-service . && /tmp/ocr-service -healthcheck || true`
Expected: tests PASS. The healthcheck without a server fails — that is expected; instead verify the binary starts and serves `/healthz` with a short background run if convenient, and record it. `docker build -f tools/ocr-service/Dockerfile -t eerp-ocr-service:test .` must succeed (CI will also build it); if Docker is unavailable locally, record that explicitly.

- [ ] **Step 5: Commit**

```bash
git add tools/ocr-service
git commit -m "feat(ocr-service): HTTP and NATS transports with Docker image"
```

---

### Task 3: Core trigger — `internal/ocr` client + route + version probe

**Files:**
- Create: `core/internal/ocr/client.go`, `core/internal/ocr/handler.go`, `core/internal/ocr/client_test.go`, `core/internal/ocr/handler_test.go`
- Modify: `core/internal/types/config.go` (add `OCRServiceURL`), `eerp-config.example.json`, `eerp-config.docker.example.json`, `eerp-config.prod.example.json`
- Modify: `core/internal/app/app.go` (version registration + mount guarded by `nc != nil || configContent.OCRServiceURL != ""`)
- Modify: `core/internal/mcpbridge/bridge.go` (add `"ocr"` to the admitted roots list)

**Interfaces:**
- Produces: `type Client interface { Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error) }` with `ExtractRequest{ObjectKey, Bucket, Language, Mime string}`, `ExtractResult{Text, Language string; Pages int}` (JSON tags as in the wire contract); `func NewNATSClient(nc *nats.Conn, timeout time.Duration) Client` (subject `ocr.extract`, header `X-Extract-Error`, 60s default used by the caller); `func NewHTTPClient(baseURL string, client *http.Client) Client` (`POST <base>/extract`); `type Handler struct{ client Client }`, `func NewHandler(c Client) *Handler`, `func (h *Handler) Extract(c echo.Context) error` — binds `extractRequestBody` (same JSON as the wire), requires `object_key`, returns the `ExtractResult` as JSON; errors map to 400 (bind/missing) and 502 (client error), deadline to 504.
- Mount in `app.go` next to the reports mount: `ocrGroup := srv.Echo().Group("/api/v1/ocr", jwtMw, permMw); ocrGroup.POST("/extract", ocr.NewHandler(ocrClient).Extract)`, constructing the client NATS-first (`nc != nil`) else HTTP. Version registration in the existing `versions` switch: when `nc != nil`, register `ocr-service` with `version.NATSProbe(nc, "ocr-service")` alongside pdf-service; when only `OCRServiceURL` is set, register with `version.HTTPProbe`. Do not register when neither is configured.

- [ ] **Step 1: Write failing tests**

Client tests: fake `*nats.Conn` is hard — test the NATS client against an embedded NATS server (`nats-server/v2/test`, already a dependency of `core/go.mod` via pdf-service? Verify; if absent, add `github.com/nats-io/nats-server/v2 v2.15.3` test-only) with a stub subscription replying JSON or an error header; HTTP client against `httptest.Server`. Handler tests with `echo.New()` and a stub `Client`: success JSON, missing `object_key` 400, client error 502.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./internal/ocr/... -v`
Expected: FAIL (package missing).

- [ ] **Step 3: Implement client, handler, config, mount**

Follow `core/internal/reports/nats_renderer.go` + `renderer.go` shapes. Add `OCRServiceURL string `json:"ocr_service_url" needed:"false"`` with a comment mirroring `PDFServiceURL`'s. Config examples: `"ocr_service_url": ""` in the local example, and `"ocr_service_url": "http://ocr-service:8093"` is NOT added to docker/prod examples (NATS is the docker path, like `pdf_service_url`); leave docker/prod untouched except where a grep shows a `pdf_service_url` entry — record the choice in the report.

- [ ] **Step 4: Run tests**

Run: `cd core && go test ./internal/ocr/... ./internal/version/... -count=1 && go build ./...`
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
git add core/internal/ocr core/internal/types/config.go eerp-config.example.json core/internal/app/app.go core/internal/mcpbridge/bridge.go
git commit -m "feat(ocr): core trigger and version probe for ocr-service"
```

---

### Task 4: CI, compose, Makefile, ADR-052

**Files:**
- Modify: `.github/services.json` (append ocr-service entry)
- Create: `.github/.testcoverage-ocr-service.yml` (copy of the pdf-service one, `profile: tools/ocr-service/cover.out`)
- Modify: `.github/workflows/test-check.yml` (new `ocr-service-test-and-coverage` job mirroring `pdf-service-test-and-coverage`, `go-version-file: tools/ocr-service/go.mod`)
- Modify: `compose.yml` (service `ocr-service` mirroring `pdf-service`, `expose 8093`, env `NATS_URL` + `S3_*` from `.env`-style vars, `depends_on nats: service_healthy`, healthcheck `["CMD", "/app/ocr-service", "-healthcheck"]`, no `container_name`)
- Modify: `compose.prod.yml` (image override `ghcr.io/noiia/eerp-ocr-service:latest` mirroring pdf-service)
- Modify: `Makefile` (`.PHONY` + `run-ocr-tests`, `test-ocr` chain, add `test-ocr` to the `make test` parallel invocation; mirror `run-pdf-tests`/`test-pdf` exactly)
- Create: `docs/adr/ADR-052-ocr-service.md`

**Interfaces:** Consumes Task 2 service. Produces: CI gate at 85% total for `tools/ocr-service`; ADR in ADR-051 format (`# ADR-052: …`, `## Status` Accepted, `## Context`, `## Decision`, `## Consequences`) recording: standalone service like pdf-service, `ocr.extract`/`ocr-workers`, worker-side S3 fetch, synchronous core trigger, and the deferred decisions (persistence/indexing, async notify, auto-extraction).

- [ ] **Step 1: Make the edits** exactly as described; check `compose.prod.yml`'s pdf-service override block first and mirror it (do not invent a different image naming).
- [ ] **Step 2: Verify**

Run:
```bash
python3 -c "import json; json.load(open('.github/services.json')); print('services.json ok')"
python3 -c "import yaml; [yaml.safe_load(open(f)) for f in ['.github/workflows/test-check.yml']]; print('yaml ok')" || pip install --quiet pyyaml && python3 -c "import yaml; yaml.safe_load(open('.github/workflows/test-check.yml')); print('yaml ok')"
docker compose config -q && echo "compose ok"
cd tools/ocr-service && go test ./... -count=1
```
Expected: all ok. `docker compose config` may require `.env` values (`POSTGRES_PASSWORD` etc.); if it fails only on missing env, set dummy values for the check (`POSTGRES_PASSWORD=x GARAGE_RPC_SECRET=x docker compose config -q`) and record that.

- [ ] **Step 3: Commit**

```bash
git add .github/services.json .github/.testcoverage-ocr-service.yml .github/workflows/test-check.yml compose.yml compose.prod.yml Makefile docs/adr/ADR-052-ocr-service.md
git commit -m "feat(ocr-service): CI, compose and ADR-052"
```

---

### Task 5: Final verification

- [ ] **Step 1: Full local verification**

Run:
```bash
cd tools/ocr-service && go test ./... -count=1
cd ../../core && go test ./internal/ocr/... ./internal/version/... -count=1 && go vet ./internal/ocr/...
cd ../.. && git diff --stat origin/dev...HEAD && git log --oneline origin/dev..HEAD
```
Expected: green; diff touches only the paths listed in Tasks 1-4 plus the spec/plan.

- [ ] **Step 2: Note unverified items honestly in the report** (docker image build if not run, real tesseract/PDF rasterization if binaries absent locally, CI coverage floor).
