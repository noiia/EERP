# cron-builder

Lints and compiles user cron code (Go) into WebAssembly for EERP's core.
See [ADR-046](../../docs/adr/ADR-046-user-cron-code-wasm.md) for why it exists
and how code crons run.

## Why a separate service

Compiling Go needs the Go toolchain (hundreds of MB). Keeping it here keeps the
core image slim, and a build — untrusted user code going through the compiler —
never runs inside the core process. The service is stateless: core sends the
source, it answers the output and the `.wasm` bytes. Without it, code crons
can't be built and stay `stopped`; everything else in EERP works.

## Contract

`POST /build` with `{"op": "lint" | "build", "source": "<Go>"}` answers
`{"ok": bool, "output": "<messages>", "wasm": "<base64>"}`. `wasm` is present
only on a passing `build`. Messages name `cron.go:<line>:<col>` like the Go
compiler. Failures are replies (HTTP 200, `ok: false`), never HTTP errors; a
malformed body is a 400. `GET /version` and `GET /healthz` as for every service.

HTTP only: a compiled Go `.wasm` (2-10 MB) exceeds NATS's default 1 MB message.

## What it checks

1. Imports: the standard library and `eerp` only; `unsafe`, `syscall`,
   `os/exec`, `plugin`, `net` and `net/*` are refused.
2. `gofmt` formatting.
3. `go vet` (GOOS=wasip1).
4. `go build` for `GOOS=wasip1 GOARCH=wasm`, with an injected `main` that calls
   the user's `func Run(ctx *eerp.Context) error`.

Builds run in a fresh temp dir each, `GOPROXY=off`, `CGO_ENABLED=0`.

## The SDK

[`sdk/eerp`](sdk/eerp/eerp.go) is what cron code imports: `List`, `Get`,
`Create`, `Update`, `Delete`, `Call` and `Log`. Each call crosses into core
through two WASM host functions (`eerp.call`, `eerp.result`) and runs as an
EERP API request with the cron's run-as user's rights.

## Configuration

| Env | Default | |
|---|---|---|
| `LISTEN_ADDR` | `:8091` | |
| `SDK_DIR` | `sdk/eerp` | the SDK module |
| `BUILD_TIMEOUT_SECONDS` | `60` | per request |
| `BUILD_CONCURRENCY` | `2` | builds at once |

Core reaches it through `cron_builder_url` in its config.

## Network

In Docker Compose the builder sits alone with `core-back` on the `cron-build`
network, declared `internal: true`: it has no route out of Docker (builds are
offline, `GOPROXY=off`), and no other container, nor the gateway, can reach it.
Core calls it directly on that network, never through the gateway, and a code
cron's API calls never leave the core process. Host-native dev runs it with
`(cd tools/cron-builder && go run .)` (`cron_builder_url`
`http://127.0.0.1:8091`).

## Pitfalls

- A new SDK capability must go through the EERP API, never around it: the API
  is the authorization boundary.
- Bump the Go version together with `core/go.mod`.
