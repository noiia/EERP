package auth_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	authmw "core/internal/middleware"
	"core/internal/testdb"
	"core/internal/types"
	_ "core/modules/auth" // registers the auth module for testdb.MigrateModules
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
	"golang.org/x/crypto/bcrypt"
)

// seedCatalogEntity is a throwaway table registered purely so
// orm.ExposedRoutePrefixes() (SeedDefaultRoles' Admin-role catalog) has
// something deterministic to iterate in this test binary — internal/auth's
// own tests never load core/modules/all, so no real module registers
// anything here otherwise. Registering it has no effect beyond adding one
// name to the in-memory registry: RoleViewPermission.Entity is a bare string
// column, never FK-checked against a real table.
type seedCatalogEntity struct {
	model.BaseModel
}

func init() {
	if err := orm.Register[seedCatalogEntity](); err != nil {
		panic(err)
	}
}

func integrationSetup(t *testing.T) (*orm.App, *types.Config) {
	t.Helper()
	cfg := &types.Config{
		MasterPassword:    "integration-test-key-at-least-32!",
		AccessTTLSeconds:  3600,
		RefreshTTLSeconds: 604800,
	}
	app := testdb.Open(t)

	// The real auth schema (tables, join tables, unique indexes), as boot creates it.
	testdb.MigrateModules(t, app, "auth")

	return app, cfg
}

// newTenant returns a fresh tenant id and deletes every row seeded under it when
// the test ends. Scoped on purpose: the suite may run against a live dev DB
// (testdb derives it from CONFIG), so a blanket DELETE FROM users would wipe
// real accounts.
func newTenant(t *testing.T, app *orm.App) uuid.UUID {
	t.Helper()
	tenantID := uuid.New()
	t.Cleanup(func() {
		ctx := context.Background()
		for _, sql := range []string{
			`DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE tenant_id = $1)`,
			`DELETE FROM role_view_permission_right WHERE tenant_id = $1`,
			`DELETE FROM role_view_permission WHERE tenant_id = $1`,
			`DELETE FROM account_role_types WHERE tenant_id = $1`,
			`DELETE FROM role_belongs WHERE tenant_id = $1`,
			`DELETE FROM user_roles WHERE tenant_id = $1`,
			`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1)`,
			`DELETE FROM users WHERE tenant_id = $1`,
			`DELETE FROM roles WHERE tenant_id = $1`,
		} {
			if _, err := app.DB.Exec(ctx, sql, tenantID); err != nil {
				t.Errorf("cleanup tenant %s: %v", tenantID, err)
			}
		}
	})
	return tenantID
}

func seedUser(t *testing.T, db *orm.DB, email, password string, tenantID uuid.UUID) uuid.UUID {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("bcrypt: %v", err)
	}
	var id uuid.UUID
	if err := db.QueryRow(context.Background(),
		`INSERT INTO users (tenant_id, email, password_hash) VALUES ($1, $2, $3) RETURNING id`,
		tenantID, email, string(hash),
	).Scan(&id); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	return id
}

func seedRoleWithPermission(t *testing.T, db *orm.DB, userID uuid.UUID, tenantID uuid.UUID, permCode string) {
	t.Helper()
	ctx := context.Background()

	var roleID uuid.UUID
	if err := db.QueryRow(ctx,
		`INSERT INTO roles (tenant_id, name, description) VALUES ($1, $2, $3) RETURNING id`,
		tenantID, "test-role", "integration test role",
	).Scan(&roleID); err != nil {
		t.Fatalf("seed role: %v", err)
	}

	// Permission codes are unique (among live rows) and global — "*:*:*" already
	// exists once the default admin is seeded — so reuse an existing row, and
	// delete the permission afterwards only if this test created it.
	var permID uuid.UUID
	created := true
	err := db.QueryRow(ctx,
		`INSERT INTO permissions (code, description, module) VALUES ($1, $2, $3)
		 ON CONFLICT (code) WHERE deleted_at IS NULL DO NOTHING RETURNING id`,
		permCode, "test permission", strings.SplitN(permCode, ":", 2)[0],
	).Scan(&permID)
	if errors.Is(err, pgx.ErrNoRows) {
		created = false
		err = db.QueryRow(ctx, `SELECT id FROM permissions WHERE code = $1 AND deleted_at IS NULL`, permCode).Scan(&permID)
	}
	if err != nil {
		t.Fatalf("seed permission: %v", err)
	}
	t.Cleanup(func() {
		_, _ = db.Exec(context.Background(), `DELETE FROM role_permissions WHERE permission_id = $1 AND role_id = $2`, permID, roleID)
		if created {
			_, _ = db.Exec(context.Background(), `DELETE FROM permissions WHERE id = $1`, permID)
		}
	})

	if _, err := db.Exec(ctx, `INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES ($1, $2, $3)`, tenantID, userID, roleID); err != nil {
		t.Fatalf("seed user_role: %v", err)
	}
	if _, err := db.Exec(ctx, `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)`, roleID, permID); err != nil {
		t.Fatalf("seed role_permission: %v", err)
	}
}

