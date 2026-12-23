package main

import (
	"context"
	"net"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func freeAddr(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

// ocrBinaries finds tesseract and pdftoppm, skipping when either is
// missing. Only the NATS boot test needs them: the HTTP-only boot must
// not require the binaries (NewTesseractExtractor does no pre-flight).
func requireBinaries(t *testing.T) {
	t.Helper()
	for _, bin := range []string{"tesseract", "pdftoppm"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skipf("%s not on PATH; skipping boot test that uses the NATS path", bin)
		}
	}
}

// dummyS3Env gives run() a syntactically valid store config without any
// network: NewS3Store only builds the client, it does not connect.
func dummyS3Env(addr string) map[string]string {
	return map[string]string{
		"LISTEN_ADDR":   addr,
		"S3_ENDPOINT":   "http://127.0.0.1:1",
		"S3_BUCKET":     "docs",
		"S3_ACCESS_KEY": "key",
		"S3_SECRET_KEY": "secret",
	}
}

func TestRun_HealthcheckFlag(t *testing.T) {
	ok := httptest.NewServer(newMux(&fakeExtractor{}, &fakeStore{}, testExtractConfig()))
	defer ok.Close()

	if err := run(context.Background(), []string{"-healthcheck"},
		env(map[string]string{"LISTEN_ADDR": strings.TrimPrefix(ok.URL, "http://")})); err != nil {
		t.Fatalf("healthy: %v", err)
	}
	if err := run(context.Background(), []string{"-healthcheck"},
		env(map[string]string{"LISTEN_ADDR": "127.0.0.1:1"})); err == nil {
		t.Fatal("nothing listening: want an error")
	}
}

func TestRun_BadS3Endpoint(t *testing.T) {
	e := dummyS3Env("127.0.0.1:1")
	e["S3_ENDPOINT"] = "://bad"
	if err := run(context.Background(), nil, env(e)); err == nil {
		t.Fatal("want an S3 store startup error")
	}
}

func TestRun_BadNATSURL(t *testing.T) {
	e := dummyS3Env("127.0.0.1:1")
	e["NATS_URL"] = "nats://127.0.0.1:1"
	err := run(context.Background(), nil, env(e))
	if err == nil || !strings.Contains(err.Error(), "connect nats") {
		t.Fatalf("err = %v, want a nats connect error", err)
	}
}

func TestRun_AddrInUse(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if err := run(context.Background(), nil, env(dummyS3Env(l.Addr().String()))); err == nil {
		t.Fatal("want a listen error")
	}
}

// TestRun_ServesUntilCancelledHTTPOnly boots the HTTP server with no
// NATS_URL and deliberately broken binary paths: the service must come
// up (and answer /healthz and /version) without tesseract/pdftoppm.
func TestRun_ServesUntilCancelledHTTPOnly(t *testing.T) {
	addr := freeAddr(t)
	e := dummyS3Env(addr)
	e["TESSERACT_BIN"] = "/nonexistent/tesseract"
	e["PDFTOPPM_BIN"] = "/nonexistent/pdftoppm"

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, nil, env(e)) }()

	deadline := time.Now().Add(10 * time.Second)
	for healthcheck(addr) != nil {
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("service never became healthy: %v", <-done)
		}
		time.Sleep(50 * time.Millisecond)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v after cancel", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("run did not stop after cancel")
	}
}

// TestRun_ServesUntilCancelledWithNATS boots both front doors and checks
// the version probe over NATS, then that cancelling stops it cleanly.
func TestRun_ServesUntilCancelledWithNATS(t *testing.T) {
	requireBinaries(t)
	natsURL := startEmbeddedNATS(t)
	addr := freeAddr(t)
	e := dummyS3Env(addr)
	e["NATS_URL"] = natsURL

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, nil, env(e)) }()

	deadline := time.Now().Add(10 * time.Second)
	for healthcheck(addr) != nil {
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("service never became healthy: %v", <-done)
		}
		time.Sleep(50 * time.Millisecond)
	}
	msg, err := connect(t, natsURL).Request(versionSubject, nil, 5*time.Second)
	if err != nil || string(msg.Data) != version {
		t.Fatalf("nats version = %v, %v", msg, err)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run returned %v after cancel", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("run did not stop after cancel")
	}
}
