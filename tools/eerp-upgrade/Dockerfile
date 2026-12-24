# eerp-upgrade's own image: the tool plus the PostgreSQL 18 client tools it shells
# out to, so a server needs neither installed. Separate from the eerp-core image on
# purpose: it is an offline maintenance tool, not part of the running ERP.
# Built from the repo root (context `.`): the tool compiles in core's modules.

# shortcut: same Go pin as core/Dockerfile (wasmtime-go's LTO archive); move both together.
FROM golang:1.27.5 AS builder

WORKDIR /app

COPY core/go.mod core/go.sum ./core/
COPY tools/eerp-upgrade/go.mod tools/eerp-upgrade/go.sum ./tools/eerp-upgrade/
RUN --mount=type=cache,target=/go/pkg/mod cd tools/eerp-upgrade && go mod download

COPY core/ ./core/
COPY tools/eerp-upgrade/ ./tools/eerp-upgrade/

# CGO on for wasmtime-go. The version is the release the tool upgrades TO.
ARG EERP_VERSION=dev
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -C /app/tools/eerp-upgrade -ldflags "-X core/internal/version.Version=${EERP_VERSION}" -o /app/eerp-upgrade .

# ── Runtime ────────────────────────────────────────────────────────────────
# trixie like the builder (cgo glibc match); PGDG's postgresql-client-18 to match
# the postgis/postgis:18 server, as in core/Dockerfile.
FROM debian:trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-18 \
    && apt-get purge -y gnupg curl && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/eerp-upgrade ./eerp-upgrade
# The in-process migration reads every module.json under module_root.
COPY --from=builder /app/core/modules/ ./modules/
# Default config: the compose file's scratch database. A later -config overrides it.
COPY tools/eerp-upgrade/docker/config.json ./config.json

ENTRYPOINT ["./eerp-upgrade", "-config", "/app/config.json"]
