package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/pictures"
	"core/internal/teams"
	"core/internal/testdb"
	"core/internal/types"

	"github.com/google/uuid"
)

func TestApp_MCPMount(t *testing.T) {
	// MCPAllowWrites pinned: the local config may enable it, and this test asserts the read-only tool set.
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled, cfg.MCPAllowWrites = true, false })
	code, body := c.do("POST", "/api/v1/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
	// Missing MCP Accept is rejected by the SDK, demonstrating that the route
	// reached the MCP handler through the fully built application's JWT layer.
	if code != 400 {
		t.Fatalf("MCP content negotiation: %d %s", code, body)
	}
	req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	var rpc map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &rpc); err != nil || rec.Code != 200 || rpc["result"] == nil ||
		!strings.Contains(rec.Body.String(), "eerp_get_project") || strings.Contains(rec.Body.String(), "eerp_write_operation") {
		t.Fatalf("MCP tools: %d %s (%v)", rec.Code, rec.Body.String(), err)
	}
	c.token = ""
	if code, _ := c.do("POST", "/api/v1/mcp", map[string]any{}); code != 401 {
		t.Fatalf("MCP authentication: %d", code)
	}
}

// TestApp_MCPOAuth runs an OAuth client through the real app (ADR-043): a
// dynamically registered client, the consent call as the signed-in admin, the
// code exchange, then MCP calls with the "mcp" audience token — including one
// that re-enters the API, which must accept the token there too.
func TestApp_MCPOAuth(t *testing.T) {
	const issuer, redirect = "https://erp.test", "https://claude.ai/api/mcp/auth_callback"
	const verifier = "verifier-0123456789-0123456789-0123456789-abcdef"
	c := buildAppWith(t, func(cfg *types.Config) {
		cfg.MCPEnabled, cfg.MCPAllowWrites, cfg.MCPOAuthIssuer = true, false, issuer
	})
	t.Cleanup(func() {
		_, _ = c.a.db.DB.Exec(context.Background(), `DELETE FROM oauth_grant WHERE client_name = 'App test'`)
		_, _ = c.a.db.DB.Exec(context.Background(), `DELETE FROM oauth_client WHERE name = 'App test'`)
	})
	mcpCall := func(token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		c.h.ServeHTTP(rec, req)
		return rec
	}

	// No token: the 401 tells the client where to sign in.
	if rec := mcpCall("", `{}`); rec.Code != 401 || rec.Header().Get("WWW-Authenticate") !=
		`Bearer resource_metadata="`+issuer+`/.well-known/oauth-protected-resource/api/v1/mcp"` {
		t.Fatalf("anonymous MCP: %d %q", rec.Code, rec.Header().Get("WWW-Authenticate"))
	}
	if code, body := c.do("GET", "/.well-known/oauth-authorization-server", nil); code != 200 || !strings.Contains(string(body), `"client_id_metadata_document_supported":true`) {
		t.Fatalf("metadata: %d %s", code, body)
	}

	code, body := c.do("POST", "/api/v1/oauth/register", map[string]any{"redirect_uris": []string{redirect}, "client_name": "App test"})
	if code != 201 {
		t.Fatalf("register: %d %s", code, body)
	}
	clientID := decode(t, body)["client_id"].(string)
	sum := sha256.Sum256([]byte(verifier))
	code, body = c.do("POST", "/api/v1/oauth/authorize", map[string]any{"approve": true, "params": map[string]string{
		"client_id": clientID, "redirect_uri": redirect, "response_type": "code", "state": "s",
		"code_challenge": base64.RawURLEncoding.EncodeToString(sum[:]), "code_challenge_method": "S256"}})
	if code != 200 {
		t.Fatalf("authorize: %d %s", code, body)
	}
	to, _ := url.Parse(decode(t, body)["redirect_to"].(string))
	form := url.Values{"grant_type": {"authorization_code"}, "client_id": {clientID}, "code": {to.Query().Get("code")},
		"code_verifier": {verifier}, "redirect_uri": {redirect}}
	req := httptest.NewRequest("POST", "/api/v1/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("token: %d %s", rec.Code, rec.Body)
	}
	mcpToken := decode(t, rec.Body.Bytes())["access_token"].(string)

	// The MCP token reads business data through MCP (eerp_read_operation re-enters the API)...
	rec = mcpCall(mcpToken, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_read_operation","arguments":{"operation":"GET /api/v1/notifications"}}}`)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), `"isError":true`) || !strings.Contains(rec.Body.String(), `\"unread\"`) {
		t.Fatalf("MCP read with the OAuth token: %d %s", rec.Code, rec.Body)
	}
	// ...but is no ERP session.
	erp := c.token
	c.token = mcpToken
	if code, _ := c.do("GET", "/api/v1/me/preferences", nil); code != 403 {
		t.Errorf("MCP token on an ERP route: %d, want 403", code)
	}
	c.token = erp

	// Revoking the app ends the token at once.
	code, body = c.do("GET", "/api/v1/oauth/grants", nil)
	grants, _ := decode(t, body)["data"].([]any)
	if code != 200 || len(grants) == 0 {
		t.Fatalf("grants: %d %s", code, body)
	}
	for _, g := range grants {
		if g.(map[string]any)["client_name"] == "App test" {
			if code, _ := c.do("DELETE", "/api/v1/oauth/grants/"+g.(map[string]any)["id"].(string), nil); code != 204 {
				t.Fatalf("revoke: %d", code)
			}
		}
	}
	if rec := mcpCall(mcpToken, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`); rec.Code != 401 || rec.Header().Get("WWW-Authenticate") == "" {
		t.Errorf("revoked token: %d %q", rec.Code, rec.Header().Get("WWW-Authenticate"))
	}
}

// TestApp_TeamsDownloadLinkRoutes: the link download route is mounted behind the
// JWT (an unknown token is the generic 404), and the link routes are MCP operations.
func TestApp_TeamsDownloadLinkRoutes(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled = true })
	if !pictures.S3Configured(c.a.cfg) {
		t.Skip("teams file routes need s3_*")
	}
	if code, body := c.do("GET", "/api/v1/teams/links/unknown/download", nil); code != 404 || !strings.Contains(string(body), "No such file.") {
		t.Fatalf("unknown token: %d %s", code, body)
	}
	token := c.token
	c.token = ""
	if code, _ := c.do("GET", "/api/v1/teams/links/unknown/download", nil); code != 401 {
		t.Fatalf("anonymous: %d", code)
	}
	// The public route answers anonymously, with the same 404 for an unknown token.
	if code, body := c.do("GET", "/api/v1/file-links/unknown", nil); code != 404 || string(body) != teams.LinkGoneText {
		t.Fatalf("public unknown token: %d %s", code, body)
	}
	c.token = token
	req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"links"}}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if !strings.Contains(rec.Body.String(), "GET /api/v1/teams/files/:file/links") ||
		!strings.Contains(rec.Body.String(), "GET /api/v1/teams/links/:token/download") ||
		strings.Contains(rec.Body.String(), "/api/v1/file-links") {
		t.Fatalf("MCP operations: %d %s", rec.Code, rec.Body.String())
	}
}

// TestApp_PublicLinkDownload goes through the real app end to end: a team, an
// uploaded file, a public link, then an anonymous download through the
// anonymous group's own middlewares (rate limiter, gate, logging).
func TestApp_PublicLinkDownload(t *testing.T) {
	c := buildApp(t)
	if !pictures.S3Configured(c.a.cfg) {
		t.Skip("teams file routes need s3_*")
	}
	// CI's config names s3_* but runs no Garage: skip like pictures' devStore.
	if u, err := url.Parse(c.a.cfg.S3Endpoint); err != nil {
		t.Fatalf("parse s3_endpoint: %v", err)
	} else if conn, err := net.DialTimeout("tcp", u.Host, time.Second); err != nil {
		t.Skipf("garage unreachable at %s", u.Host)
	} else {
		_ = conn.Close()
	}
	code, body := c.do("POST", "/api/v1/teams", map[string]string{"name": "links-" + t.Name()})
	team, _ := decode(t, body)["id"].(string)
	if code != 201 || team == "" {
		t.Fatalf("create team: %d %s", code, body)
	}
	t.Cleanup(func() { c.do("DELETE", "/api/v1/teams/"+team, nil) })

	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	fw, _ := w.CreateFormFile("file", "hello.txt")
	_, _ = fw.Write([]byte("hello world"))
	_ = w.Close()
	req := httptest.NewRequest("POST", "/api/v1/teams/"+team+"/files", &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	file, _ := decode(t, rec.Body.Bytes())["id"].(string)
	if rec.Code != 201 || file == "" {
		t.Fatalf("upload: %d %s", rec.Code, rec.Body)
	}

	expires := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	code, body = c.do("POST", "/api/v1/teams/files/"+file+"/links", map[string]any{"expires_at": expires, "public": true})
	url, _ := decode(t, body)["url"].(string)
	if code != 201 || !strings.HasPrefix(url, "/api/v1/file-links/") {
		t.Fatalf("create link: %d %s", code, body)
	}
	c.token = ""
	code, hdr, got := c.getFile(url)
	if code != 200 || string(got) != "hello world" || hdr.Get("Cache-Control") != "private, no-store" {
		t.Fatalf("anonymous download: %d %v %s", code, hdr, got)
	}
}

// TestApp_MCPPOS: the till's device-only routes are not MCP operations, while
// the POS tables stay readable through the model catalog.
func TestApp_MCPPOS(t *testing.T) {
	// Writes on: the admin close is a write operation, listed only when MCP allows writes
	// (the local dev config does, CI's doesn't).
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled = true; cfg.MCPAllowWrites = true })
	call := func(args string) string {
		req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(args))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+c.token)
		rec := httptest.NewRecorder()
		c.h.ServeHTTP(rec, req)
		return rec.Body.String()
	}
	if got := call(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_models","arguments":{}}}`); !strings.Contains(got, "pos_ticket") {
		t.Errorf("pos_ticket missing from the model catalog: %s", got)
	}
	if got := call(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"pos","limit":200}}}`); strings.Contains(got, "/api/v1/pos/") {
		t.Errorf("a /api/v1/pos/ route is an MCP operation: %s", got)
	}
	if got := call(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"pos_session","limit":200}}}`); !strings.Contains(got, "/api/v1/pos_session/:id/close") {
		t.Errorf("the administrator close is not an MCP operation: %s", got)
	}
}

