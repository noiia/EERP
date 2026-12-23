FROM golang:1.27.5 AS builder

WORKDIR /app

COPY tools/ocr-service/go.mod tools/ocr-service/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

COPY tools/ocr-service/ ./

# Static, stripped binary: no libc dependency on the runtime image, no debug info.
# Stamped with the version CI computed for this build (.github/scripts/next-version.sh).
ARG EERP_VERSION=dev
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${EERP_VERSION}" -o /app/ocr-service .

# ── Runtime ────────────────────────────────────────────────────────────────
# Debian slim + the two OCR binaries: tesseract for the text itself,
# poppler-utils for pdftoppm (PDF rasterization). tesseract-ocr-fra
# provides the French language data the default OCR_LANGUAGES (fra+eng)
# needs; the English data ships in tesseract-ocr.
FROM debian:trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        tesseract-ocr tesseract-ocr-fra poppler-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/ocr-service ./ocr-service

EXPOSE 8093

HEALTHCHECK --interval=10s --timeout=5s --retries=5 CMD ["/app/ocr-service", "-healthcheck"]

ENTRYPOINT ["./ocr-service"]
