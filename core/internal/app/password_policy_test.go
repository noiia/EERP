package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/settings"

	"github.com/google/uuid"
)

// keepPasswordPolicy restores the dev tenant's stored policy after a test edits it.
func keepPasswordPolicy(t *testing.T, c *client) {
	t.Helper()
	ctx := context.Background()
	store := settings.NewRepository(c.a.db.DB)
	prev, had, err := store.Get(ctx, auth.DevTenantID, uuid.Nil, auth.PasswordPolicyKey)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if had {
			_ = store.Set(context.Background(), auth.DevTenantID, uuid.Nil, auth.PasswordPolicyKey, prev)
			return
		}
		_, _ = c.a.db.DB.Exec(context.Background(), `DELETE FROM app_settings WHERE tenant_id = $1 AND company_id = $2 AND key = $3`,
			auth.DevTenantID, uuid.Nil, auth.PasswordPolicyKey)
	})
}

func TestPasswordPolicyRoutes(t *testing.T) {
	c := buildSiteApp(t)
	anon := &client{t: t, h: c.h}
	keepPasswordPolicy(t, c)

	if code, _ := anon.do(http.MethodGet, "/api/v1/settings/auth/password_policy", nil); code != http.StatusUnauthorized {
		t.Errorf("anonymous settings = %d", code)
	}
	if code, body := c.do(http.MethodPut, "/api/v1/settings/auth/password_policy", map[string]any{"min_length": 7}); code != http.StatusBadRequest {
		t.Errorf("min 7 = %d %s", code, body)
	}
	want := map[string]any{"min_length": 9, "require_upper": false, "require_lower": true, "require_digit": false, "require_special": true}
	if code, body := c.do(http.MethodPut, "/api/v1/settings/auth/password_policy", want); code != http.StatusOK {
		t.Fatalf("put = %d %s", code, body)
	}
	code, body := anon.do(http.MethodGet, "/api/v1/auth/password_policy", nil)
	got := decode(t, body)
	if code != http.StatusOK || got["min_length"] != float64(9) || got["require_upper"] != false || got["require_special"] != true {
		t.Errorf("public = %d %v", code, got)
	}
	if code, body := c.do(http.MethodGet, "/api/v1/settings/auth/password_policy", nil); code != http.StatusOK || decode(t, body)["min_length"] != float64(9) {
		t.Errorf("admin get = %d %s", code, body)
	}
}