// TestApp_MCPCron: code crons (ADR-046) through MCP — their routes are
// operations, the compiled build table is not a model, the build fields are
// read-only, and building without cron:code:write is refused by the API.
func TestApp_MCPCron(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled = true; cfg.MCPAllowWrites = true })
	call := func(token, args string) string {
		req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(args))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		c.h.ServeHTTP(rec, req)
		return rec.Body.String()
	}
	ops := call(c.token, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"cron","limit":200}}}`)
	for _, op := range []string{"POST /api/v1/cron/:id/lint", "POST /api/v1/cron/:id/build", "POST /api/v1/cron/:id/execute", "DELETE /api/v1/cron/:id"} {
		if !strings.Contains(ops, op) {
			t.Errorf("%s is not an MCP operation", op)
		}
	}
	settingsOps := call(c.token, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"settings/cron","limit":20}}}`)
	if !strings.Contains(settingsOps, "GET /api/v1/settings/cron") || !strings.Contains(settingsOps, "PUT /api/v1/settings/cron") {
		t.Errorf("cron limits are not MCP operations: %s", settingsOps)
	}
	if got := call(c.token, `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"eerp_list_models","arguments":{"limit":200}}}`); strings.Contains(got, "cron_build") || !strings.Contains(got, `cron_history`) {
		t.Errorf("model list: cron_build must be absent, cron_history present: %s", got)
	}
	model := call(c.token, `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"eerp_describe_model","arguments":{"model":"cron"}}}`)
	for _, f := range []string{"build_status", "build_output", "built_at"} {
		if !regexp.MustCompile(`\\"name\\":\\"` + f + `\\"[^}]*\\"read_only\\":true`).MatchString(model) {
			t.Errorf("cron.%s is not read-only in the MCP schema: %s", f, model)
		}
	}

	// A role with cron:cron:write but not cron:code:write.
	ctx := context.Background()
	db := c.a.db.DB
	var permID, roleID uuid.UUID
	if err := db.QueryRow(ctx, `SELECT id FROM permissions WHERE code = 'cron:cron:write' AND deleted_at IS NULL LIMIT 1`).Scan(&permID); err != nil {
		t.Fatal(err)
	}
	role := "mcp-cron-" + uuid.NewString()[:8]
	if err := db.QueryRow(ctx, `INSERT INTO roles (tenant_id, name) VALUES ($1, $2) RETURNING id`, auth.DevTenantID, role).Scan(&roleID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, roleID)
		_, _ = db.Exec(ctx, `DELETE FROM roles WHERE id = $1`, roleID)
	})
	if _, err := db.Exec(ctx, `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)`, roleID, permID); err != nil {
		t.Fatal(err)
	}
	code, body := c.do("POST", "/api/v1/cron", map[string]any{"name": "mcp code cron", "kind": "code", "code": "package main"})
	if code != 201 {
		t.Fatalf("create code cron: %d %s", code, body)
	}
	id := decode(t, body)["id"].(string)
	t.Cleanup(func() { _, _ = db.Exec(ctx, `DELETE FROM cron WHERE id = $1`, id) })
	user := auth.Users{TenantID: auth.DevTenantID}
	user.ID = uuid.New()
	token, err := auth.NewTokenService(testdb.Config(t)).IssueAccess(user, []string{role}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := call(token, `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"eerp_write_operation","arguments":{"operation":"POST /api/v1/cron/:id/build","path_params":{"id":"`+id+`"}}}}`)
	if !strings.Contains(got, `\"status\":403`) && !strings.Contains(got, `"status":403`) {
		t.Errorf("build without cron:code:write through MCP: %s", got)
	}
}

