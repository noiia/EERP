# The Go toolchain IS the runtime here: the service compiles user cron code.
# Pinned to core's Go version (core/go.mod).
FROM golang:1.27.5 AS builder
WORKDIR /src
COPY tools/cron-builder/ ./
ARG EERP_VERSION=dev
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${EERP_VERSION}" -o /out/cron-builder .

FROM golang:1.27.5
# Builds run as an unprivileged user, in their own temp dirs, with no
# network access needed (GOPROXY=off; the SDK is a local module).
RUN useradd --system --create-home --uid 10001 builder
WORKDIR /app
COPY --from=builder /out/cron-builder ./cron-builder
COPY tools/cron-builder/sdk/eerp ./sdk/eerp
USER builder
ENV SDK_DIR=/app/sdk/eerp LISTEN_ADDR=:8091
EXPOSE 8091
HEALTHCHECK --interval=10s --timeout=5s --retries=5 CMD ["/app/cron-builder", "-healthcheck"]
ENTRYPOINT ["/app/cron-builder"]
