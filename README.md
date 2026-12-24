# EERP

<!-- Coverage badges are rewritten by CI after a successful test run on a dev → main PR
     (the `coverage-badges` job of .github/workflows/test-build.yml,
     .github/scripts/update-coverage-badges.py) — don't edit them by hand. The other
     badges are static: refresh them by hand when versions or test counts move. -->
<!-- coverage-badges:start -->
[![coverage/core](https://img.shields.io/badge/coverage%2Fcore-82.3%25-brightgreen)](.github/.testcoverage.yml)
[![coverage/pdf-service](https://img.shields.io/badge/coverage%2Fpdf--service-42.4%25-red)](.github/.testcoverage-pdf-service.yml)
[![coverage/front-shell](https://img.shields.io/badge/coverage%2Ffront--shell-88.1%25-brightgreen)](core-front/apps/shell/vitest.config.ts)
[![coverage/front-engine](https://img.shields.io/badge/coverage%2Ffront--engine-90.0%25-brightgreen)](core-front/packages/core-front/vitest.config.ts)
<!-- coverage-badges:end -->
[![tests](https://img.shields.io/badge/tests-2315%20(go%20916%20%2B%20vitest%201399)-blue)](.github/workflows/test-check.yml)
[![go](https://img.shields.io/badge/go-1.27-00ADD8?logo=go&logoColor=white)](core/go.mod)
[![echo](https://img.shields.io/badge/echo-v5.4.0-00ADD8)](https://echo.labstack.com)
[![pnpm](https://img.shields.io/badge/pnpm-12.18.0-F69220?logo=pnpm&logoColor=white)](core-front/package.json)
[![react](https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![mui](https://img.shields.io/badge/mui-9-007FFF?logo=mui&logoColor=white)](https://mui.com)
[![next](https://img.shields.io/badge/next-16-000000?logo=nextdotjs&logoColor=white)](https://nextjs.org)

An open-source, modular, self-hostable ERP. Two independently deployable services share
one repo: a Go backend (**`core/`**, plus business modules under `core/modules/` — each
either compiled in or, eventually, loaded at runtime as WASM) and a Next.js frontend
(**`core-front/`**) that talks to it purely over HTTP as a BFF. An nginx **api-gateway**
fronts both over TLS/HTTP2 in every deployment (dev and prod alike) — see
`core/CLAUDE.md`'s deployment-topology diagram for the full picture.

For the actual architecture — the ORM, the module system, permissions, the frontend's
view engine — read **`core/CLAUDE.md`** and **`core-front/CLAUDE.md`**. This README is a
quickstart and contributor guide only; those two files are the framework reference and
stay current as the design evolves.

EERP also provides an optional authenticated **MCP server**, including project access,
model discovery, business actions, resources and prompts. See the [MCP setup and API guide](docs/mcp.md).
Hosted assistants connect with OAuth, signing in through the ERP's own login:
set `mcp_enabled` and `mcp_oauth_issuer` (your public HTTPS origin), then add
`https://<your host>/api/v1/mcp` as a custom connector in **claude.ai** or
**Claude Desktop** (Settings → Connectors), **ChatGPT** (Settings → Apps &
Connectors) or **Claude Code** (`claude mcp add --transport http …`) and allow it
on EERP's consent page. Step by step: [Connect claude.ai or ChatGPT](docs/mcp.md#connect-claudeai-or-chatgpt)
([ADR-043](docs/adr/ADR-043-mcp-oauth.md)).

---

## 🧰 Requirements

- Go **1.27+**
- Node **22+** and pnpm (via `corepack enable`, pinned to `pnpm@12.18.0` in
  `core-front/package.json`) — only needed for frontend work outside Docker
- Docker + Docker Compose
- Git

---

## 🚀 Getting Started

Clone the repository:

```bash
git clone https://github.com/noiia/EERP.git
```

### Configure secrets and start (one command)

`eerp-config.json` / `eerp-config.docker.json` / `eerp-config.prod.json` carry real
credentials (JWT signing key, DB password, S3 keys) and are **gitignored** — a past
incident committed working defaults for these and they had to be rotated and scrubbed
from tracking (`docs/security/pentest-2026-09-24.md`). The backend refuses to boot on an
empty, default, or previously-known-leaked value (`core/cmd/app/main.go`).

For development, one command does everything:

```bash
make bootstrap   # = infra/bootstrap.sh — safe to re-run; ROTATE=1 regenerates secrets
```

It generates any missing secret into the gitignored `.env` (`POSTGRES_PASSWORD`,
`EERP_MASTER_KEY`, the S3 key pair, `GARAGE_RPC_SECRET`, `EERP_EURO_OFFICE_JWT_SECRET`),
creates `eerp-config.json` and `eerp-config.docker.json` from their `*.example.json`
templates and fills their `master_key` / `db_password` / `s3_*` / `euro_office_*` fields, starts the stack waiting on each service's
healthcheck, and provisions Garage (layout, key, bucket) — no second `docker compose up`.

### Production (one command, on the server)

`make bootstrap-prod` runs on the production server, in a checkout of this repository. It
never shares dev secrets: it generates the server's own into `.env`, writes
`eerp-config.prod.json`, runs the CI-built images and sets up HTTPS. It first checks that
every tool and file it needs is there (listing anything missing), and is safe to re-run.

**Requirements:** Docker Engine with the Compose v2 plugin, `ripgrep` (`rg`), and
`docker login ghcr.io` if the images are private.

**Pick how HTTPS is handled** (`CERT_MODE`):

```bash
# 1. EERP gets its own Let's Encrypt certificate — the domain points at this server,
#    ports 80 and 443 reachable from the internet; renewal is added to your crontab.
ERP_HOST=erp.example.com ACME_EMAIL=ops@example.com make bootstrap-prod

# 2. A reverse proxy in front holds the certificate (Caddy, Traefik, nginx…) and forwards
#    to the gateway over HTTPS (self-signed: turn upstream verification off).
CERT_MODE=proxy ERP_HOST=erp.example.com TRUSTED_PROXIES=127.0.0.1 \
  GATEWAY_HTTPS_PORT=8081 GATEWAY_HTTP_PORT=8080 make bootstrap-prod
```

| Setting | Required | Meaning |
|---|---|---|
| `ERP_HOST` | yes | the ERP's domain |
| `ACME_EMAIL` | Let's Encrypt | contact for certificate expiry warnings |
| `TRUSTED_PROXIES` | proxy mode | the proxy's IP(s)/CIDR(s) as EERP sees them (`127.0.0.1` same host, `172.16.0.0/12` proxy in Docker), so visitors' real IPs are used |
| `GATEWAY_HTTPS_PORT` / `GATEWAY_HTTP_PORT` | no (443/80) | move the gateway off a same-host proxy's ports; only the HTTPS one must be reachable by the proxy |
| `SITE_HOST` | no | the public website's own domain |
| `EERP_IMAGE_TAG` | no (`latest`) | the CI build to run, e.g. `0.105.0` |
| `SMTP_HOST`, `SMTP_*` | no | outgoing email relay |
| `MCP_ENABLED` | no (`false`) | `true` turns on the [MCP server](docs/mcp.md) and its OAuth (issuer `https://<ERP_HOST>`) |

Settings come from the environment, else the `.env` of a previous run, else a prompt, and
are saved — a re-run needs no arguments. First sign-in: `admin@eerp.local` / `admin`
(a password change is forced).

**Day to day:** `EERP_IMAGE_TAG=<build> make bootstrap-prod` upgrades or rolls back,
`PULL=1 make bootstrap-prod` refreshes `latest` (never re-pulled silently),
`ROTATE=1` regenerates the secrets. Behind a proxy, forward to the gateway's **HTTPS** port
(its plain-HTTP port only redirects, so it loops) and keep WebSocket upgrades on.

**Upgrading an old database:** an extract from `/database/management` or an automated backup of an
older release (v0.108.0 or later) can be brought up to a release in one step, without installing
every release in between, with `tools/eerp-upgrade` — see its [README](tools/eerp-upgrade/README.md).

Every use case, with proxy examples and troubleshooting, is in the developer documentation
([EERP-Documentation-Wiki](https://github.com/noiia/EERP-Documentation-Wiki), *Developer
Guide → Deployment*).

Configs start with `"environment": "development"` — `"production"` disables demo-data
seeding and forces the seeded default admin (`admin@eerp.local`) to change its password
before it can do anything else.

### Run it

```bash
make run              # docker (db, garage, nats, redis, pdf-service, api-gateway) + backend + frontend, dev mode
make rebuild-and-run   # clean WASM module builds, rebuild, then run
make run-back-tests    # brings the docker stack up, then `go test` against it
make bootstrap-prod     # production: CI images, HTTPS, renewal (see Production above)
```

The gateway serves the app at `https://localhost` (self-signed dev cert, provisioned
automatically). `make run` also starts the frontend's own dev server directly (not
through Docker) for fast iteration — see the Makefile for exactly what each target does;
it's short enough to read end to end.

Format and lint the backend before sending a change:

```bash
gofmt -w .
cd core && golangci-lint run ./...
```

---

## 📁 Project Structure

```
.
├── core/                    # Go backend service
│   ├── cmd/app/main.go      # entry point
│   ├── internal/            # auth, middleware, settings, pictures, reports, cron, ...
│   ├── orm/                 # the generic CRUD/permission/migration engine modules build on
│   ├── modules/              # business modules (crm, contact, sale, warehouse, propertymanagement, ...)
│   ├── configs/, schema/, scripts/, pkg/
│   └── Dockerfile
├── core-front/               # Next.js frontend service (its own process/Dockerfile)
│   ├── apps/shell/           # the App Router host app
│   └── packages/core-front/  # @eerp/core-front — the reusable view engine
├── tools/
│   ├── eerp-init-module/     # scaffolds a new module: go run ./tools/eerp-init-module -p core/modules/<name> -t go|wasm
│   └── pdf-service/          # standalone Chromium-backed PDF renderer
├── infra/
│   ├── nginx/                 # api-gateway config + dev TLS cert generation
│   └── garage/                # S3-compatible object storage config (pictures/attachments/reports)
├── docs/
│   ├── adr/                   # architecture decision records
│   ├── roadmaps/              # in-progress feature design docs
│   └── security/              # audits and their remediation follow-ups
├── compose.yml                # dev stack: db, garage, nats, redis (optional cache), pdf-service, api-gateway, core-back, core-front
├── compose.prod.yml           # overlay: pulls ghcr.io images, tighter network exposure — see its own header comment
├── eerp-config*.example.json  # committed templates — copy, don't edit in place
├── eerp-config*.json          # your real, gitignored configs
├── .env                       # gitignored — POSTGRES_PASSWORD only
└── Makefile
```

### Rules

`cmd/` contains only main packages.

`internal/` is preferred for business logic.

Avoid circular dependencies.

Keep packages small and focused.

A module lives under `core/modules/<name>/` (Go source either way — `module.json`'s
`type` decides whether it compiles into the binary or loads as WASM) and, if it has a
frontend, `core-front/apps/shell`-visible views under its own `views/` folder, declared
in the same `module.json`. Scaffold one with `go run ./tools/eerp-init-module`.

---

## 🧠 Go Code Style Guidelines

This project follows idiomatic Go conventions:

### Formatting

Always run:
```bash
gofmt -w .
```
No manual formatting.

### Linting

Install golangci-lint
```bash
curl -sSfL https://golangci-lint.run/install.sh | sh -s -- -b $(go env GOPATH)/bin v2.10.1
echo 'export PATH=$PATH:$HOME/go/bin' >> ~/.bashrc
source ~/.bashrc
```

Always run (from `core/`):
```bash
cd core
golangci-lint run ./...
```

### Naming

- Use camelCase for variables and functions.
- Use PascalCase for exported identifiers.
- Keep names short but meaningful.

Avoid stuttering:

`❌ user.UserService`

`✅ user.Service`

### Error Handling

- Errors are values — handle them explicitly.
- Return errors as the last return value.
- Wrap errors with context when needed:

`return fmt.Errorf("failed to load config: %w", err)`
### Comments

Exported identifiers must have comments.

Comments should start with the name of the thing they describe.
```bash
// Server represents the HTTP server.
type Server struct {}
```
### Interfaces

Define interfaces where they are used, not where they are implemented.

Prefer small interfaces and Bento box style.

### Testing

Tests live in `*_test.go` files.

Table-driven tests are preferred.

Use `t.Helper()` for helpers.

Avoid testing implementation details.

---
## 🧪 Testing Conventions

Test names should be descriptive:
```bash
func TestUserService_CreateUser(t *testing.T)
```
Use subtests:
```bash
t.Run("invalid email", func(t *testing.T) {})
```

Run the backend suite with `make run-back-tests` (brings the docker stack up first, then
runs `go test` against it — pass `BACKTESTPATH=./orm/...` or `ARGS="-v -run TestFoo"` to
narrow it down). Frontend tests run via `pnpm test` inside `core-front/`.

---
## 🐛 Issues Guidelines

⚠️ Before opening an issue:
- Search existing issues.
- Use the appropriate issue template.
- Provide clear reproduction steps.
- Attach logs, screenshots, or code snippets when relevant.

Issue titles should be:
- Short
- Actionable
- Descriptive

Templates are enabled depending on your necessity (feature, improvement, bug), when you create a new issue, begin by typing `/template` in the description and select the one that fits bests for your situation.

Please contact the team if you need a custom template.

```bash
<type>(optional scope): <description>
```
Examples:

`bug(config): panic when config file is missing`

`feat(security): add JWT authentication`

`docs(installation): clarify installation steps`

---
## 🧾 Commit Message Convention

This project uses Conventional Commits (GitHub-friendly).

### Format
```bash
<type>(optional scope): <description>
```
### Types
```bash
feat – new feature
```
```bash
fix – bug fix
```
```bash
docs – documentation only
```
```bash
style – formatting, no logic change
```
```bash
refactor – code change without feature/fix
```
```bash
test – tests only
```
```bash
chore – tooling, CI, deps, etc
```
### Examples
```bash
feat(auth): add JWT token validation
fix(config): handle missing config file
docs(readme): update setup instructions
refactor(user): simplify repository interface
```
### Rules:
- Use present tense
- No capital letter at the beginning
- No trailing period
- Keep it under ~72 characters
---
## 🤝 Contributing

### Fork the repository

Create a feature branch:
```bash
git checkout -b feat/my-feature
```
Commit using the convention above

Open a Pull Request

## 📄 License

This project is licensed under the GNU AGPL v3.

## Contributions

By contributing to this project, you agree to the terms of the
Contributor License Agreement (CLA) available in the CLA.md file.

In short:
- You allow the project owner to reuse your contributions freely
- Your contributions may be relicensed, including into proprietary software