// TestApp_MCPModulePurges: the module data purge routes are admitted through
// the real app's operation catalog.
func TestApp_MCPModulePurges(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled = true; cfg.MCPAllowWrites = true })
	req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"module_purges","limit":50}}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	for _, op := range []string{"GET /api/v1/module_purges", "POST /api/v1/module_purges", "DELETE /api/v1/module_purges/:id", "GET /api/v1/module_purges/settings"} {
		if !strings.Contains(rec.Body.String(), op) {
			t.Errorf("%s is not an MCP operation: %s", op, rec.Body.String())
		}
	}
}

// Price lists (#112) reach MCP: the three tables as models, the pricing
// fields on quotes, the line's read-only price trace, and Update prices.
func TestApp_MCPPriceLists(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled = true; cfg.MCPAllowWrites = true })
	call := func(args string) string {
		req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(args))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+c.token)
		rec := httptest.NewRecorder()
		c.h.ServeHTTP(rec, req)
		return rec.Body.String()
	}
	models := call(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_models","arguments":{"search":"price_list","limit":50}}}`)
	for _, m := range []string{"price_list", "price_list_client", "price_list_item"} {
		if !strings.Contains(models, `\"`+m+`\"`) {
			t.Errorf("model %s missing", m)
		}
	}
	quote := call(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"eerp_describe_model","arguments":{"model":"quote"}}}`)
	for _, f := range []string{"delivery_date", "pricing_date"} {
		if !strings.Contains(quote, `\"name\":\"`+f+`\"`) {
			t.Errorf("quote.%s missing", f)
		}
	}
	line := call(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"eerp_describe_model","arguments":{"model":"account_move_line"}}}`)
	for _, f := range []string{"price_list_id", "price_locked"} {
		if !regexp.MustCompile(`\\"name\\":\\"` + f + `\\"[^}]*\\"read_only\\":true`).MatchString(line) {
			t.Errorf("account_move_line.%s is not read-only in the MCP schema", f)
		}
	}
	ops := call(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"reprice","limit":20}}}`)
	for _, op := range []string{"POST /api/v1/quote/:id/reprice", "POST /api/v1/account_move/:id/reprice"} {
		if !strings.Contains(ops, op) {
			t.Errorf("%s is not an MCP operation", op)
		}
	}
	recalc := call(`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"recalculate","limit":20}}}`)
	if !strings.Contains(recalc, "POST /api/v1/quote/:id/recalculate") {
		t.Error("POST /api/v1/quote/:id/recalculate is not an MCP operation")
	}
}

