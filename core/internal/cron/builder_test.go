package cron

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHTTPBuilder(t *testing.T) {
	var got map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/build" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"ok":true,"output":"","wasm":"AGFzbQ=="}`))
	}))
	defer srv.Close()

	res, err := NewHTTPBuilder(srv.URL).Run(context.Background(), "build", "package main")
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK || string(res.Wasm) != "\x00asm" || got["op"] != "build" || got["source"] != "package main" {
		t.Errorf("result %+v, request %v", res, got)
	}
}

func TestHTTPBuilder_Unavailable(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}))
	url := srv.URL
	if _, err := NewHTTPBuilder(url).Run(context.Background(), "lint", "x"); !errors.Is(err, ErrBuilderUnavailable) {
		t.Errorf("502 → %v, want ErrBuilderUnavailable", err)
	}
	srv.Close()
	if _, err := NewHTTPBuilder(url).Run(context.Background(), "lint", "x"); !errors.Is(err, ErrBuilderUnavailable) {
		t.Errorf("connection refused → %v, want ErrBuilderUnavailable", err)
	}
}
