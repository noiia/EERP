package main

import (
	"context"
	"net"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// chromePath finds a browser like renderer's tests do, skipping without one.
func chromePath(t *testing.T) string {
	t.Helper()
	if p := os.Getenv("CHROME_PATH"); p != "" {
		return p
	}
	for _, p := range []string{"/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	t.Skip("no Chrome/Chromium binary found; set CHROME_PATH to run this test")
	return ""
}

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

func TestRun_Healthcheck(t *testing.T) {
	ok := httptest.NewServer(newMux(&fakeRenderer{}))
	defer ok.Close()

	if err := run(context.Background(), []string{"-healthcheck"}, env(map[string]string{"LISTEN_ADDR": strings.TrimPrefix(ok.URL, "http://")})); err != nil {
		t.Fatalf("healthy: %v", err)
	}
	if err := run(context.Background(), []string{"-healthcheck"}, env(map[string]string{"LISTEN_ADDR": "127.0.0.1:1"})); err == nil {
		t.Fatal("nothing listening: want an error")
	}
}

func TestRun_BadChromePath(t *testing.T) {
	err := run(context.Background(), nil, env(map[string]string{"CHROME_PATH": "/nonexistent/chrome"}))
	if err == nil {
		t.Fatal("want a chrome startup error")
	}
}

func TestRun_BadNATSURL(t *testing.T) {
	err := run(context.Background(), nil, env(map[string]string{
		"CHROME_PATH": chromePath(t),
		"NATS_URL":    "nats://127.0.0.1:1",
	}))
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
	if err := run(context.Background(), nil, env(map[string]string{
		"CHROME_PATH": chromePath(t),
		"LISTEN_ADDR": l.Addr().String(),
	})); err == nil {
		t.Fatal("want a listen error")
	}
}

// TestRun_ServesUntilCancelled boots the whole service (Chrome, NATS worker,
// HTTP) and checks both front doors answer, then that cancelling stops it cleanly.
func TestRun_ServesUntilCancelled(t *testing.T) {
	chrome := chromePath(t)
	natsURL := startEmbeddedNATS(t)
	addr := freeAddr(t)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- run(ctx, nil, env(map[string]string{
			"CHROME_PATH":            chrome,
			"LISTEN_ADDR":            addr,
			"NATS_URL":               natsURL,
			"MAX_CONCURRENT_RENDERS": "2",
		}))
	}()

	deadline := time.Now().Add(30 * time.Second)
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