// TestApp_MCPCacheStats: the read cache statistics are a read-only MCP operation.
func TestApp_MCPCacheStats(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled = true })
	req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"cache"}}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if !strings.Contains(rec.Body.String(), "GET /api/v1/cache/stats") {
		t.Fatalf("MCP operations: %d %s", rec.Code, rec.Body.String())
	}
}

// The password policy settings are MCP operations; the anonymous read is not.
func TestApp_MCPPasswordPolicy(t *testing.T) {
	// Writes pinned on: CI's config hides write operations, and the PUT must be listed.
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled, cfg.MCPAllowWrites = true, true })
	req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"password_policy","limit":200}}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, "GET /api/v1/settings/auth/password_policy") ||
		!strings.Contains(body, "PUT /api/v1/settings/auth/password_policy") ||
		strings.Contains(body, "/api/v1/auth/password_policy") {
		t.Fatalf("MCP operations: %d %s", rec.Code, body)
	}
}

// Teams to-do lists (#116) are MCP operations under the admitted teams root.
func TestApp_MCPTodoLists(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled, cfg.MCPAllowWrites = true, true })
	req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"todo","limit":200}}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+c.token)
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	for _, op := range []string{"GET /api/v1/teams/todo_lists", "POST /api/v1/teams/:id/todo_lists",
		"POST /api/v1/teams/todo_lists/:list/items", "PUT /api/v1/teams/todo_items/:item", "DELETE /api/v1/teams/todo_lists/:list"} {
		if !strings.Contains(rec.Body.String(), op) {
			t.Errorf("%s is not an MCP operation: %d %s", op, rec.Code, rec.Body.String())
		}
	}
}