// seedRole creates a role with the given technical name (empty = untagged)
// and assigns it directly to userID. Returns the role id, for wiring
// role_belongs edges in tests.
func seedRole(t *testing.T, db *orm.DB, userID, tenantID uuid.UUID, technicalName string) uuid.UUID {
	t.Helper()
	var roleID uuid.UUID
	if err := db.QueryRow(context.Background(),
		`INSERT INTO roles (tenant_id, name, technical_name) VALUES ($1, $2, NULLIF($3, '')) RETURNING id`,
		tenantID, "role-"+technicalName, technicalName,
	).Scan(&roleID); err != nil {
		t.Fatalf("seed role %q: %v", technicalName, err)
	}
	if _, err := db.Exec(context.Background(),
		`INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES ($1, $2, $3)`, tenantID, userID, roleID,
	); err != nil {
		t.Fatalf("seed user_role for %q: %v", technicalName, err)
	}
	return roleID
}

func seedBelongs(t *testing.T, db *orm.DB, tenantID, roleID, belongsToRoleID uuid.UUID) {
	t.Helper()
	if _, err := db.Exec(context.Background(),
		`INSERT INTO role_belongs (tenant_id, role_id, belongs_to_role_id) VALUES ($1, $2, $3)`,
		tenantID, roleID, belongsToRoleID,
	); err != nil {
		t.Fatalf("seed role_belongs: %v", err)
	}
}

func buildTestStack(app *orm.App, cfg *types.Config) (*echo.Echo, *auth.Handler) {
	tokenSvc := auth.NewTokenService(cfg)
	refreshStore := auth.NewRefreshStore(app.DB)
	userRepo := auth.NewUserRepository(app.DB)
	permRepo := auth.NewPermissionRepository(app.DB)
	handler := auth.NewHandler(userRepo, tokenSvc, refreshStore, permRepo)

	e := echo.New()
	e.Use(echo.WrapMiddleware(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set(echo.HeaderXRequestID, "test-req-id")
			next.ServeHTTP(w, r)
		})
	}))

	authGroup := e.Group("/api/v1/auth")
	authGroup.POST("/login", handler.Login)
	authGroup.POST("/refresh", handler.Refresh)
	authGroup.POST("/logout", handler.Logout)

	jwtMw := authmw.JWTMiddleware(tokenSvc)
	permMw := authmw.PermissionMiddleware(permRepo)
	api := e.Group("/api/v1", jwtMw, permMw)
	api.GET("/products", func(c *echo.Context) error {
		return c.JSON(http.StatusOK, map[string]string{"ok": "true"})
	})

	return e, handler
}

// ── Integration tests ─────────────────────────────────────────────────────────

