# Dependency review — major updates

Why this page exists: EERP's Go modules (`core/`, `tools/*`) and pnpm workspace
(`core-front/`) were bumped by hand, so major versions drifted unnoticed (#107). This page
records each available major update, what it breaks, and whether it was taken. Majors come
through this review because they need code changes and a decision. No Dependabot or
Renovate yet: their pull requests carry no CLA section, so the CLA check would fail them
until it exempts bot authors.

## Continuous check

`.github/workflows/deps-check.yml` runs every Monday, on demand, and on pull requests that
touch a `go.mod`, `go.sum`, `package.json` or the lockfile. It runs beside the test
workflow, never gates an image build, and must stay out of the required checks.

- **outdated** writes every dependency with a newer version to the run summary (Go:
  direct dependencies, same major; JS: `pnpm outdated -r`). It never fails.
- **security** fails when Go code reaches a known vulnerability (`govulncheck`, which
  only reports what the code actually calls) or a JS package has a critical advisory
  (`pnpm audit --audit-level critical`). A red run means an upgrade that can't wait for
  the next review.

A vulnerable transitive JS package whose fix stays in the same major is pinned in
`core-front/pnpm-workspace.yaml`'s `overrides` (today `cross-spawn` via eslint and
`dompurify` via jspdf). Drop an entry once its parent ships the fixed version.

## How to refresh it

```bash
# Go: `-u` shows only same-major updates; a new major is a new module path (/vN+1),
# so probe the proxy for each direct dependency's next major.
(cd core && go list -m -u -f '{{if and (not .Indirect) .Update}}{{.Path}} {{.Version}} -> {{.Update.Version}}{{end}}' all)
curl -s https://proxy.golang.org/github.com/jackc/pgx/v6/@latest   # 404 = no v6 yet

# pnpm: every package whose latest major differs from the installed one.
(cd core-front && npx -y pnpm@12.18.0 outdated -r)
```

## Review of 2026-12-12

| Package | Current → latest | Breaking changes | Decision |
|---|---|---|---|
| `@testing-library/jest-dom` (shell, engine) | 7.0.1 → 8.0.0 | Drops Vitest < 5 | **Upgraded**: both packages already run Vitest 5.1 |
| `@xyflow/react` (shell, engine) | 12.12.1 → 13.1.0 | `useStore` split into per-slice stores without equality functions, `useStoreApi` renamed, change types renamed and `applyNodeChanges`/`applyEdgeChanges` removed, `colorMode` removed, unitless `fitViewOptions.padding` now pixels, `elevateEdgesOnSelect` defaults to true ([migration guide](https://reactflow.dev/learn/troubleshooting/migrate-to-v13)) | **Deferred**: it touches every diagram view (WBS, PERT, OBS, PBS, the website workflow map) and their tests; it needs its own change with a visual check of each canvas |
| `github.com/bytecodealliance/wasmtime-go` (core, eerp-upgrade) | v50 → v51 | Wasmtime 51 changes Rust/C APIs EERP doesn't call (`MemoryType::new` returns a `Result`, `LinearMemory`); no Go binding notes are published | **Upgraded**: a module-path change only, verified by the WASM module and cron runner tests and `make test-upgrade` |
| `github.com/go-jose/go-jose` | v4 → v5 | Only a pre-release pseudo-version exists | **Deferred** until v5.0.0 is tagged |

Every other direct dependency is on its latest major. Same-major updates available
(echo v5.5.0, x/crypto, x/net, chromedp/cdproto) were taken with it.

## Pitfalls

- `minimatch` (via eslint) has two moderate advisories whose fix is a new major. They stay
  until eslint moves; the security job's critical threshold doesn't fail on them.

- A major bump of anything Postgres-facing (pgx) or of the boot sequence must also pass
  `make test-upgrade` (see `tools/eerp-upgrade/README.md`).
- `go list -m -u all` never reports a new major: check the proxy as above.
