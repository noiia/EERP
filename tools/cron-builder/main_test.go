package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMux(t *testing.T) {
	b, err := NewBuilder("sdk/eerp", time.Minute, 1)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(newMux(b))
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/build", "application/json", strings.NewReader(`{"op":"lint","source":"package main\nimport \"os/exec\"\n"}`))
	if err != nil {
		t.Fatal(err)
	}
	var r Reply
	_ = json.NewDecoder(resp.Body).Decode(&r)
	resp.Body.Close()
	if r.OK || !strings.Contains(r.Output, "os/exec") {
		t.Errorf("lint reply = %+v", r)
	}

	resp, _ = http.Post(srv.URL+"/build", "application/json", strings.NewReader(`{`))
	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("malformed body = %d, want 400", resp.StatusCode)
	}
	resp.Body.Close()

	resp, _ = http.Get(srv.URL + "/version")
	var v map[string]string
	_ = json.NewDecoder(resp.Body).Decode(&v)
	resp.Body.Close()
	if v["version"] != "dev" {
		t.Errorf("version = %v", v)
	}
	if err := healthcheck(strings.TrimPrefix(srv.URL, "http://")); err != nil {
		t.Errorf("healthcheck: %v", err)
	}
}

func TestNewBuilder_MissingSDK(t *testing.T) {
	if _, err := NewBuilder(t.TempDir(), time.Minute, 1); err == nil {
		t.Error("NewBuilder accepted a directory without the SDK")
	}
}