func TestIntegration_Login_ValidCredentials(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	seedUser(t, app.DB, "alice@example.com", "hunter2", tenantID)

	e, _ := buildTestStack(app, cfg)

	body := `{"email":"alice@example.com","password":"hunter2"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("login status = %d; body = %s", rec.Code, rec.Body.String())
	}
	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, ok := resp["access_token"]; !ok {
		t.Error("missing access_token")
	}
}

func TestIntegration_Login_WrongPassword_SameAs_UnknownEmail(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	seedUser(t, app.DB, "bob@example.com", "correct", tenantID)

	e, _ := buildTestStack(app, cfg)

	doLogin := func(email, password string) (int, string) {
		body := `{"email":"` + email + `","password":"` + password + `"}`
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		var resp map[string]any
		json.Unmarshal(rec.Body.Bytes(), &resp) //nolint:errcheck
		msg := ""
		if e2, ok := resp["error"].(map[string]any); ok {
			msg, _ = e2["message"].(string)
		}
		return rec.Code, msg
	}

	codeWrong, msgWrong := doLogin("bob@example.com", "wrong")
	codeUnknown, msgUnknown := doLogin("ghost@example.com", "wrong")

	if codeWrong != http.StatusUnauthorized || codeUnknown != http.StatusUnauthorized {
		t.Errorf("both must be 401: wrong=%d unknown=%d", codeWrong, codeUnknown)
	}
	if msgWrong != msgUnknown {
		t.Errorf("messages must match (anti-enumeration): wrong=%q unknown=%q", msgWrong, msgUnknown)
	}
}

func TestIntegration_PasswordHash_NeverInResponse(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	seedUser(t, app.DB, "carol@example.com", "secret", tenantID)

	e, _ := buildTestStack(app, cfg)

	body := `{"email":"carol@example.com","password":"secret"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if strings.Contains(rec.Body.String(), "password_hash") || strings.Contains(rec.Body.String(), "$2a$") {
		t.Error("password_hash leaked in response")
	}
}

func TestIntegration_Refresh_ValidCookie(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	seedUser(t, app.DB, "dave@example.com", "pass", tenantID)

	e, _ := buildTestStack(app, cfg)

	// Login to get the refresh cookie.
	loginBody := `{"email":"dave@example.com","password":"pass"}`
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(loginBody))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	e.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", loginRec.Code, loginRec.Body.String())
	}

	var refreshCookie *http.Cookie
	for _, c := range loginRec.Result().Cookies() {
		if c.Name == "refresh_token" {
			refreshCookie = c
		}
	}
	if refreshCookie == nil {
		t.Fatal("no refresh_token cookie after login")
	}

	// Use the cookie to refresh.
	refreshReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", nil)
	refreshReq.AddCookie(refreshCookie)
	refreshRec := httptest.NewRecorder()
	e.ServeHTTP(refreshRec, refreshReq)

	if refreshRec.Code != http.StatusOK {
		t.Fatalf("refresh status = %d; body = %s", refreshRec.Code, refreshRec.Body.String())
	}
	var resp map[string]any
	json.Unmarshal(refreshRec.Body.Bytes(), &resp) //nolint:errcheck
	if _, ok := resp["access_token"]; !ok {
		t.Error("missing access_token in refresh response")
	}
}

func TestIntegration_Refresh_RevokedToken_Returns401(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	seedUser(t, app.DB, "eve@example.com", "pass", tenantID)

	e, _ := buildTestStack(app, cfg)

	// Login.
	loginBody := `{"email":"eve@example.com","password":"pass"}`
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(loginBody))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	e.ServeHTTP(loginRec, loginReq)

	var cookie *http.Cookie
	for _, c := range loginRec.Result().Cookies() {
		if c.Name == "refresh_token" {
			cookie = c
		}
	}

	// Logout (revokes the token).
	logoutReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	logoutReq.AddCookie(cookie)
	logoutRec := httptest.NewRecorder()
	e.ServeHTTP(logoutRec, logoutReq)

	// Try to use the now-revoked cookie.
	refreshReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", nil)
	refreshReq.AddCookie(cookie)
	refreshRec := httptest.NewRecorder()
	e.ServeHTTP(refreshRec, refreshReq)

	if refreshRec.Code != http.StatusUnauthorized {
		t.Errorf("expected 401 for revoked token, got %d", refreshRec.Code)
	}
}

func TestIntegration_Logout_Returns204(t *testing.T) {
	app, cfg := integrationSetup(t)
	e, _ := buildTestStack(app, cfg)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Errorf("status = %d, want 204", rec.Code)
	}
}

func TestIntegration_ProtectedRoute_NoToken_Returns401(t *testing.T) {
	app, cfg := integrationSetup(t)
	e, _ := buildTestStack(app, cfg)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/products", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
}

