# ADR-046: User cron code, compiled to WASM and run in a sandbox

Status: accepted · 2026-12-06 · supersedes part of [ADR-016](ADR-016-cron-scheduler.md)
(recurrence, run claiming) · design:
[2026-12-06 cron WASM code](../superpowers/specs/2026-12-06-cron-wasm-code-design.md)

## Context

Until now a cron could only run a Go **action** compiled into the core
(`internal/cron.Register`). Adding behavior meant a code change, a release and a
deploy. Users want to write their own scheduled jobs from the ERP (Settings →
Developer → Crons): code they type in a form, that runs on a schedule as a chosen
user, without being able to harm the server or reach data that user can't.

## Approaches considered

1. **Go source compiled to a WASI module, run in Wasmtime, reaching EERP only
   through its API (picked).** The same language as the rest of EERP, one artifact per
   cron, and a sandbox the core already embeds (Wasmtime runs WASM modules today).
2. TypeScript run by a JavaScript engine (or Node with its own `node_modules`). A
   second runtime to secure and ship, dependency installs per cron, heavier per run.
3. Built-in actions only (status quo). No user code at all.

Built-in actions stay: a cron is either `kind = action` (compiled-in Go, as before)
or `kind = code`.

## Decision

- **Building is a separate service** (`tools/cron-builder`, HTTP, optional). It holds
  the Go toolchain and the `eerp` SDK, checks the source (allowed imports only, gofmt,
  go vet) and compiles it with `GOOS=wasip1`. The core never runs a compiler; without
  `cron_builder_url` Lint/Build answer 503 and code crons stay `stopped`.
  In Compose it shares only the internal `cron-build` network with `core-back`: no
  internet egress, unreachable from the gateway and every other service.
- **The compiled module is stored in the database** (`cron_build`, one row per cron,
  excluded from the generic API) with the source hash it was built from.
- **Running** (`internal/cron.Runner`): a fresh Wasmtime store per run with WASI but no
  preopened directories, no environment and no arguments; stdout/stderr go to the run
  log. Memory is capped by the store limiter, time by epoch interruption, API calls by a
  counter — all three from the workspace setting `cron.limits` (Settings → Developer →
  Crons, with hard ceilings in code so a workspace can't starve a shared server).
- **The only way out of the sandbox is the EERP API.** Two host functions (`eerp.call`,
  `eerp.result`) take a JSON request (method, `/api/v1/...` path, query, body) and
  serve it in-process through the API router (`mcpbridge.Bridge.CallAs`), with a
  short-lived access token minted for the cron's run-as user. Every rule the API
  enforces applies: permissions, tenant, field groups, row scope, active modules. Only
  the operations MCP admits are reachable (no auth, public, webhooks, database
  management, dev seed, MCP).
- **Status rules**: statuses are `deactivated | active | stopped | archived`. A code
  cron is `active` only with a successful build of its current code; editing the code
  marks the build `stale` and stops the cron; a failed build stops it; a successful
  build turns `stopped` into `active`. An action cron whose action disappeared is
  stopped. Writing code (or changing a code cron's run-as user) needs the new
  permission `cron:code:write`, held by the seeded `cron_developer` role.
- **Recurrence and claiming** (both kinds): an optional 5-field `schedule` with a
  `timezone`. The scheduler claims due crons with `SELECT … FOR UPDATE SKIP LOCKED` and
  moves `execution_date` to the next occurrence (or clears it for a one-shot) before
  running, so two core processes never run one occurrence and missed occurrences
  collapse into one run. At most `cron_max_concurrent` (default 4) run at once per
  process.
- **Routes**: `POST /api/v1/cron/:id/lint|build|execute` and an overridden
  `DELETE /api/v1/cron/:id` (also drops the build). Execute now answers 202 with the
  history row id; the outcome lands in the history, the `cron` activity and, on
  failure, the cron's chatter.

## Writing a code cron

```go
package main

import "eerp"

func Run(ctx *eerp.Context) error {
	leads, err := ctx.List("crm", eerp.Query{"page_size": "100"})
	if err != nil {
		return err
	}
	for _, l := range leads.Data {
		ctx.Log("lead %v", l["name"])
	}
	return nil
}
```

`List`, `Get`, `Create`, `Update`, `Delete` and `Call(method, path, query, body)` reach
any admitted API operation; `Log` and `fmt.Println` write the run log. Lint shows
errors per line in the editor; Build makes the cron runnable; Execute now runs it once.

## Consequences

- The builder image carries a Go toolchain (~1 GB); it is the one heavy piece and is
  optional.
- A compiled module is a few MB per cron, kept in Postgres and in extracts/backups.
- A run's rights are exactly its run-as user's API rights — choosing the run-as user is
  why writing code needs its own permission.
- Pitfalls: never run a `stale` build (the scheduler runs only the stored build of an
  active cron, and the status rules keep stale ones stopped); a new SDK capability must
  be an API operation, never a new host function reaching core internals; the runner's
  memory error is read from Go's "out of memory" message, so a non-Go module hitting
  the cap reports a plain trap.
