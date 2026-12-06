package cron

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"core/internal/auth"
	"core/internal/cron"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type fakeRunner struct {
	ran  []uuid.UUID
	busy bool
}

func (f *fakeRunner) RunNow(_ context.Context, c cron.Cron) (uuid.UUID, error) {
	if f.busy {
		return uuid.Nil, cron.ErrRunning
	}
	f.ran = append(f.ran, c.ID)
	return uuid.New(), nil
}

func (e *handlerEnv) serve(method, id string, fn func(*echo.Context) error) (int, map[string]any) {
	e.t.Helper()
	req := httptest.NewRequest(method, "/api/v1/cron/"+id, nil)
	rec := httptest.NewRecorder()
	c := echo.New().NewContext(req, rec)
	c.SetRequest(req.WithContext(auth.SetIdentity(req.Context(), auth.Identity{TenantID: e.tenant, UserID: uuid.New(), Roles: []string{"r"}})))
	c.SetPathValues(echo.PathValues{{Name: "id", Value: id}})
	if err := fn(c); err != nil {
		e.t.Fatal(err)
	}
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestExecute(t *testing.T) {
	e := newHandlerEnv(t, true)
	actionID := createdID(t, e, `{"name":"a","action_id":"x","status":"deactivated"}`)
	codeID := newCodeCron(t, e, "stopped")

	if code, _ := e.serve(http.MethodPost, actionID, e.h.Execute); code != http.StatusServiceUnavailable {
		t.Errorf("no scheduler = %d, want 503", code)
	}
	r := &fakeRunner{}
	e.h.UseScheduler(r)
	code, out := e.serve(http.MethodPost, actionID, e.h.Execute)
	if code != http.StatusAccepted || out["history_id"] == nil || len(r.ran) != 1 {
		t.Errorf("execute = %d %v (runs %v), want 202 with history_id", code, out, r.ran)
	}
	if code, _ := e.serve(http.MethodPost, codeID, e.h.Execute); code != http.StatusAccepted {
		t.Errorf("code cron with cron:code:write = %d, want 202", code)
	}
	r.busy = true
	if code, out := e.serve(http.MethodPost, actionID, e.h.Execute); code != http.StatusConflict || out["error"].(map[string]any)["code"] != "RUN_RUNNING" {
		t.Errorf("running = %d %v, want 409 RUN_RUNNING", code, out)
	}
	if code, _ := e.serve(http.MethodPost, uuid.NewString(), e.h.Execute); code != http.StatusNotFound {
		t.Errorf("unknown cron = %d, want 404", code)
	}

	denied := newHandlerEnv(t, false)
	denied.tenant = e.tenant
	denied.h.UseScheduler(&fakeRunner{})
	if code, _ := denied.serve(http.MethodPost, codeID, denied.h.Execute); code != http.StatusForbidden {
		t.Errorf("code cron without cron:code:write = %d, want 403", code)
	}
}

func TestDelete_DropsBuild(t *testing.T) {
	e := newHandlerEnv(t, true)
	id := newCodeCron(t, e, "stopped")
	ctx := context.Background()
	if _, err := e.repo.UpdateQuery().Set("build_status", cron.BuildOK).Set("status", cron.StatusActive).
		Where(orm.Cond("id = $1", id)).Exec(ctx, e.db); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Exec(ctx, `INSERT INTO cron_build (tenant_id, cron_id, source_hash, wasm, size) VALUES ($1, $2, 'h', '\x00', 1)`, e.tenant, id); err != nil {
		t.Fatal(err)
	}
	if code, _ := e.serve(http.MethodDelete, id, e.h.Delete); code != http.StatusNoContent {
		t.Fatalf("delete = %d, want 204", code)
	}
	var builds int
	var status, buildStatus string
	var deleted bool
	_ = e.db.QueryRow(ctx, `SELECT count(*) FROM cron_build WHERE cron_id = $1`, id).Scan(&builds)
	_ = e.db.QueryRow(ctx, `SELECT status, build_status, deleted_at IS NOT NULL FROM cron WHERE id = $1`, id).Scan(&status, &buildStatus, &deleted)
	if builds != 0 || !deleted || status != cron.StatusStopped || buildStatus != cron.BuildNone {
		t.Errorf("after delete: builds %d deleted %v status %s build %s; want 0/true/stopped/none", builds, deleted, status, buildStatus)
	}
	if code, _ := e.serve(http.MethodDelete, id, e.h.Delete); code != http.StatusNotFound {
		t.Errorf("second delete = %d, want 404", code)
	}
}

func createdID(t *testing.T, e *handlerEnv, body string) string {
	t.Helper()
	_, out := e.call(http.MethodPost, "", body)
	id, _ := out["id"].(string)
	if id == "" {
		t.Fatalf("create: %v", out)
	}
	return id
}