func TestIntegration_ProtectedRoute_ValidToken_NoPermission_Returns403(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	userID := seedUser(t, app.DB, "frank@example.com", "pass", tenantID)
	// Role with write-only permission — no "products:read".
	seedRoleWithPermission(t, app.DB, userID, tenantID, "inventory:items:write")

	e, _ := buildTestStack(app, cfg)

	// Login to get access token.
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(`{"email":"frank@example.com","password":"pass"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	e.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d", loginRec.Code)
	}
	var loginResp map[string]any
	json.Unmarshal(loginRec.Body.Bytes(), &loginResp) //nolint:errcheck
	accessToken, _ := loginResp["access_token"].(string)

	// Access protected route.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/products", nil)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Errorf("status = %d, want 403", rec.Code)
	}
}

func TestIntegration_ProtectedRoute_SuperAdmin_Returns200(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	userID := seedUser(t, app.DB, "grace@example.com", "pass", tenantID)
	seedRoleWithPermission(t, app.DB, userID, tenantID, "*:*:*")

	e, _ := buildTestStack(app, cfg)

	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(`{"email":"grace@example.com","password":"pass"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	e.ServeHTTP(loginRec, loginReq)
	var loginResp map[string]any
	json.Unmarshal(loginRec.Body.Bytes(), &loginResp) //nolint:errcheck
	accessToken, _ := loginResp["access_token"].(string)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/products", nil)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
}

func TestIntegration_FindGroups_TransitiveClosure_CycleSafe(t *testing.T) {
	app, _ := integrationSetup(t)
	tenantID := newTenant(t, app)
	userID := seedUser(t, app.DB, "henry@example.com", "pass", tenantID)

	// henry directly holds role "a". a belongs_to b, b belongs_to c, and c
	// belongs_to a again (a cycle) — FindGroups must still terminate and
	// return exactly {a, b, c}, not loop forever or miss the far end.
	// roleB/roleC still need a real user_roles owner (the column FK's to
	// users(id)) even though the test only cares that henry reaches them
	// transitively, not directly — a second seeded user, never read again,
	// stands in.
	other := seedUser(t, app.DB, "other@example.com", "pass", tenantID)
	roleA := seedRole(t, app.DB, userID, tenantID, "a")
	roleB := seedRole(t, app.DB, other, tenantID, "b") // not directly assigned to henry
	roleC := seedRole(t, app.DB, other, tenantID, "c")
	seedBelongs(t, app.DB, tenantID, roleA, roleB)
	seedBelongs(t, app.DB, tenantID, roleB, roleC)
	seedBelongs(t, app.DB, tenantID, roleC, roleA) // closes the cycle

	users := auth.NewUserRepository(app.DB)

	done := make(chan struct{})
	var groups []string
	var err error
	go func() {
		groups, err = users.FindGroups(context.Background(), userID)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("FindGroups did not return — recursive CTE likely looping on the cycle")
	}
	if err != nil {
		t.Fatalf("FindGroups: %v", err)
	}

	sort.Strings(groups)
	want := []string{"a", "b", "c"}
	if !reflect.DeepEqual(groups, want) {
		t.Errorf("groups = %v, want %v", groups, want)
	}
}

func TestIntegration_Login_EmbedsGroupsClaim(t *testing.T) {
	app, cfg := integrationSetup(t)
	tenantID := newTenant(t, app)
	userID := seedUser(t, app.DB, "iris@example.com", "pass", tenantID)
	other := seedUser(t, app.DB, "other2@example.com", "pass", tenantID)
	roleA := seedRole(t, app.DB, userID, tenantID, "support_agent")
	roleB := seedRole(t, app.DB, other, tenantID, "senior_support")
	seedBelongs(t, app.DB, tenantID, roleA, roleB)

	e, _ := buildTestStack(app, cfg)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(`{"email":"iris@example.com","password":"pass"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", rec.Code, rec.Body.String())
	}

	var resp map[string]any
	json.Unmarshal(rec.Body.Bytes(), &resp) //nolint:errcheck
	accessToken, _ := resp["access_token"].(string)

	tokenSvc := auth.NewTokenService(cfg)
	claims, err := tokenSvc.ParseAccess(accessToken)
	if err != nil {
		t.Fatalf("ParseAccess: %v", err)
	}
	sort.Strings(claims.Groups)
	want := []string{"senior_support", "support_agent"}
	if !reflect.DeepEqual(claims.Groups, want) {
		t.Errorf("groups claim = %v, want %v", claims.Groups, want)
	}
}

func TestIntegration_SeedDefaultRoles_AdminGetsEveryViewWithGrantedRights(t *testing.T) {
	app, _ := integrationSetup(t)
	ctx := context.Background()
	tenantID := newTenant(t, app)

	if err := auth.SeedDefaultRoles(ctx, app.DB, tenantID); err != nil {
		t.Fatalf("seed default roles: %v", err)
	}

	prefixes := orm.ExposedRoutePrefixes()
	if len(prefixes) == 0 {
		t.Fatal("expected at least one exposed route prefix (seedCatalogEntity) in this test binary")
	}

	var adminRoleID uuid.UUID
	if err := app.DB.QueryRow(ctx,
		`SELECT id FROM roles WHERE tenant_id = $1 AND technical_name = 'admin'`, tenantID,
	).Scan(&adminRoleID); err != nil {
		t.Fatalf("find admin role: %v", err)
	}

	var rvpCount int
	if err := app.DB.QueryRow(ctx,
		`SELECT count(*) FROM role_view_permission WHERE role_id = $1`, adminRoleID,
	).Scan(&rvpCount); err != nil {
		t.Fatalf("count role_view_permission: %v", err)
	}
	if rvpCount != len(prefixes) {
		t.Errorf("role_view_permission rows = %d, want %d (one per exposed entity)", rvpCount, len(prefixes))
	}

	var rightsCount int
	if err := app.DB.QueryRow(ctx,
		`SELECT count(*) FROM role_view_permission_right rvpr
		 JOIN role_view_permission rvp ON rvp.id = rvpr.role_view_permission_id
		 WHERE rvp.role_id = $1`, adminRoleID,
	).Scan(&rightsCount); err != nil {
		t.Fatalf("count role_view_permission_right: %v", err)
	}
	if want := len(prefixes) * len(adminGrantedRightNamesForTest); rightsCount != want {
		t.Errorf("role_view_permission_right rows = %d, want %d (%d rights per entity)",
			rightsCount, want, len(adminGrantedRightNamesForTest))
	}
	var deniedCount int
	if err := app.DB.QueryRow(ctx,
		`SELECT count(*) FROM role_view_permission_right rvpr
		 JOIN role_view_permission rvp ON rvp.id = rvpr.role_view_permission_id
		 JOIN account_role_types art ON art.id = rvpr.account_role_type_id
		 WHERE rvp.role_id = $1 AND art.name = 'deny'`, adminRoleID,
	).Scan(&deniedCount); err != nil {
		t.Fatalf("count admin deny rights: %v", err)
	}
	if deniedCount != 0 {
		t.Errorf("admin role_view_permission_right 'deny' rows = %d, want 0 (deny is opt-in per view, never a default grant)", deniedCount)
	}

	// Re-running is idempotent — no duplicate rows.
	if err := auth.SeedDefaultRoles(ctx, app.DB, tenantID); err != nil {
		t.Fatalf("seed default roles (second run): %v", err)
	}
	var rvpCount2 int
	if err := app.DB.QueryRow(ctx,
		`SELECT count(*) FROM role_view_permission WHERE role_id = $1`, adminRoleID,
	).Scan(&rvpCount2); err != nil {
		t.Fatalf("count role_view_permission (second run): %v", err)
	}
	if rvpCount2 != rvpCount {
		t.Errorf("role_view_permission rows after re-seed = %d, want unchanged %d", rvpCount2, rvpCount)
	}
}

// TestIntegration_SeedDefaultRoles_SecondTenantSharesTheSamePermissionRow
// reproduces the production incident this test guards against: preparing a
// restored database that already has its OWN tenant (and its own "*:*:*"
// permission row, seeded under some other id) used to fail outright —
// SeedDevAdmin/SeedDefaultRoles derived a per-TENANT id for a value
// (permissions.code) that's actually globally unique across the whole table
// (permissions has no tenant_id at all), so a second tenant's seed always
// tried to INSERT a second row sharing that code and hit
// idx_permissions_code's real unique-violation. Seeding two DIFFERENT
// tenants in the same test reproduces that collision directly.
func TestIntegration_SeedDefaultRoles_SecondTenantSharesTheSamePermissionRow(t *testing.T) {
	app, _ := integrationSetup(t)
	ctx := context.Background()
	tenantA := uuid.New()
	tenantB := uuid.New()

	if err := auth.SeedDefaultRoles(ctx, app.DB, tenantA); err != nil {
		t.Fatalf("seed default roles (tenant A): %v", err)
	}
	// Must NOT fail with a duplicate-key error on idx_permissions_code — this
	// is the exact call that 500'd in production against a restored database.
	if err := auth.SeedDefaultRoles(ctx, app.DB, tenantB); err != nil {
		t.Fatalf("seed default roles (tenant B): %v", err)
	}

	var permCount int
	if err := app.DB.QueryRow(ctx,
		`SELECT count(*) FROM permissions WHERE code = '*:*:*'`,
	).Scan(&permCount); err != nil {
		t.Fatalf("count '*:*:*' permission rows: %v", err)
	}
	if permCount != 1 {
		t.Fatalf("permissions rows with code '*:*:*' = %d, want exactly 1 (global catalog, shared across tenants)", permCount)
	}

	var permID uuid.UUID
	if err := app.DB.QueryRow(ctx,
		`SELECT id FROM permissions WHERE code = '*:*:*'`,
	).Scan(&permID); err != nil {
		t.Fatalf("find the shared '*:*:*' permission row: %v", err)
	}

	// Both tenants' Admin roles must be granted THIS SAME row, not each
	// pointing at their own (nonexistent) locally-derived id.
	for _, tenantID := range []uuid.UUID{tenantA, tenantB} {
		var adminRoleID uuid.UUID
		if err := app.DB.QueryRow(ctx,
			`SELECT id FROM roles WHERE tenant_id = $1 AND technical_name = 'admin'`, tenantID,
		).Scan(&adminRoleID); err != nil {
			t.Fatalf("find admin role for tenant %s: %v", tenantID, err)
		}
		var granted bool
		if err := app.DB.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM role_permissions WHERE role_id = $1 AND permission_id = $2)`,
			adminRoleID, permID,
		).Scan(&granted); err != nil {
			t.Fatalf("check grant for tenant %s: %v", tenantID, err)
		}
		if !granted {
			t.Errorf("tenant %s's admin role is not granted the shared '*:*:*' permission row", tenantID)
		}
	}
}

// adminGrantedRightNamesForTest mirrors auth.adminGrantedRightNames
// (unexported) so this external test package doesn't need to reach into
// internals for one constant.
var adminGrantedRightNamesForTest = []string{"read", "write", "delete"}

// A live account whose email differs only by case blocks website signup.
func TestIntegration_CreateWebsiteUser_EmailTakenCaseInsensitive(t *testing.T) {
	app, _ := integrationSetup(t)
	tenantID := newTenant(t, app)
	if err := auth.SeedWebsiteRoles(context.Background(), app.DB, tenantID); err != nil {
		t.Fatal(err)
	}
	email := "Dup-" + uuid.NewString() + "@Example.test"
	seedUser(t, app.DB, email, "pw-123456789", tenantID)
	_, err := auth.NewUserRepository(app.DB).CreateWebsiteUser(context.Background(), tenantID, strings.ToLower(email), "pw-123456789", "Dup", "")
	if !errors.Is(err, auth.ErrEmailTaken) {
		t.Fatalf("err = %v, want ErrEmailTaken", err)
	}
}

// website_admin runs the site's events and reads its outbox (plan 4).
func TestIntegration_SeedWebsiteRoles_EventPermissions(t *testing.T) {
	app, _ := integrationSetup(t)
	tenantID := newTenant(t, app)
	if err := auth.SeedWebsiteRoles(context.Background(), app.DB, tenantID); err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"event:*:*", "event_session:*:*", "event_availability:*:*", "event_booking:*:*",
		"mail_outbox:mail_outbox:read", "mail_outbox:mail_outbox:write"} {
		var n int
		if err := app.DB.QueryRow(context.Background(), `
			SELECT count(*) FROM role_permissions rp
			JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
			WHERE r.tenant_id = $1 AND r.technical_name = 'website_admin' AND p.code = $2`, tenantID, code).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Errorf("website_admin lacks %s", code)
		}
	}
}

