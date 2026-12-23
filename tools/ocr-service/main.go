// Command ocr-service is a standalone OCR worker: it holds no business
// logic, no auth, no data access. It fetches an image/PDF object from
// S3 with its own credentials and returns the text tesseract extracts
// from it. See docs/superpowers/specs/2026-12-23-ocr-service-design.md.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/nats-io/nats.go"

	"ocr-service/extractor"
	"ocr-service/store"
)

// version is this build's version, stamped by CI through the image build
// (-ldflags "-X main.version=…", tools/ocr-service/Dockerfile); "dev" otherwise.
// Core shows it in Settings, asking over GET /version or NATS (versionSubject).
var version = "dev"

// Defaults for the extraction limits, matching the wire contract in the
// spec: OCR_LANGUAGES fra+eng, MAX_PAGES 20, MAX_INPUT_BYTES 32 MiB,
// DPI 300, LISTEN_ADDR :8093.
const (
	defaultListenAddr    = ":8093"
	defaultLanguages     = "fra+eng"
	defaultMaxPages      = 20
	defaultMaxInputBytes = 33554432
	defaultDPI           = 300
)

// extractConfig is the transport-level view of the extraction limits,
// parsed from the environment in run. The store's own default bucket is
// kept alongside so an empty request bucket falls back here before the
// store is called.
type extractConfig struct {
	Languages     string
	MaxPages      int
	MaxInputBytes int64
	DPI           int
	DefaultBucket string
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Getenv); err != nil {
		log.Fatalf("ocr-service: %v", err)
	}
}

// run is main without the process around it (args, environment, exit), so the
// whole boot is testable: it serves until ctx is cancelled, then shuts down.
func run(ctx context.Context, args []string, getenv func(string) string) error {
	addr := getenv("LISTEN_ADDR")
	if addr == "" {
		addr = defaultListenAddr
	}

	// `ocr-service -healthcheck` is the container healthcheck: probing
	// ourselves from the same binary means the image needs no curl.
	if len(args) > 0 && args[0] == "-healthcheck" {
		if err := healthcheck(addr); err != nil {
			return fmt.Errorf("healthcheck: %w", err)
		}
		return nil
	}

	cfg := extractConfig{
		Languages:     getenv("OCR_LANGUAGES"),
		MaxPages:      envInt(getenv, "MAX_PAGES", defaultMaxPages),
		MaxInputBytes: envInt64(getenv, "MAX_INPUT_BYTES", defaultMaxInputBytes),
		DPI:           envInt(getenv, "DPI", defaultDPI),
		DefaultBucket: getenv("S3_BUCKET"),
	}
	if cfg.Languages == "" {
		cfg.Languages = defaultLanguages
	}

	tessBin := getenv("TESSERACT_BIN")
	if tessBin == "" {
		tessBin = "tesseract"
	}
	pdftoppmBin := getenv("PDFTOPPM_BIN")
	if pdftoppmBin == "" {
		pdftoppmBin = "pdftoppm"
	}
	// No pre-flight check: the binaries are only needed when a job
	// actually arrives, so a missing tesseract must not stop the
	// service (and its /healthz) from coming up.
	ex := extractor.NewTesseractExtractor(tessBin, pdftoppmBin)

	st, err := store.NewS3Store(store.Config{
		Endpoint:  getenv("S3_ENDPOINT"),
		Region:    getenv("S3_REGION"),
		Bucket:    cfg.DefaultBucket,
		AccessKey: getenv("S3_ACCESS_KEY"),
		SecretKey: getenv("S3_SECRET_KEY"),
	})
	if err != nil {
		return err
	}

	// NATS worker mode: optional, coexists with the HTTP server below.
	// NATS_URL unset (the default) means this replica only ever serves
	// HTTP. The worker fetches objects with the same store above.
	if natsURL := getenv("NATS_URL"); natsURL != "" {
		nc, err := nats.Connect(natsURL)
		if err != nil {
			return fmt.Errorf("connect nats %s: %w", natsURL, err)
		}
		defer nc.Close()
		if _, err := runNATSWorker(nc, ex, st, cfg); err != nil {
			return fmt.Errorf("nats subscribe: %w", err)
		}
		if _, err := answerVersion(nc); err != nil {
			return fmt.Errorf("nats subscribe: %w", err)
		}
		log.Printf("ocr-service subscribed to %q (queue %q) at %s", extractSubject, workerQueueGroup, natsURL)
	}

	srv := &http.Server{Addr: addr, Handler: newMux(ex, st, cfg)}
	go func() {
		<-ctx.Done()
		_ = srv.Shutdown(context.Background())
	}()
	log.Printf("ocr-service %s listening on %s (tesseract: %s, pdftoppm: %s)", version, addr, tessBin, pdftoppmBin)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func envInt(getenv func(string) string, key string, fallback int) int {
	if v, err := strconv.Atoi(getenv(key)); err == nil && v > 0 {
		return v
	}
	return fallback
}

func envInt64(getenv func(string) string, key string, fallback int64) int64 {
	if v, err := strconv.ParseInt(getenv(key), 10, 64); err == nil && v > 0 {
		return v
	}
	return fallback
}

func newMux(e extractor.Extractor, st store.Store, extractConfig extractConfig) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.HandleFunc("GET /version", handleVersion)
	mux.HandleFunc("POST /extract", handleExtract(e, st, extractConfig))
	return mux
}

