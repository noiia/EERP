# eerp-upgrade

Upgrades a database extracted from an old EERP release (v0.108.0 or later) to a
newer release **in one step**, without installing every release in between.

## Why

An old extract goes in, an upgraded copy
comes out, and the live database is never touched. The upgrade runs the core's
own boot migration (`module.Registry.Boot`, cumulative by design), never a copy
of it, so the tool cannot drift from the schema code. Every run then proves its
result by comparing the upgraded schema with a freshly provisioned one.

## Usage

```bash
make build-upgrade   # -> bin/eerp-upgrade, stamped with the git tag (`dev` when untagged)

bin/eerp-upgrade -config eerp-config.json -in old.zip -out new.zip            # to this build's version
bin/eerp-upgrade -config eerp-config.json -in old.zip -out new.zip -to v0.150.0
```

| Flag | Meaning |
|---|---|
| `-config` | Config whose database server is used as scratch space (the named database is never written) |
| `-in` / `-out` | The `/database/management` extract (or automated backup) zip, and the upgraded zip |
| `-to` | Target release. Default: the tool's own version |
| `-force` | Overwrite an existing `-out` |
| `-debug` | Debug logging |

The output restores through `/database/management` like any extract.

### In Docker (servers)

The tool has its own image, `ghcr.io/noiia/eerp-upgrade` (CI builds it like the
other services, tagged with the release it upgrades **to**), and its own compose
file, separate from the ERP's: the tool plus a scratch PostGIS server on an
internal network. Nothing needs installing on the host, and the ERP's database and
containers are never involved:

```bash
mkdir -p tools/eerp-upgrade/upgrade && cp old.zip tools/eerp-upgrade/upgrade/
docker compose -f tools/eerp-upgrade/compose.yml run --rm eerp-upgrade \
  -in /upgrade/old.zip -out /upgrade/new.zip
docker compose -f tools/eerp-upgrade/compose.yml down -v   # drop the scratch server and its data
```

| Variable | Default | Meaning |
|---|---|---|
| `EERP_UPGRADE_TAG` | `latest` | Image tag = the target release (e.g. `0.150.0`) |
| `UPGRADE_DIR` | `./upgrade` (beside `compose.yml`) | Host folder mounted at `/upgrade` for the zips |

The image's default config (`docker/config.json`) points at the compose's scratch
server; its fixed password is acceptable because that server has no published port
and only holds scratch copies. To use another server instead, mount a config and
pass `-config`, which overrides the default. `docker compose … build eerp-upgrade`
builds the image from this checkout (version `dev`). Pitfalls: the output is
written by the container's root user (mode `0600`; `sudo chown` it), and `-to` is
not available in the image (it needs `git` and Go): pick the target with
`EERP_UPGRADE_TAG` instead.

```mermaid
flowchart LR
    In[old.zip] --> R[restore dump.dump into<br/>eerp_upgrade_tmp_&lt;rand&gt;]
    R --> P[boot migration<br/>pre steps, Provision, post steps]
    P --> V[provision an empty<br/>eerp_upgrade_ref_&lt;rand&gt;, diff catalogs]
    V -->|differences| Fail[report + exit 1, no output]
    V -->|identical| D[pg_dump upgraded db]
    D --> Out[new.zip: new dump.dump + version.json,<br/>manifest.json and s3/* copied as-is]
    Out --> Drop[drop both temporary databases]
```

`-to <tag>` runs *that release's* boot instead of the compiled-in one: the tool
checks the tag out in a git worktree, builds its `core/cmd/app`, and starts it on
the temporary database (integrations emptied, `production` environment) until
`/health` answers, which happens after the migration. The verification reference
is provisioned by the same binary, so it compares against that release's fresh
schema. Unlike the in-process path, `-to` runs the release's full startup before
stopping it, so its background jobs start briefly (quote expiry, search index build,
rates fetch); harmless, a normal boot does the same. A `-to` equal to the tool's own
version takes the in-process path.

Forward only: an input recorded as newer than the target, or a target older than
v0.108.0, is refused.

## Requirements

