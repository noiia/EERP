package ocr

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/test"
	"github.com/nats-io/nats.go"
)

// startEmbeddedNATS runs an in-process NATS server on a random port — no
// Docker/external infra needed, mirroring core/internal/reports' tests for
// the same style of wire contract.
func startEmbeddedNATS(t *testing.T) string {
	t.Helper()
	srv := test.RunRandClientPortServer()
	t.Cleanup(srv.Shutdown)
	return srv.ClientURL()
}

func connect(t *testing.T, url string) *nats.Conn {
	t.Helper()
	nc, err := nats.Connect(url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(nc.Close)
	return nc
}

// fakeWorker stands in for tools/ocr-service's NATS worker — a bare
// queue subscription replying either a JSON ExtractResult or an
// X-Extract-Error header, enough to prove the NATS client's request/reply
// handling without that module's actual source (a separate Go module).
func fakeWorker(t *testing.T, nc *nats.Conn, result ExtractResult, workerErr string) {
	t.Helper()
	sub, err := nc.QueueSubscribe(extractSubject, "ocr-workers", func(msg *nats.Msg) {
		if workerErr != "" {
			reply := nats.NewMsg(msg.Reply)
			reply.Header.Set(errorHeader, workerErr)
			_ = msg.RespondMsg(reply)
			return
		}
		data, _ := json.Marshal(result)
		_ = msg.Respond(data)
	})
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	// Subscribe only queues the SUB; without a round trip the client's
	// request (on another connection) can reach the server first and get
	// "no responders".
	if err := nc.Flush(); err != nil {
		t.Fatalf("flush subscription: %v", err)
	}
	t.Cleanup(func() { _ = sub.Unsubscribe() })
}

func TestNATSClient_ReturnsTheWorkersResult(t *testing.T) {
	url := startEmbeddedNATS(t)
	fakeWorker(t, connect(t, url), ExtractResult{Text: "bonjour", Language: "fra", Pages: 2}, "")

	c := NewNATSClient(connect(t, url), 5*time.Second)
	got, err := c.Extract(context.Background(), ExtractRequest{ObjectKey: "docs/a.pdf", Language: "fra"})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Text != "bonjour" || got.Language != "fra" || got.Pages != 2 {
		t.Errorf("result = %+v, want the worker's result", got)
	}
}

func TestNATSClient_SurfacesTheWorkersErrorHeader(t *testing.T) {
	url := startEmbeddedNATS(t)
	fakeWorker(t, connect(t, url), ExtractResult{}, "extract failed")

	c := NewNATSClient(connect(t, url), 5*time.Second)
	_, err := c.Extract(context.Background(), ExtractRequest{ObjectKey: "docs/a.pdf"})
	if err == nil {
		t.Fatal("expected an error when the worker replies with an error header, got nil")
	}
}

func TestNATSClient_TimesOutWhenNoWorkerReplies(t *testing.T) {
	url := startEmbeddedNATS(t)
	// A subscribed worker that never replies: unlike no responders at all
	// (which NATS reports immediately), this exercises the timeout path.
	nc := connect(t, url)
	sub, err := nc.QueueSubscribe(extractSubject, "ocr-workers", func(*nats.Msg) {})
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if err := nc.Flush(); err != nil {
		t.Fatalf("flush subscription: %v", err)
	}
	t.Cleanup(func() { _ = sub.Unsubscribe() })

	c := NewNATSClient(connect(t, url), 200*time.Millisecond)
	_, err = c.Extract(context.Background(), ExtractRequest{ObjectKey: "docs/a.pdf"})
	if err == nil {
		t.Fatal("expected an error when no worker is available to reply, got nil")
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v, want it to wrap context.DeadlineExceeded", err)
	}
}

func TestHTTPClient_PostsTheRequestAndDecodesTheResult(t *testing.T) {
	var gotBody ExtractRequest
	var gotPath, gotMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod, gotPath = r.Method, r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(ExtractResult{Text: "hello", Language: "eng", Pages: 1})
	}))
	defer srv.Close()

	c := NewHTTPClient(srv.URL, srv.Client())
	got, err := c.Extract(context.Background(), ExtractRequest{ObjectKey: "docs/a.png", Bucket: "eerp", Language: "eng", Mime: "image/png"})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Text != "hello" || got.Language != "eng" || got.Pages != 1 {
		t.Errorf("result = %+v, want the service's result", got)
	}
	if gotMethod != http.MethodPost || gotPath != "/extract" {
		t.Errorf("request = %s %s, want POST /extract", gotMethod, gotPath)
	}
	if gotBody.ObjectKey != "docs/a.png" || gotBody.Bucket != "eerp" || gotBody.Language != "eng" || gotBody.Mime != "image/png" {
		t.Errorf("service did not receive the request: %+v", gotBody)
	}
}

func TestHTTPClient_TrimsATrailingSlashOnTheBaseURL(t *testing.T) {
	var gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		_ = json.NewEncoder(w).Encode(ExtractResult{})
	}))
	defer srv.Close()

	c := NewHTTPClient(srv.URL+"/", srv.Client())
	if _, err := c.Extract(context.Background(), ExtractRequest{ObjectKey: "x"}); err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if gotPath != "/extract" {
		t.Errorf("path = %q, want /extract (no double slash)", gotPath)
	}
}

func TestHTTPClient_SurfacesANonOKStatusAsAnError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "extract failed", http.StatusBadGateway)
	}))
	defer srv.Close()

	c := NewHTTPClient(srv.URL, srv.Client())
	if _, err := c.Extract(context.Background(), ExtractRequest{ObjectKey: "x"}); err == nil {
		t.Fatal("expected an error for a non-200 ocr-service response, got nil")
	}
}

func TestHTTPClient_SurfacesAConnectionFailureAsAnError(t *testing.T) {
	c := NewHTTPClient("http://127.0.0.1:1", http.DefaultClient)
	if _, err := c.Extract(context.Background(), ExtractRequest{ObjectKey: "x"}); err == nil {
		t.Fatal("expected an error when ocr-service is unreachable, got nil")
	}
}