// Stock movements: validate/cancel are MCP operations under the stock_move CRUD
// root, and a caller with read but not stock_move:stock_move:write is refused by the API.
func TestApp_MCPStockMoves(t *testing.T) {
	c := buildAppWith(t, func(cfg *types.Config) { cfg.MCPEnabled, cfg.MCPAllowWrites = true, true })
	call := func(token, args string) string {
		req := httptest.NewRequest("POST", "/api/v1/mcp", bytes.NewBufferString(args))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		c.h.ServeHTTP(rec, req)
		return rec.Body.String()
	}
	ops := call(c.token, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"eerp_list_operations","arguments":{"search":"stock_move","limit":200}}}`)
	for _, op := range []string{"POST /api/v1/stock_move/:id/validate", "POST /api/v1/stock_move/:id/cancel"} {
		if !strings.Contains(ops, op) {
			t.Errorf("%s is not an MCP operation: %s", op, ops)
		}
	}

	ctx := context.Background()
	db := c.a.db.DB
	var permID, roleID uuid.UUID
	if err := db.QueryRow(ctx, `SELECT id FROM permissions WHERE code = 'stock_move:stock_move:read' AND deleted_at IS NULL LIMIT 1`).Scan(&permID); err != nil {
		t.Fatal(err)
	}
	role := "mcp-stock-" + uuid.NewString()[:8]
	if err := db.QueryRow(ctx, `INSERT INTO roles (tenant_id, name) VALUES ($1, $2) RETURNING id`, auth.DevTenantID, role).Scan(&roleID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, roleID)
		_, _ = db.Exec(ctx, `DELETE FROM roles WHERE id = $1`, roleID)
	})
	if _, err := db.Exec(ctx, `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)`, roleID, permID); err != nil {
		t.Fatal(err)
	}
	user := auth.Users{TenantID: auth.DevTenantID}
	user.ID = uuid.New()
	token, err := auth.NewTokenService(testdb.Config(t)).IssueAccess(user, []string{role}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := call(token, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"eerp_write_operation","arguments":{"operation":"POST /api/v1/stock_move/:id/validate","path_params":{"id":"`+uuid.NewString()+`"}}}}`)
	if !strings.Contains(got, `\"status\":403`) && !strings.Contains(got, `"status":403`) {
		t.Errorf("validate without stock_move:stock_move:write through MCP: %s", got)
	}
}
