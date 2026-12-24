package cron

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"core/internal/auth"
	"core/internal/cron"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type fakeBuilder struct {
	res   cron.BuildResult
	err   error
	block chan struct{}
}

func (f *fakeBuilder) Run(ctx context.Context, op, source string) (cron.BuildResult, error) {
	if f.block != nil {
		<-f.block
	}
	r := f.res
	if op == "lint" {
		r.Wasm = nil
	}
	return r, f.err
}

func (e *handlerEnv) action(name, id string) (int, map[string]any) {
	ec := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/cron/"+id+"/"+name, nil)
	rec := httptest.NewRecorder()
	c := ec.NewContext(req, rec)
	c.SetRequest(req.WithContext(auth.SetIdentity(req.Context(), auth.Identity{TenantID: e.tenant, UserID: uuid.New(), Roles: []string{"r"}})))
	c.SetPathValues(echo.PathValues{{Name: "id", Value: id}})
	var err error
	if name == "lint" {
		err = e.h.Lint(c)
	} else {
		err = e.h.Build(c)
	}
	if err != nil {
		e.t.Fatal(err)
	}
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func (e *handlerEnv) builds(id string) (n int, hash string) {
	_ = e.db.QueryRow(context.Background(), `SELECT count(*), coalesce(max(source_hash), '') FROM cron_build WHERE cron_id = $1 AND deleted_at IS NULL`, id).Scan(&n, &hash)
	return
}

func newCodeCron(t *testing.T, e *handlerEnv, status string) string {
	_, out := e.call(http.MethodPost, "", `{"name":"c","kind":"code","code":"package main","status":"`+status+`"}`)
	id, _ := out["id"].(string)
	if id == "" {
		t.Fatalf("create: %v", out)
	}
	return id
}

func TestBuild_Lint(t *testing.T) {
	e := newHandlerEnv(t, true)
	e.h.UseBuilder(&fakeBuilder{res: cron.BuildResult{OK: false, Output: "cron.go:1:1: bad"}})
	id := newCodeCron(t, e, "active")
	code, out := e.action("lint", id)
	if code != http.StatusOK || out["ok"] != false || out["output"] != "cron.go:1:1: bad" {
		t.Fatalf("lint = %d %v", code, out)
	}
	if rec, _ := out["record"].(map[string]any); rec["build_output"] != "cron.go:1:1: bad" {
		t.Errorf("lint record = %v, want the new build_output", out["record"])
	}
	var stored, build string
	_ = e.db.QueryRow(context.Background(), `SELECT build_output, build_status FROM cron WHERE id = $1`, id).Scan(&stored, &build)
	if stored != "cron.go:1:1: bad" || build != "none" {
		t.Errorf("after lint: output=%q build_status=%q", stored, build)
	}
	if n, _ := e.builds(id); n != 0 {
		t.Error("lint stored a build")
	}
}

func TestBuild_Success(t *testing.T) {
	e := newHandlerEnv(t, true)
	e.h.UseBuilder(&fakeBuilder{res: cron.BuildResult{OK: true, Wasm: []byte("\x00asm")}})
	stopped := newCodeCron(t, e, "active") // stored stopped: no build yet
	off := newCodeCron(t, e, "deactivated")

	code, out := e.action("build", stopped)
	rec, _ := out["record"].(map[string]any)
	if code != http.StatusOK || out["ok"] != true || rec["status"] != "active" || rec["build_status"] != "ok" || rec["built_at"] == nil {
		t.Fatalf("build = %d %v", code, out)
	}
	sum := sha256.Sum256([]byte("package main"))
	if n, h := e.builds(stopped); n != 1 || h != hex.EncodeToString(sum[:]) {
		t.Errorf("builds = %d hash %q", n, h)
	}
	_, out = e.action("build", stopped) // a rebuild replaces the row
	if n, _ := e.builds(stopped); n != 1 {
		t.Errorf("after rebuild: %d live builds", n)
	}
	_, out = e.action("build", off)
	if rec := out["record"].(map[string]any); rec["status"] != "deactivated" {
		t.Errorf("deactivated cron became %v", rec["status"])
	}
}

func TestBuild_FailureRemovesBuild(t *testing.T) {
	e := newHandlerEnv(t, true)
	fb := &fakeBuilder{res: cron.BuildResult{OK: true, Wasm: []byte("\x00asm")}}
	e.h.UseBuilder(fb)
	id := newCodeCron(t, e, "active")
	e.action("build", id)
	fb.res = cron.BuildResult{OK: false, Output: "cron.go:3:1: undefined: x"}
	_, out := e.action("build", id)
	rec := out["record"].(map[string]any)
	if out["ok"] != false || rec["build_status"] != "failed" || rec["status"] != "stopped" || rec["build_output"] != "cron.go:3:1: undefined: x" {
		t.Errorf("failed build = %v", out)
	}
	if n, _ := e.builds(id); n != 0 {
		t.Error("a failed build left the previous wasm")
	}
}

func TestBuild_Refusals(t *testing.T) {
	e := newHandlerEnv(t, true)
	id := newCodeCron(t, e, "active")
	if code, _ := e.action("build", id); code != http.StatusServiceUnavailable {
		t.Errorf("no builder = %d, want 503", code)
	}
	e.h.UseBuilder(&fakeBuilder{err: cron.ErrBuilderUnavailable})
	if code, out := e.action("build", id); code != http.StatusServiceUnavailable {
		t.Errorf("builder down = %d %v, want 503", code, out)
	}
	if n, _ := e.builds(id); n != 0 {
		t.Error("a build row was written while the builder was down")
	}
	_, action := e.call(http.MethodPost, "", `{"name":"a","action_id":"x"}`)
	if code, _ := e.action("build", action["id"].(string)); code != http.StatusUnprocessableEntity {
		t.Errorf("build of an action cron = %d, want 422", code)
	}
	if code, _ := e.action("build", uuid.NewString()); code != http.StatusNotFound {
		t.Errorf("unknown cron = %d, want 404", code)
	}

	denied := newHandlerEnv(t, false)
	denied.tenant = e.tenant
	denied.h.UseBuilder(&fakeBuilder{})
	if code, _ := denied.action("build", id); code != http.StatusForbidden {
		t.Errorf("without cron:code:write = %d, want 403", code)
	}
}

func TestBuild_Concurrent(t *testing.T) {
	e := newHandlerEnv(t, true)
	fb := &fakeBuilder{res: cron.BuildResult{OK: true, Wasm: []byte("\x00asm")}, block: make(chan struct{})}
	e.h.UseBuilder(fb)
	id := newCodeCron(t, e, "active")
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); e.action("build", id) }()
	// Wait until the first build holds the cron, then a second is refused.
	for !e.h.building(id) {
	}
	if code, _ := e.action("build", id); code != http.StatusConflict {
		t.Errorf("second concurrent build = %d, want 409", code)
	}
	close(fb.block)
	wg.Wait()
}
