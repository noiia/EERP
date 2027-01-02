package app

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/common"
	"core/internal/testdb"
	"core/internal/types"

	"github.com/google/uuid"
)

func TestMain(m *testing.M) {
	if err := common.InitLogger(false); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}

func TestBuild_RejectsBadConfig(t *testing.T) {
	badYAML := filepath.Join(t.TempDir(), "api.yaml")
	if err := os.WriteFile(badYAML, []byte("not: [valid"), 0o600); err != nil {
		t.Fatal(err)
	}
	const key = "a-master-key-long-enough-to-sign-jwts-0123456789"
	valid := types.Config{MasterPassword: key, DbPassword: "a-db-password", Environment: "development"}
	with := func(mod func(*types.Config)) types.Config { c := valid; mod(&c); return c }
	tests := []struct {
		name string
		cfg  types.Config
	}{
		{"empty master key", with(func(c *types.Config) { c.MasterPassword = "" })},
		{"template master key", with(func(c *types.Config) { c.MasterPassword = "change-me-in-production" })},
		{"master key leaked in repo history", with(func(c *types.Config) { c.MasterPassword = "ueioiehsiuehfs" })},
		{"master key too short", with(func(c *types.Config) { c.MasterPassword = "short" })},
		{"empty db password", with(func(c *types.Config) { c.DbPassword = "" })},
		{"db password leaked in repo history", with(func(c *types.Config) { c.DbPassword = "postgres" })},
		{"smtp_tls typo", with(func(c *types.Config) { c.SMTPHost, c.SMTPFrom, c.SMTPTLS = "h", "a@x.io", "starttsl" })},
		{"smtp_from empty", with(func(c *types.Config) { c.SMTPHost = "h" })},
		{"unknown environment", with(func(c *types.Config) { c.Environment = "staging" })},
		{"MCP wildcard origin", with(func(c *types.Config) { c.MCPAllowedOrigins = []string{"*"} })},
		{"MCP negative rate", with(func(c *types.Config) { c.MCPRateLimitPerMinute = -1 })},
		{"missing api config file", with(func(c *types.Config) { c.ApiConfigPath = filepath.Join(t.TempDir(), "nope.yaml") })},
		{"malformed api config file", with(func(c *types.Config) { c.ApiConfigPath = badYAML })},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := Build(context.Background(), &tt.cfg, "", false); err == nil {
				t.Fatal("Build succeeded, want an error")
			}
		})
	}
}

// client drives the built app in-process, as the seeded dev admin.
type client struct {
	t     *testing.T
	h     http.Handler
	a     *App
	token string
}

func (c *client) do(method, path string, body any) (int, []byte) {
	c.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			c.t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	return rec.Code, rec.Body.Bytes()
}

// getFile serves a GET and hands the headers back too: a download's
// Content-Disposition is part of its contract, and do() throws the headers away.
func (c *client) getFile(path string) (int, http.Header, []byte) {
	c.t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	return rec.Code, rec.Header(), rec.Body.Bytes()
}

// decode unmarshals a JSON response body into a map.
func decode(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	return m
}

// buildApp boots the whole backend against the test database, with the dev
// admin seeded, and returns a client logged in as that admin.
func buildApp(t *testing.T) *client {
	t.Helper()
	return buildAppWith(t, nil)
}

// buildAppWith is buildApp with the config adjusted first (nil = as is).
func buildAppWith(t *testing.T, adjust func(*types.Config)) *client {
	t.Helper()
	cfg := testdb.Config(t)
	cfg.Environment = "development" // no forced password change for the seeded admin
	cfg.CronLogDir = t.TempDir()
	if adjust != nil {
		adjust(cfg)
	}

	a, err := Build(context.Background(), cfg, "", false)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	t.Cleanup(a.Close)

	c := &client{t: t, h: a.Handler(), a: a}
	code, body := c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"email": auth.DevAdminEmail, "password": auth.DevAdminPassword})
	if code != http.StatusOK {
		t.Fatalf("login: %d %s", code, body)
	}
	c.token, _ = decode(t, body)["access_token"].(string)
	return c
}