// healthcheck GETs this service's own /healthz on addr (":8093" or
// "host:port"), failing on anything but a 200.
func healthcheck(addr string) error {
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	client := http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://" + addr + "/healthz")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New(resp.Status)
	}
	return nil
}

func handleHealthz(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

type extractRequestBody struct {
	ObjectKey string `json:"object_key"`
	Bucket    string `json:"bucket,omitempty"`
	Language  string `json:"language,omitempty"`
	Mime      string `json:"mime,omitempty"`
}

func handleExtract(e extractor.Extractor, st store.Store, extractConfig extractConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		var body extractRequestBody
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			http.Error(w, `{"error":"malformed request body"}`, http.StatusBadRequest)
			return
		}
		if body.ObjectKey == "" {
			http.Error(w, `{"error":"object_key is required"}`, http.StatusBadRequest)
			return
		}

		result, err := extract(req.Context(), e, st, extractConfig, body)
		if err != nil {
			log.Printf("extract failed for %s: %v", body.ObjectKey, err)
			status := http.StatusBadGateway
			switch {
			case errors.Is(err, extractor.ErrTooLarge):
				status = http.StatusRequestEntityTooLarge
			case errors.Is(err, context.DeadlineExceeded):
				status = http.StatusGatewayTimeout
			}
			http.Error(w, `{"error":"extract failed"}`, status)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(result)
	}
}

// extract is the shared fetch-then-OCR flow behind both transports: the
// store resolves the bucket (empty falls back to the configured
// default), the fetched bytes are checked against the size cap BEFORE
// any binary runs, and the configured cap is always passed through to
// the extractor (whose own ReadAll is unbounded). An empty request
// language/mime falls back to the configured languages / the object's
// content type; a non-PDF, non-image mime is still attempted as an
// image, tesseract decides.
func extract(ctx context.Context, e extractor.Extractor, st store.Store, extractConfig extractConfig, body extractRequestBody) (extractor.ExtractResult, error) {
	cfg := extractConfig
	if cfg.MaxInputBytes <= 0 {
		cfg.MaxInputBytes = defaultMaxInputBytes
	}
	if cfg.Languages == "" {
		cfg.Languages = defaultLanguages
	}
	if cfg.MaxPages <= 0 {
		cfg.MaxPages = defaultMaxPages
	}
	if cfg.DPI <= 0 {
		cfg.DPI = defaultDPI
	}

	bucket := body.Bucket
	if bucket == "" {
		bucket = cfg.DefaultBucket
	}
	data, contentType, err := st.Get(ctx, bucket, body.ObjectKey)
	if err != nil {
		return extractor.ExtractResult{}, fmt.Errorf("fetch %s/%s: %w", bucket, body.ObjectKey, err)
	}
	if int64(len(data)) > cfg.MaxInputBytes {
		return extractor.ExtractResult{}, fmt.Errorf("extract: input is %d bytes: %w", len(data), extractor.ErrTooLarge)
	}

	language := body.Language
	if language == "" {
		language = cfg.Languages
	}
	mime := body.Mime
	if mime == "" {
		mime = contentType
	}
	return e.Extract(ctx, extractor.ExtractRequest{
		Data:          data,
		Mime:          mime,
		Language:      language,
		MaxPages:      cfg.MaxPages,
		DPI:           cfg.DPI,
		MaxInputBytes: cfg.MaxInputBytes,
	})
}

// handleVersion answers core's version probe (core/internal/version.HTTPProbe).
func handleVersion(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{"version": version})
}
