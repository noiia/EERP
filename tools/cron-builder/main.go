// Command cron-builder lints and compiles user cron code (Go) into WASM for
// EERP's core (docs/adr/ADR-046-user-cron-code-wasm.md). It holds no data
// and no auth: core sends source, it answers output and bytes. A separate
// service so the Go toolchain never ships in the core image, and a hostile
// build can't touch the core process.
//
// HTTP only (no NATS, unlike pdf-service): a compiled Go .wasm is 2-10 MB,
// over NATS's default 1 MB message cap.
package main

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// version is stamped by CI (-ldflags "-X main.version=…"); "dev" otherwise.
var version = "dev"

// maxSourceBytes caps a request body: cron code is one file.
const maxSourceBytes = 1 << 20

func main() {
	addr := envOr("LISTEN_ADDR", ":8091")
	if len(os.Args) > 1 && os.Args[1] == "-healthcheck" {
		if err := healthcheck(addr); err != nil {
			log.Fatalf("cron-builder: healthcheck: %v", err)
		}
		return
	}
	timeout, _ := strconv.Atoi(os.Getenv("BUILD_TIMEOUT_SECONDS"))
	if timeout <= 0 {
		timeout = 60
	}
	concurrency, _ := strconv.Atoi(os.Getenv("BUILD_CONCURRENCY"))
	b, err := NewBuilder(envOr("SDK_DIR", "sdk/eerp"), time.Duration(timeout)*time.Second, concurrency)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("cron-builder %s listening on %s", version, addr)
	log.Fatal(http.ListenAndServe(addr, newMux(b)))
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func newMux(b *Builder) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })
	mux.HandleFunc("GET /version", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"version": version})
	})
	mux.HandleFunc("POST /build", func(w http.ResponseWriter, r *http.Request) {
		var req Request
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSourceBytes)).Decode(&req); err != nil {
			http.Error(w, `{"error":"malformed request body"}`, http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(b.Run(r.Context(), req))
	})
	return mux
}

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