func TestApp_Routes(t *testing.T) {
	c := buildApp(t)

	tests := []struct {
		method string
		path   string
		body   any
		want   int
	}{
		{http.MethodGet, "/health", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/me/preferences", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/cache/stats", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/me/view_layout/project_task/wbs", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/notifications", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/views/crm/fields", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/views/crm/graph", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/views/crm/chatter", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/integrations/osm", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/tax", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/accounts", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/settings/reports/layout", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/modules", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/modules/sale", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/modules/sale/logs", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/module_purges", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/module_purges/settings", nil, http.StatusOK},
		{http.MethodPost, "/api/v1/module_purges", map[string]any{"module": "sale"}, http.StatusConflict}, // active
		{http.MethodDelete, "/api/v1/module_purges/" + uuid.NewString(), nil, http.StatusNotFound},
		{http.MethodGet, "/api/v1/views", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/users", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/roles", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/crm", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/account_move", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/quote", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/price_list", nil, http.StatusOK},
		{http.MethodPost, "/api/v1/price_list_item", map[string]any{"price_list_id": uuid.NewString(), "product_id": uuid.NewString(), "kind": "x", "price": 1, "min_quantity": 0}, http.StatusUnprocessableEntity}, // ValidateItem
		{http.MethodGet, "/api/v1/property_management", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/cron", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/cron_history", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/notebook_pages?table=crm&record=00000000-0000-0000-0000-000000000001", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/saved_filters?entity=crm", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/mail_outbox", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/chatter_messages?table=crm&record=00000000-0000-0000-0000-000000000001", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/teams", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/project", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/project_task", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/project/00000000-0000-0000-0000-000000000000/metrics", nil, http.StatusNotFound},
		{http.MethodGet, "/api/v1/project/00000000-0000-0000-0000-000000000000/exchange/gan/export", nil, http.StatusNotFound},
		{http.MethodGet, "/api/v1/project_pbs_item", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/project_zone", nil, http.StatusOK},
		{http.MethodGet, "/api/v1/nope", nil, http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.method+" "+tt.path, func(t *testing.T) {
			if code, body := c.do(tt.method, tt.path, tt.body); code != tt.want {
				t.Errorf("status = %d, want %d: %s", code, tt.want, body)
			}
		})
	}

	t.Run("no token is rejected", func(t *testing.T) {
		anon := &client{t: t, h: c.h}
		if code, _ := anon.do(http.MethodGet, "/api/v1/crm", nil); code != http.StatusUnauthorized {
			t.Errorf("status = %d, want 401", code)
		}
	})
}

// TestApp_ProjectFlow drives the project overrides through the real routes:
// creation defaults, can_manage, the task's first stage, a timesheet, a
// refused then accepted project delete.
func TestApp_ProjectFlow(t *testing.T) {
	f := newFlow(t)
	project := f.createAt("/api/v1/project", "project", map[string]any{"name": "App test project"})
	// createAt hard-deletes each row it created by id; this also removes the
	// rows the project's triggers and writes created around them, by project id.
	var task string
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = f.a.db.DB.Exec(ctx, `DELETE FROM chatter_message WHERE (table_name = 'project' AND record_id::text = $1)
			OR (table_name = 'project_task' AND record_id::text = $2)`, project, task)
		for _, table := range []string{"project_timesheet", "project_task_user", "project_task_tag", "project_task_dependency",
			"project_task", "project_milestone", "project_member", "project_stage"} {
			_, _ = f.a.db.DB.Exec(ctx, `DELETE FROM `+table+` WHERE project_id = $1`, project)
		}
		_, _ = f.a.db.DB.Exec(ctx, `DELETE FROM project WHERE id = $1`, project)
	})
	body := f.expect(http.MethodGet, "/api/v1/project/"+project+"/can_manage", nil, http.StatusOK)
	if decode(t, body)["can_manage"] != true {
		t.Errorf("admin can_manage: %s", body)
	}
	task = f.createAt("/api/v1/project_task", "project_task", map[string]any{"project_id": project, "name": "T"})
	f.createAt("/api/v1/project_timesheet", "project_timesheet", map[string]any{"task_id": task, "hours": 2, "date": "2026-11-10"})
	// The exchange routes ride the module's own gates: app.go mounts them with the
	// JWT, permission and active-gate middlewares and gives the two POSTs the upload
	// cap. The route table above can only ask for a 404, which an unmounted route
	// answers just as well, so this is the one place that says the download really
	// reaches the handler through the real server: the file arrives, named for the
	// project, behind the same project:project:read the other reads need.
	code, head, file := f.getFile("/api/v1/project/" + project + "/exchange/gan/export")
	if code != http.StatusOK {
		t.Errorf("exchange export: %d %s, want 200", code, file)
	}
	if got, want := head.Get("Content-Disposition"), `attachment; filename="App test project.gan"`; got != want {
		t.Errorf("Content-Disposition = %q, want %q", got, want)
	}
	if !bytes.Contains(file, []byte("name=\"T\"")) {
		t.Errorf("the exported plan does not hold the project's task: %s", file)
	}
	f.expect(http.MethodPut, "/api/v1/project_task/"+task, map[string]any{"name": "Renamed"}, http.StatusOK)
	f.expect(http.MethodPost, "/api/v1/project_timesheet", map[string]any{"task_id": task, "hours": 0, "date": "2026-11-10"}, http.StatusUnprocessableEntity)
	f.expect(http.MethodDelete, "/api/v1/project/"+project, nil, http.StatusConflict)
	f.expect(http.MethodDelete, "/api/v1/project_task/"+task, nil, http.StatusNoContent)
	f.expect(http.MethodDelete, "/api/v1/project/"+project, nil, http.StatusNoContent)
}