- A reachable Postgres with PostGIS (the dev stack's: `docker compose up -d --wait db`).
- `pg_dump` / `pg_restore` 18 on `PATH`, same as `/database/management`.
- For `-to`: `git` and the Go toolchain (cgo, wasmtime); run the CLI from inside the EERP checkout.

The tool checks these before touching anything and explains what is wrong.

### Running it on the host against a Docker database

The tool runs **outside** Docker, so a config copied from a container
(`eerp-config.docker.json`, `eerp-config.prod.json`) does not work as is:

| Key | Container value | What the tool needs |
|---|---|---|
| `db_host` | `db` (a compose service name, resolvable only inside the compose network) | the published address, e.g. `127.0.0.1` |
| `db_port` | the container port | the **published** host port (`ports: "127.0.0.1:5432:5432"`) |
| `db_password` | — | the password the data volume was initialised with (`POSTGRES_PASSWORD` at first start; changing it later in compose has no effect) |
| `module_root` | `/app/modules` | an EERP checkout's `core/modules` (the in-process migration reads every `module.json` there) |

`db_name` is never used: the tool connects to the `postgres` maintenance
database and works only in its own scratch databases.
Releases refuse `db_password: "postgres"` (a value once committed to this
repository), so `-to` needs a real secret on the server.

## Layout

Clean-architecture layers; dependencies point inward, to `domain`:

```mermaid
flowchart TD
    Main[main.go<br/>flags, config, wiring] --> UC[internal/upgrade<br/>use case + ports Server, Migrator]
    Main --> PG[internal/postgres<br/>scratch server: temp DBs, restore, dump, catalog, steps]
    Main --> MIG[internal/migrator<br/>InProcess, Release -to]
    Main --> ST[internal/steps<br/>the step registry]
    UC --> B[internal/bundle<br/>extract zip in/out]
    UC --> D[internal/domain<br/>versions, schema diff, report, step selection]
    PG --> D
    MIG --> D
    ST --> D
```

| Package | Role |
|---|---|
| `internal/domain` | Pure rules, no I/O: release ordering and the supported range, schema diff, report, which steps a target runs |
| `internal/upgrade` | The use case: restore, steps, migrate, verify against a fresh reference, write. Depends on the `Server` and `Migrator` interfaces only |
| `internal/postgres` | `Server`: the tool's own `eerp_upgrade_*` databases (it refuses to drop any other), `pg_restore`/`pg_dump`, the catalog snapshot, steps |
| `internal/migrator` | `Migrator`s: `InProcess` (this build's modules) and `Release` (a past tag built in a git worktree and booted) |
| `internal/bundle` | Reads and writes the extract zip |
| `internal/steps` | `All`, the registry a schema change adds to |
| `internal/testenv` | Test helpers shared by the packages' tests |

## What a verification failure means

The upgraded copy lacks, or defines differently, something a fresh database has
(tables, columns, indexes, constraints, triggers, functions). Today's boot
alone no longer reaches the current schema from this input, so **the tool needs
a new step** (below). Extra objects in the upgraded copy (`trgm_*` search
indexes, columns of dropped fields, server-dependent extensions) are expected
and only printed as warnings.

## Adding a step

The tool **must** evolve with EERP (project rule, see CLAUDE.md "Database upgrade
tool"): when a change renames, drops or retypes a column or table, reshapes data,
adds a constraint old rows may violate, or removes a one-time backfill from a
`Migrate()`, it **must** add a `Step` to `internal/steps/steps.go` in the same change:

```go
var All = []domain.Step{{Release: "0.180.0", Pre: true, Name: "rename x to y", Run: renameXToY}}
```

- `Release` is the release that introduced the need; the step runs only for targets at or above it.
- `Pre` steps run on the restored database before the migration, others after it.
- It must be **idempotent** and detect from the schema whether it applies: the database records no version, and the input's own version may be unknown.

Then run `make test-upgrade` (not part of `make test`; CI runs it through
`.github/workflows/upgrade-tool.yml` when this folder changes). Its test upgrades
`testdata/v0.108.0.zip`; `EERP_MAKE_FIXTURE=1` regenerates it, `EERP_UPGRADE_SLOW=1`
enables the `-to` boot test.

## Pitfalls

- An input without `version.json` (extracts made before it existed) is trusted as v0.108.0 or later.
- S3 objects travel inside the zip and are never uploaded anywhere; restoring the output through `/database/management` puts them back.
- The default target is the version stamped into the build: for a release build, build from the target tag's checkout. An untagged build is `dev` and counts as newer than every release.
- `-to` builds a past release: expect minutes, not seconds.
- A crashed run can leave scratch databases: list them with `SELECT datname FROM pg_database WHERE datname LIKE 'eerp\_upgrade\_%'` and drop each with `DROP DATABASE "<name>" WITH (FORCE)`.
- A check a module left `NOT VALID` (an old row violates it) is reported as a warning, not a failure.
- The default admin is seeded in `production` mode, so its known password must be changed at first sign-in.
