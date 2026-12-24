package app

import (
	"context"
	"encoding/json"
	"testing"

	"core/internal/auth"
	"core/internal/cron"

	"github.com/google/uuid"
)

// TestCronAPI: code crons' API calls run as their run-as user through the
// real router — granted, refused by permissions, out of the admitted
// surface, or for a user outside the cron's workspace.
func TestCronAPI(t *testing.T) {
	c := buildApp(t)
	ctx := context.Background()
	db := c.a.db.DB
	api := c.a.cronRunner.API().(*cronAPI)

	var admin uuid.UUID
	if err := db.QueryRow(ctx, `SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL`, auth.DevAdminEmail).Scan(&admin); err != nil {
		t.Fatal(err)
	}
	resp, err := api.Call(ctx, auth.DevTenantID, admin, cron.APIRequest{Method: "GET", Path: "/api/v1/cron", Query: map[string]string{"page_size": "1"}, Body: json.RawMessage("null")})
	if err != nil || resp.Status != 200 {
		t.Fatalf("admin list = %+v, %v", resp, err)
	}

	var plain uuid.UUID
	if err := db.QueryRow(ctx, `INSERT INTO users (tenant_id, email, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
		auth.DevTenantID, "cronapi-"+uuid.NewString()[:8]+"@test.invalid").Scan(&plain); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = db.Exec(ctx, `DELETE FROM users WHERE id = $1`, plain) })
	if resp, _ := api.Call(ctx, auth.DevTenantID, plain, cron.APIRequest{Method: "GET", Path: "/api/v1/cron"}); resp.Status != 403 {
		t.Errorf("user without rights = %d, want 403", resp.Status)
	}
	if _, err := api.Call(ctx, uuid.New(), admin, cron.APIRequest{Method: "GET", Path: "/api/v1/cron"}); err == nil {
		t.Error("a run-as user from another workspace was accepted")
	}
	if _, err := api.Call(ctx, auth.DevTenantID, admin, cron.APIRequest{Method: "GET", Path: "/api/v1/database-management/databases"}); err == nil {
		t.Error("database management was reachable from cron code")
	}
}