// TestApp_ProjectChatterHidden: the chatter of a task in a members-only
// project answers 404 to a staff user who isn't a member (the record-anchored
// services check the row scope), and 200 on a public project's task.
func TestApp_ProjectChatterHidden(t *testing.T) {
	f := newFlow(t)
	ctx := context.Background()
	db := f.a.db.DB
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	const code = "chatter_messages:chatter_messages:read"
	var permID uuid.UUID
	if err := db.QueryRow(ctx, `SELECT id FROM permissions WHERE code = $1 AND deleted_at IS NULL LIMIT 1`, code).Scan(&permID); err != nil {
		if err := db.QueryRow(ctx, `INSERT INTO permissions (code) VALUES ($1) RETURNING id`, code).Scan(&permID); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _, _ = db.Exec(ctx, `DELETE FROM permissions WHERE id = $1`, permID) })
	}
	role := "app-test-chatter-" + uuid.NewString()
	var roleID uuid.UUID
	if err := db.QueryRow(ctx, `INSERT INTO roles (tenant_id, name) VALUES ($1, $2) RETURNING id`, auth.DevTenantID, role).Scan(&roleID); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)`, roleID, permID)
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, roleID)
		_, _ = db.Exec(ctx, `DELETE FROM roles WHERE id = $1`, roleID)
	})

	taskIn := func(visibility string) string {
		var project, task string
		if err := db.QueryRow(ctx, `INSERT INTO project (tenant_id, name, manager_id, visibility) VALUES ($1, 'App test', $2, $3)
			RETURNING id`, auth.DevTenantID, uuid.New(), visibility).Scan(&project); err != nil {
			t.Fatal(err)
		}
		if err := db.QueryRow(ctx, `INSERT INTO project_task (tenant_id, project_id, name) VALUES ($1, $2, 'T') RETURNING id`,
			auth.DevTenantID, project).Scan(&task); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			for _, table := range []string{"project_task", "project_stage"} {
				_, _ = db.Exec(ctx, `DELETE FROM `+table+` WHERE project_id = $1`, project)
			}
			_, _ = db.Exec(ctx, `DELETE FROM project WHERE id = $1`, project)
		})
		return task
	}
	hidden, public := taskIn("members"), taskIn("everyone")

	user := auth.Users{TenantID: auth.DevTenantID}
	user.ID = uuid.New()
	token, err := auth.NewTokenService(testdb.Config(t)).IssueAccess(user, []string{role}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	staff := &client{t: t, h: f.h, token: token}
	for task, want := range map[string]int{hidden: http.StatusNotFound, public: http.StatusOK} {
		if code, body := staff.do(http.MethodGet, "/api/v1/chatter_messages?table=project_task&record="+task, nil); code != want {
			t.Errorf("chatter of %s: %d, want %d: %s", task, code, want, body)
		}
	}
}

// TestApp_ExchangeImportsNeedWritePermission: the two import POSTs are mounted behind the
// REAL permission middleware (app.go's MountExchange gets jwtMw, permMw and the active
// gate), so a caller whose roles grant project:project:read but not project:project:write
// is refused before the handler ever runs — on preview as on apply. Each caller is the
// project's manager on purpose: the module's own mustManage gate is satisfied, so the
// only thing left that can answer 403 is the middleware. The control half is the same
// request from a role that also holds the write, and it reaches the handler, which
// refuses the file on its own terms (422 INVALID_FILE): drop permMw from that mount and
// the two 403s become 422s, which is what makes this test the wiring check the route
// table cannot be. The two roles are granted before any request because
// PermissionRepository.Has caches a role for five minutes.
func TestApp_ExchangeImportsNeedWritePermission(t *testing.T) {
	f := newFlow(t)
	ctx := context.Background()
	db := f.a.db.DB

	grant := func(roleID uuid.UUID, code string) {
		t.Helper()
		var permID uuid.UUID
		if err := db.QueryRow(ctx, `SELECT id FROM permissions WHERE code = $1 AND deleted_at IS NULL LIMIT 1`, code).Scan(&permID); err != nil {
			if err := db.QueryRow(ctx, `INSERT INTO permissions (code) VALUES ($1) RETURNING id`, code).Scan(&permID); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := db.Exec(ctx, `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)
			ON CONFLICT DO NOTHING`, roleID, permID); err != nil {
			t.Fatal(err)
		}
	}

	// caller is a manager of their own project holding one role, and the POST the wizard
	// makes: the file, the keys ticked, the base. The content is deliberately not a plan:
	// the handler's own 422 is the signal that the middleware let the request through.
	type caller struct {
		project string
		token   string
	}
	staff := func(codes ...string) caller {
		t.Helper()
		user := auth.Users{TenantID: auth.DevTenantID}
		user.ID = uuid.New()
		var project string
		if err := db.QueryRow(ctx, `INSERT INTO project (tenant_id, name, manager_id, visibility)
			VALUES ($1, 'App test exchange', $2, 'everyone') RETURNING id`, auth.DevTenantID, user.ID).Scan(&project); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			for _, table := range []string{"project_task", "project_task_dependency", "project_task_user",
				"project_milestone", "project_member", "project_stage"} {
				_, _ = db.Exec(ctx, `DELETE FROM `+table+` WHERE project_id = $1`, project)
			}
			_, _ = db.Exec(ctx, `DELETE FROM project WHERE id = $1`, project)
		})
		role := "app-test-exchange-" + uuid.NewString()
		var roleID uuid.UUID
		if err := db.QueryRow(ctx, `INSERT INTO roles (tenant_id, name) VALUES ($1, $2) RETURNING id`, auth.DevTenantID, role).Scan(&roleID); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_, _ = db.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, roleID)
			_, _ = db.Exec(ctx, `DELETE FROM roles WHERE id = $1`, roleID)
		})
		for _, code := range codes {
			grant(roleID, code)
		}
		token, err := auth.NewTokenService(testdb.Config(t)).IssueAccess(user, []string{role}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return caller{project: project, token: token}
	}

	postImport := func(who caller, action string) (int, []byte) {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		part, err := mw.CreateFormFile("file", "plan.gan")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte("not a plan")); err != nil {
			t.Fatal(err)
		}
		if err := mw.WriteField("keys", "task:any:progress"); err != nil {
			t.Fatal(err)
		}
		if err := mw.WriteField("base", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"); err != nil {
			t.Fatal(err)
		}
		if err := mw.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/project/"+who.project+"/exchange/gan/"+action, &buf)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+who.token)
		rec := httptest.NewRecorder()
		f.h.ServeHTTP(rec, req)
		return rec.Code, rec.Body.Bytes()
	}

	viewer := staff("project:project:read")
	writer := staff("project:project:read", "project:project:write")
	for _, action := range []string{"preview", "apply"} {
		if code, body := postImport(viewer, action); code != http.StatusForbidden || !bytes.Contains(body, []byte("FORBIDDEN")) {
			t.Errorf("POST %s as a read-only manager: %d %s, want the middleware's 403", action, code, body)
		}
		// The control: the same POST from a role holding the write gets through the
		// middleware, so the 403 above was the middleware and not the handler.
		if code, body := postImport(writer, action); code != http.StatusUnprocessableEntity || !bytes.Contains(body, []byte("INVALID_FILE")) {
			t.Errorf("POST %s as a manager with project:project:write: %d %s, want the handler's 422 INVALID_FILE", action, code, body)
		}
	}
}

// TestApp_POSRoutes: the fiscal tables answer reads but refuse every generic
// write with 405 IMMUTABLE, and the device routes need their own permission.
func TestApp_POSRoutes(t *testing.T) {
	c := buildApp(t)
	id := uuid.NewString()
	for _, tt := range []struct{ method, path string }{
		{http.MethodPost, "/api/v1/pos_ticket"},
		{http.MethodPut, "/api/v1/pos_ticket/" + id},
		{http.MethodDelete, "/api/v1/pos_event/" + id},
		{http.MethodPost, "/api/v1/pos_closure/" + id + "/restore"},
		{http.MethodPut, "/api/v1/pos_device/" + id},
		{http.MethodDelete, "/api/v1/pos_session/" + id},
	} {
		if code, body := c.do(tt.method, tt.path, map[string]any{}); code != http.StatusMethodNotAllowed || !bytes.Contains(body, []byte("IMMUTABLE")) {
			t.Errorf("%s %s: %d %s, want 405 IMMUTABLE", tt.method, tt.path, code, body)
		}
	}
	if code, body := c.do(http.MethodGet, "/api/v1/pos_ticket", nil); code != http.StatusOK || decode(t, body)["data"] == nil {
		t.Errorf("GET pos_ticket: %d %s, want 200 with data", code, body)
	}
	if code, body := c.do(http.MethodGet, "/api/v1/pos_device", nil); code != http.StatusOK {
		t.Errorf("GET pos_device: %d %s", code, body)
	}
	// The administrator close is mounted (an unknown session is a 404, never the 405 above).
	if code, body := c.do(http.MethodPost, "/api/v1/pos_session/"+id+"/close", map[string]any{}); code != http.StatusNotFound || bytes.Contains(body, []byte("IMMUTABLE")) {
		t.Errorf("POST pos_session/:id/close: %d %s, want 404", code, body)
	}
	if code, body := c.do(http.MethodGet, "/api/v1/pos/archive", nil); code == http.StatusNotFound || code >= 500 {
		t.Errorf("GET pos/archive: %d %s", code, body)
	}
	if code, _ := c.do(http.MethodGet, "/api/v1/settings/integrations/sumup", nil); code != http.StatusOK {
		t.Errorf("sumup settings: %d", code)
	}
	// Public callback: no JWT; an unknown payment is not an auth failure.
	anon := &client{t: t, h: c.h}
	if code, _ := anon.do(http.MethodPost, "/api/v1/public/pos/card_payments/"+id+"/notify", map[string]any{}); code == http.StatusUnauthorized || code == http.StatusMethodNotAllowed {
		t.Errorf("public notify not mounted: %d", code)
	}

	user := auth.Users{TenantID: auth.DevTenantID}
	user.ID = uuid.New()
	tok, err := auth.NewTokenService(testdb.Config(t)).IssueAccess(user, []string{"pos-no-rights-" + uuid.NewString()}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	c.token = tok
	if code, body := c.do(http.MethodPost, "/api/v1/pos/sync", map[string]any{}); code != http.StatusForbidden {
		t.Errorf("sync without pos:sync:write: %d %s, want 403", code, body)
	}
}

// TestApp_POSInactive: ActiveGateMiddleware can't see "pos" (no table), so the
// pos routes carry their own gate.
func TestApp_POSInactive(t *testing.T) {
	c := buildApp(t)
	ctx := context.Background()
	if _, err := c.a.modules.SetActive(ctx, "pos", false); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = c.a.modules.SetActive(ctx, "pos", true) })
	if code, body := c.do(http.MethodPost, "/api/v1/pos/sync", map[string]any{}); code != http.StatusForbidden || !bytes.Contains(body, []byte("MODULE_INACTIVE")) {
		t.Errorf("sync while inactive: %d %s, want 403 MODULE_INACTIVE", code, body)
	}
	anon := &client{t: t, h: c.h}
	if code, _ := anon.do(http.MethodPost, "/api/v1/public/pos/card_payments/"+uuid.NewString()+"/notify", map[string]any{}); code != http.StatusNotFound {
		t.Errorf("public notify while inactive: %d, want 404", code)
	}
}

// TestApp_StockRoutes: the warehouse stock overrides are mounted on the real routes.
func TestApp_StockRoutes(t *testing.T) {
	c := buildApp(t)
	ctx := context.Background()
	id := uuid.NewString()
	for _, tt := range []struct{ method, path string }{
		{http.MethodPost, "/api/v1/stock_quant"},
		{http.MethodPut, "/api/v1/stock_cost/" + id},
	} {
		if code, body := c.do(tt.method, tt.path, map[string]any{}); code != http.StatusMethodNotAllowed || !bytes.Contains(body, []byte("IMMUTABLE")) {
			t.Errorf("%s %s: %d %s, want 405 IMMUTABLE", tt.method, tt.path, code, body)
		}
	}
	if code, body := c.do(http.MethodPost, "/api/v1/stock_location", map[string]any{"name": "Till", "kind": "market"}); code != http.StatusUnprocessableEntity {
		t.Errorf("market location: %d %s, want 422", code, body)
	}
	code, body := c.do(http.MethodPost, "/api/v1/stock_location", map[string]any{"name": "app-test-" + id})
	if code != http.StatusCreated {
		t.Fatalf("location: %d %s", code, body)
	}
	loc := decode(t, body)["id"]
	t.Cleanup(func() { _, _ = c.a.db.DB.Exec(ctx, `DELETE FROM stock_location WHERE id::text = $1`, loc) })
	code, body = c.do(http.MethodPost, "/api/v1/stock_move", map[string]any{"move_type": "reception", "destination_location_id": loc})
	if code != http.StatusCreated {
		t.Fatalf("move: %d %s", code, body)
	}
	move := decode(t, body)
	t.Cleanup(func() { _, _ = c.a.db.DB.Exec(ctx, `DELETE FROM stock_move WHERE id::text = $1`, move["id"]) })
	if ref, _ := move["reference"].(string); !strings.HasPrefix(ref, "MV-") || move["status"] != "planned" {
		t.Errorf("move %v, want an MV- reference and status planned", move)
	}
}

// TestApp_StockLocationOwnership: a company a location is merely shared with
// (or not shared with at all) can neither share it onward nor rename, delete
// or redirect it; the dev admin (*:*:*) can.
func TestApp_StockLocationOwnership(t *testing.T) {
	c := buildApp(t)
	ctx := context.Background()
	db := c.a.db.DB
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	// Company B and a staff user of B holding the location/share rights only.
	b, user, role, roleID := uuid.New(), uuid.New(), "app-test-stock-"+uuid.NewString(), uuid.New()
	exec(`INSERT INTO company (id, tenant_id, name) VALUES ($1,$2,'App test B')`, b, auth.DevTenantID)
	exec(`INSERT INTO users (id, tenant_id, email, active_company_id) VALUES ($1,$2,$3,$4)`, user, auth.DevTenantID, user.String()+"@stock.test", b)
	exec(`INSERT INTO roles (id, tenant_id, name) VALUES ($1,$2,$3)`, roleID, auth.DevTenantID, role)
	var perms []uuid.UUID
	for _, t1 := range []string{"stock_location", "stock_location_company"} {
		for _, act := range []string{"read", "write", "delete"} {
			code := t1 + ":" + t1 + ":" + act
			var id uuid.UUID
			if err := db.QueryRow(ctx, `SELECT id FROM permissions WHERE code = $1 AND deleted_at IS NULL LIMIT 1`, code).Scan(&id); err != nil {
				if err := db.QueryRow(ctx, `INSERT INTO permissions (code) VALUES ($1) RETURNING id`, code).Scan(&id); err != nil {
					t.Fatal(err)
				}
				perms = append(perms, id)
			}
			exec(`INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)`, roleID, id)
		}
	}
	var wa, wb string
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM stock_location_company WHERE location_id::text IN ($1, $2)`, wa, wb)
		_, _ = db.Exec(ctx, `DELETE FROM stock_location WHERE id::text IN ($1, $2)`, wa, wb)
		_, _ = db.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, roleID)
		_, _ = db.Exec(ctx, `DELETE FROM roles WHERE id = $1`, roleID)
		_, _ = db.Exec(ctx, `DELETE FROM permissions WHERE id = ANY($1)`, perms)
		_, _ = db.Exec(ctx, `DELETE FROM users WHERE id = $1`, user)
		_, _ = db.Exec(ctx, `DELETE FROM company WHERE id = $1`, b)
	})
	staffUser := auth.Users{TenantID: auth.DevTenantID}
	staffUser.ID = user
	token, err := auth.NewTokenService(testdb.Config(t)).IssueAccess(staffUser, []string{role}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	staff := &client{t: t, h: c.h, token: token}

	// WA: the admin's (default company's) warehouse. WB: B's own warehouse.
	code, body := c.do(http.MethodPost, "/api/v1/stock_location", map[string]any{"name": "app-test-WA"})
	if code != http.StatusCreated {
		t.Fatalf("WA: %d %s", code, body)
	}
	wa = decode(t, body)["id"].(string)
	code, body = staff.do(http.MethodPost, "/api/v1/stock_location", map[string]any{"name": "app-test-WB"})
	if code != http.StatusCreated {
		t.Fatalf("WB: %d %s", code, body)
	}
	wb = decode(t, body)["id"].(string)
	var defaultCompany string
	if err := db.QueryRow(ctx, `SELECT id::text FROM company WHERE tenant_id = $1 AND is_default AND deleted_at IS NULL`, auth.DevTenantID).Scan(&defaultCompany); err != nil {
		t.Fatal(err)
	}

	// B can't share the default company's warehouse with itself.
	if code, body := staff.do(http.MethodPost, "/api/v1/stock_location_company", map[string]any{"location_id": wa, "company_id": b}); code != http.StatusUnprocessableEntity {
		t.Errorf("B shares WA with itself: %d %s, want 422", code, body)
	}
	// The admin shares WA with B; B now sees it but doesn't own it.
	code, body = c.do(http.MethodPost, "/api/v1/stock_location_company", map[string]any{"location_id": wa, "company_id": b})
	if code != http.StatusCreated {
		t.Fatalf("admin shares WA: %d %s", code, body)
	}
	share := decode(t, body)["id"].(string)
	for _, tt := range []struct {
		method, path string
		body         any
	}{
		{http.MethodPut, "/api/v1/stock_location/" + wa, map[string]any{"name": "taken"}},
		{http.MethodDelete, "/api/v1/stock_location/" + wa, nil},
		{http.MethodPost, "/api/v1/stock_location_company", map[string]any{"location_id": wa, "company_id": defaultCompany}},
		{http.MethodPut, "/api/v1/stock_location_company/" + share, map[string]any{"company_id": defaultCompany}},
		{http.MethodDelete, "/api/v1/stock_location_company/" + share, nil},
	} {
		if code, body := staff.do(tt.method, tt.path, tt.body); code != http.StatusForbidden {
			t.Errorf("B %s %s: %d %s, want 403", tt.method, tt.path, code, body)
		}
	}
	// A share never moves to another location, even for the admin.
	if code, body := c.do(http.MethodPut, "/api/v1/stock_location_company/"+share, map[string]any{"location_id": wb}); code != http.StatusUnprocessableEntity {
		t.Errorf("admin moves the share: %d %s, want 422", code, body)
	}
	// The admin manages B's warehouse it doesn't own: share it with the default company.
	if code, body := c.do(http.MethodPost, "/api/v1/stock_location_company", map[string]any{"location_id": wb, "company_id": defaultCompany}); code != http.StatusCreated {
		t.Errorf("admin shares WB: %d %s, want 201", code, body)
	}
	// B owns WB: it renames it.
	if code, body := staff.do(http.MethodPut, "/api/v1/stock_location/"+wb, map[string]any{"name": "app-test-WB2"}); code != http.StatusOK {
		t.Errorf("B renames WB: %d %s", code, body)
	}
}