func TestIntegration_GrantPermission_Idempotent(t *testing.T) {
	app, _ := integrationSetup(t)
	ctx := context.Background()
	tenantID := newTenant(t, app)
	if err := auth.SeedDefaultRoles(ctx, app.DB, tenantID); err != nil {
		t.Fatalf("seed default roles: %v", err)
	}
	// A second seed re-grants every link: no error, no duplicate.
	if err := auth.SeedDefaultRoles(ctx, app.DB, tenantID); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	var roleID, permID uuid.UUID
	if err := app.DB.QueryRow(ctx, `SELECT rp.role_id, rp.permission_id FROM role_permissions rp
		JOIN roles r ON r.id = rp.role_id WHERE r.tenant_id = $1 LIMIT 1`, tenantID).Scan(&roleID, &permID); err != nil {
		t.Fatalf("find a grant: %v", err)
	}
	for i := 0; i < 2; i++ {
		if err := auth.GrantPermission(ctx, app.DB, roleID, permID); err != nil {
			t.Fatalf("grant #%d: %v", i+1, err)
		}
	}
	var n int
	if err := app.DB.QueryRow(ctx, `SELECT count(*) FROM role_permissions WHERE role_id = $1 AND permission_id = $2`,
		roleID, permID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("grants = %d (%v), want 1", n, err)
	}
}
