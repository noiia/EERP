# shortcut: pinned exactly — Go 1.27.4 rejected the LTO bitcode in wasmtime-go's libwasmtime.a
# (cmd/go cgo security check), 1.27.5 builds it; build this image before any Go bump.
FROM golang:1.27.5 AS builder

WORKDIR /app

COPY core/go.mod core/go.sum ./core/
# BuildKit cache mounts keep the module and build caches across builds, so a
# one-line change recompiles one package instead of the whole dependency tree.
RUN --mount=type=cache,target=/go/pkg/mod cd core && go mod download

COPY core/ ./core/

# Build WASM modules — skip Go modules (type:"go" in module.json) and
# directories without a module.json (e.g. the 'all' aggregator package).
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    for dir in /app/core/modules/*/; do \
    name=$(basename "$dir"); \
    [ -f "$dir/module.json" ] || continue; \
    grep -q '"type"[[:space:]]*:[[:space:]]*"go"' "$dir/module.json" 2>/dev/null && continue; \
    mkdir -p "$dir/build"; \
    GOOS=wasip1 GOARCH=wasm go build -C /app/core -o "$dir/build/$name.wasm" "./modules/$name"; \
    done

# Build the backend binary (CGO on for wasmtime-go), stamped with the version CI
# computed for this build (.github/workflows/test-build.yml); "dev" otherwise.
ARG EERP_VERSION=dev
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -C /app/core -ldflags "-X core/internal/version.Version=${EERP_VERSION}" -o /app/eerp ./cmd/app

# ── Runtime ────────────────────────────────────────────────────────────────
# Same Debian release as the golang builder (trixie) so the cgo binary's glibc
# matches — not alpine (musl) or distroless/static (no libc). The full golang
# image this used to run on carried the whole toolchain (~1.4 GB image).
FROM debian:trixie-slim

# ca-certificates: outbound HTTPS (NATS/pdf-service over TLS, any future
# webhook). curl: kept after fetching the PGDG key — the compose healthcheck
# calls GET /health with it. postgresql-client-18: pg_dump/pg_restore/psql for
# internal/dbmanage's database extract/restore (shells out rather than
# reimplementing the dump/restore format) — pulled from the PGDG apt repo,
# not Debian's own (older) default, to match compose.yml's postgres:18
# server exactly rather than hoping cross-major compatibility holds.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-18 \
    && apt-get purge -y gnupg && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/eerp           ./eerp
COPY --from=builder /app/core/modules/  ./modules/

EXPOSE 8080

CMD ["./eerp", "-config=/app/eerp-config.json"]