// Signup follows the site tenant's own policy, here every rule off but length 8.
func TestPasswordPolicySignup(t *testing.T) {
	c := buildSiteApp(t)
	anon := &client{t: t, h: c.h}
	keepPasswordPolicy(t, c)

	email := "pp-" + uuid.NewString() + "@example.com"
	code, body := anon.do(http.MethodPost, "/api/v1/website/auth/signup", map[string]string{"email": email, "password": "abcdefgh", "name": "P"})
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"upper"`) {
		t.Fatalf("default policy = %d %s", code, body)
	}
	if code, body := c.do(http.MethodPut, "/api/v1/settings/auth/password_policy", map[string]any{"min_length": 8}); code != http.StatusOK {
		t.Fatalf("put = %d %s", code, body)
	}
	if code, body = anon.do(http.MethodPost, "/api/v1/website/auth/signup", map[string]string{"email": email, "password": "abcdefgh", "name": "P"}); code != http.StatusOK {
		t.Fatalf("relaxed policy = %d %s", code, body)
	}
	_, _ = c.a.db.DB.Exec(context.Background(), `UPDATE users SET deleted_at = now() WHERE lower(email) = $1`, email)
}

// The checklists read the policy on every password form: that read must not
// spend the sign-in rate limit (login/refresh share it per client IP).
func TestPasswordPolicyReadKeepsLoginLimit(t *testing.T) {
	c := buildSiteApp(t)
	anon := &client{t: t, h: c.h}
	for i := 0; i < 40; i++ {
		if code, _ := anon.do(http.MethodGet, "/api/v1/auth/password_policy", nil); code != http.StatusOK {
			t.Fatalf("read #%d = %d", i+1, code)
		}
	}
	if code, body := anon.do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"email": auth.DevAdminEmail, "password": auth.DevAdminPassword}); code != http.StatusOK {
		t.Fatalf("login after the reads = %d %s", code, body)
	}
}

// An admin setting another user's password ends that user's sessions: the old
// access token is refused and the refresh cookie no longer renews.
func TestAdminPasswordChangeRevokesSessions(t *testing.T) {
	c := buildSiteApp(t)
	email := "revoke-" + uuid.NewString()[:8] + "@example.test"
	t.Cleanup(func() {
		_, _ = c.a.db.DB.Exec(context.Background(), `DELETE FROM users WHERE lower(email) = lower($1)`, email)
	})
	code, body := c.do(http.MethodPost, "/api/v1/users", map[string]any{"email": email, "password": "Correct horse 9!"})
	if code != http.StatusCreated {
		t.Fatalf("create = %d %s", code, body)
	}
	id, _ := decode(t, body)["id"].(string)

	login := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(`{"email":"`+email+`","password":"Correct horse 9!"}`))
	login.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, login)
	if rec.Code != http.StatusOK {
		t.Fatalf("login = %d %s", rec.Code, rec.Body.String())
	}
	user := &client{t: t, h: c.h, a: c.a}
	user.token, _ = decode(t, rec.Body.Bytes())["access_token"].(string)
	cookies := rec.Result().Cookies()
	if code, body := user.do(http.MethodGet, "/api/v1/me/preferences", nil); code != http.StatusOK {
		t.Fatalf("before = %d %s", code, body)
	}
	time.Sleep(1100 * time.Millisecond) // the token's iat must predate the revocation's second

	if code, body := c.do(http.MethodPut, "/api/v1/users/"+id, map[string]any{"email": email, "password": "Another horse 9!"}); code != http.StatusOK {
		t.Fatalf("admin set password = %d %s", code, body)
	}
	if code, _ := user.do(http.MethodGet, "/api/v1/me/preferences", nil); code != http.StatusUnauthorized {
		t.Errorf("old token after the change = %d, want 401", code)
	}
	refresh := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", nil)
	for _, ck := range cookies {
		refresh.AddCookie(ck)
	}
	rec = httptest.NewRecorder()
	c.h.ServeHTTP(rec, refresh)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("refresh after the change = %d %s, want 401", rec.Code, rec.Body.String())
	}
}

// A staff sign-in with a password weaker than the policy must change it first;
// the development admin is exempt.
func TestWeakPasswordAtSignIn(t *testing.T) {
	c := buildSiteApp(t)
	keepPasswordPolicy(t, c)
	email := "weak-" + uuid.NewString()[:8] + "@example.test"
	t.Cleanup(func() {
		_, _ = c.a.db.DB.Exec(context.Background(), `DELETE FROM users WHERE lower(email) = lower($1)`, email)
	})
	// Created under a lenient policy, then the policy gets stricter.
	lenient := map[string]any{"min_length": 8, "require_upper": false, "require_lower": false, "require_digit": false, "require_special": false}
	if code, body := c.do(http.MethodPut, "/api/v1/settings/auth/password_policy", lenient); code != http.StatusOK {
		t.Fatalf("lenient = %d %s", code, body)
	}
	if code, body := c.do(http.MethodPost, "/api/v1/users", map[string]any{"email": email, "password": "simplepass"}); code != http.StatusCreated {
		t.Fatalf("create = %d %s", code, body)
	}
	if code, body := c.do(http.MethodPut, "/api/v1/settings/auth/password_policy", auth.DefaultPasswordPolicy); code != http.StatusOK {
		t.Fatalf("strict = %d %s", code, body)
	}
	anon := &client{t: t, h: c.h, a: c.a}
	code, body := anon.do(http.MethodPost, "/api/v1/auth/login", map[string]string{"email": email, "password": "simplepass"})
	if code != http.StatusOK {
		t.Fatalf("login = %d %s", code, body)
	}
	var flagged bool
	if err := c.a.db.DB.QueryRow(context.Background(), `SELECT must_change_password FROM users WHERE lower(email) = lower($1)`, email).Scan(&flagged); err != nil || !flagged {
		t.Errorf("weak sign-in not flagged for a change: %v %v", flagged, err)
	}
	if code, body := anon.do(http.MethodPost, "/api/v1/auth/login", map[string]string{"email": auth.DevAdminEmail, "password": auth.DevAdminPassword}); code != http.StatusOK ||
		strings.Contains(string(body), "must_change") {
		t.Fatalf("dev admin login = %d", code)
	}
	var must bool
	if err := c.a.db.DB.QueryRow(context.Background(), `SELECT must_change_password FROM users WHERE lower(email) = lower($1)`, auth.DevAdminEmail).Scan(&must); err != nil || must {
		t.Fatalf("dev admin flagged = %v %v", must, err)
	}
}
