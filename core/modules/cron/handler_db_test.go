package cron

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/cron"
	"core/internal/testdb"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type fakePerms struct{ codeWriter bool }

func (f fakePerms) Has(_ context.Context, _ []string, required string) (bool, error) {
	return required != CodePermission || f.codeWriter, nil
}

type handlerEnv struct {
	t      *testing.T
	h      *Handler
	repo   *orm.Repository[cron.Cron]
	db     *orm.DB
	tenant uuid.UUID
}

func newHandlerEnv(t *testing.T, codeWriter bool) *handlerEnv {
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "chatter", "notify", "cron")
	tenant := uuid.New()
	t.Cleanup(func() {
		_, _ = app.DB.Exec(context.Background(), `DELETE FROM cron_build WHERE tenant_id = $1`, tenant)
		_, _ = app.DB.Exec(context.Background(), `DELETE FROM cron WHERE tenant_id = $1`, tenant)
	})
	repo := orm.MustRepo[cron.Cron](app.DB)
	return &handlerEnv{t: t, h: NewHandler(app.DB, fakePerms{codeWriter}), repo: repo, db: app.DB, tenant: tenant}
}

func (e *handlerEnv) call(method, id, body string) (int, map[string]any) {
	ec := echo.New()
	req := httptest.NewRequest(method, "/api/v1/cron/"+id, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	c := ec.NewContext(req, rec)
	c.SetRequest(req.WithContext(auth.SetIdentity(req.Context(), auth.Identity{TenantID: e.tenant, UserID: uuid.New(), Roles: []string{"r"}})))
	if id != "" {
		c.SetPathValues(echo.PathValues{{Name: "id", Value: id}})
	}
	var err error
	if method == http.MethodPost {
		err = e.h.Create(c)
	} else {
		err = e.h.Update(c)
	}
	if err != nil {
		e.t.Fatal(err)
	}
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestHandler_CodeCronRules(t *testing.T) {
	e := newHandlerEnv(t, true)
	code, created := e.call(http.MethodPost, "", `{"name":"c","kind":"code","code":"package main","status":"active","build_status":"ok","build_output":"forged"}`)
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v", code, created)
	}
	if created["status"] != "stopped" || created["build_status"] != "none" || created["build_output"] != "" {
		t.Errorf("create: status=%v build_status=%v build_output=%v, want stopped/none/empty", created["status"], created["build_status"], created["build_output"])
	}
	id := created["id"].(string)

	// A good build, then a code edit asking for active: stale and stopped.
	if _, err := e.repo.UpdateQuery().Set("build_status", "ok").Set("status", "active").
		Where(orm.Cond("id = $1", id)).Exec(context.Background(), e.db); err != nil {
		t.Fatal(err)
	}
	_, updated := e.call(http.MethodPut, id, `{"code":"package main // edited","status":"active"}`)
	if updated["status"] != "stopped" || updated["build_status"] != "stale" {
		t.Errorf("edit: status=%v build_status=%v, want stopped/stale", updated["status"], updated["build_status"])
	}
}

func TestHandler_SchedulesAndValidation(t *testing.T) {
	e := newHandlerEnv(t, true)
	if code, _ := e.call(http.MethodPost, "", `{"name":"s","action_id":"x","schedule":"bad"}`); code != http.StatusUnprocessableEntity {
		t.Errorf("bad schedule = %d, want 422", code)
	}
	if code, _ := e.call(http.MethodPost, "", `{"name":"s","action_id":"x","schedule":"@daily","timezone":"Mars/Olympus"}`); code != http.StatusUnprocessableEntity {
		t.Errorf("bad timezone = %d, want 422", code)
	}
	code, out := e.call(http.MethodPost, "", `{"name":"s","action_id":"x","schedule":"@daily"}`)
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v", code, out)
	}
	next, _ := cron.NextRun("@daily", "", time.Now())
	got, _ := time.Parse(time.RFC3339Nano, out["execution_date"].(string))
	if !got.Equal(next) {
		t.Errorf("execution_date = %v, want %v", got, next)
	}
	if out["status"] != "deactivated" || out["kind"] != "action" {
		t.Errorf("defaults: status=%v kind=%v", out["status"], out["kind"])
	}
}

func TestHandler_CodePermission(t *testing.T) {
	e := newHandlerEnv(t, false)
	if code, _ := e.call(http.MethodPost, "", `{"name":"c","kind":"code","code":"x"}`); code != http.StatusForbidden {
		t.Errorf("create code cron without cron:code:write = %d, want 403", code)
	}
	// A code cron created by someone allowed, then edited by someone who isn't.
	dev := newHandlerEnv(t, true)
	dev.tenant = e.tenant
	_, created := dev.call(http.MethodPost, "", `{"name":"c","kind":"code","code":"x"}`)
	id := created["id"].(string)
	if code, _ := e.call(http.MethodPut, id, `{"code":"y"}`); code != http.StatusForbidden {
		t.Errorf("edit code without permission = %d, want 403", code)
	}
	if code, _ := e.call(http.MethodPut, id, `{"run_as_user_id":"`+uuid.NewString()+`"}`); code != http.StatusForbidden {
		t.Errorf("change run-as of a code cron without permission = %d, want 403", code)
	}
	if code, out := e.call(http.MethodPut, id, `{"name":"renamed"}`); code != http.StatusOK || out["name"] != "renamed" {
		t.Errorf("rename without permission = %d %v, want 200", code, out)
	}
}
