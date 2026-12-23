package store

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNewS3Store_InvalidEndpoint(t *testing.T) {
	if _, err := NewS3Store(Config{Endpoint: "://bad", Bucket: "b"}); err == nil {
		t.Fatal("expected error for unparsable endpoint, got nil")
	}
}

func TestNewS3Store_EmptyEndpoint(t *testing.T) {
	if _, err := NewS3Store(Config{Bucket: "b"}); err == nil {
		t.Fatal("expected error for empty endpoint, got nil")
	}
}

func TestNewS3Store_Valid(t *testing.T) {
	for _, endpoint := range []string{"http://localhost:9000", "https://s3.example.com"} {
		s, err := NewS3Store(Config{
			Endpoint: endpoint, Region: "us-east-1", Bucket: "docs",
			AccessKey: "key", SecretKey: "secret",
		})
		if err != nil {
			t.Errorf("NewS3Store(%s): %v", endpoint, err)
		}
		if s == nil {
			t.Errorf("NewS3Store(%s) returned nil store", endpoint)
		}
	}
}

func TestGet_EmptyKey(t *testing.T) {
	s, err := NewS3Store(Config{
		Endpoint: "http://127.0.0.1:1", Bucket: "docs",
		AccessKey: "key", SecretKey: "secret",
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}
	if _, _, err := s.Get(context.Background(), "docs", ""); err == nil {
		t.Fatal("expected error for empty key, got nil")
	}
}

// fakeS3 serves the two round-trips minio's Get+Stat path needs: HEAD for
// Stat (content type) and GET for the body. It ignores request signing.
func fakeS3(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Has("location") {
			// minio discovers the bucket location on first use.
			w.Header().Set("Content-Type", "application/xml")
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?><LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></LocationConstraint>`))
			return
		}
		switch r.Method {
		case http.MethodHead:
			w.Header().Set("Content-Type", "application/pdf")
			w.Header().Set("Content-Length", "11")
			w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			w.Header().Set("Content-Type", "application/pdf")
			w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("fake-bytes!"))
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}))
}

func TestGet_FakeServer(t *testing.T) {
	srv := fakeS3(t)
	defer srv.Close()

	s, err := NewS3Store(Config{
		Endpoint: srv.URL, Bucket: "docs",
		AccessKey: "key", SecretKey: "secret",
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}

	data, contentType, err := s.Get(context.Background(), "docs", "a/b.pdf")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if string(data) != "fake-bytes!" {
		t.Errorf("data = %q, want %q", data, "fake-bytes!")
	}
	if contentType != "application/pdf" {
		t.Errorf("contentType = %q, want %q", contentType, "application/pdf")
	}
}

func TestGet_BucketFallback(t *testing.T) {
	srv := fakeS3(t)
	defer srv.Close()

	s, err := NewS3Store(Config{
		Endpoint: srv.URL, Bucket: "docs",
		AccessKey: "key", SecretKey: "secret",
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}
	// Empty bucket argument falls back to Config.Bucket.
	data, _, err := s.Get(context.Background(), "", "x.png")
	if err != nil {
		t.Fatalf("Get with empty bucket: %v", err)
	}
	if !strings.Contains(string(data), "fake") {
		t.Errorf("data = %q, want fake body via default bucket", data)
	}
}

func TestGet_Unreachable(t *testing.T) {
	s, err := NewS3Store(Config{
		Endpoint: "http://127.0.0.1:1", Bucket: "docs",
		AccessKey: "key", SecretKey: "secret",
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}
	if _, _, err := s.Get(context.Background(), "docs", "missing.pdf"); err == nil {
		t.Fatal("expected error against unreachable endpoint, got nil")
	}
}
