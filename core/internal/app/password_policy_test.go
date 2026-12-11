package app

import (
	"context"
	"net/http"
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
