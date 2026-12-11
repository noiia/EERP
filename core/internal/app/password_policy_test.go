package app

import (
	"context"
	"net/http"
	"strings"
	"testing"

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
