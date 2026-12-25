package sale

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"core/internal/auth"
	"core/internal/testdb"
	_ "core/modules/contact"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// asContactReader stamps the read check PermissionMiddleware does in the app.
func asContactReader(h echo.HandlerFunc, allowed bool) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx := access.WithReadCheck(c.Request().Context(), func(table string) bool { return allowed && table == "contact" })
		c.SetRequest(c.Request().WithContext(ctx))
		return h(c)
	}
}

func TestOnChangeCustomer(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "contact", "warehouse", "sale")
	tenant, full, bare := uuid.New(), uuid.New(), uuid.New()
	t.Cleanup(func() { _, _ = app.DB.Exec(ctx, `DELETE FROM contact WHERE tenant_id = $1`, tenant) })
	_, err := app.DB.Exec(ctx, `INSERT INTO contact (id, tenant_id, name, email, company, status,
		address_number, address_street, address_zip_code, address_city, payment_method)
		VALUES ($1, $3, 'Full', 'f@sale.test', '', '', 12, 'Main street', '31000', 'Toulouse', 'Bank transfer'),
		       ($2, $3, 'Bare', 'b@sale.test', '', '', NULL, NULL, NULL, NULL, NULL)`, full, bare, tenant)
	must(t, err)
	h := NewWorkflowHandler(app.DB, nil, nil, nil)
	me := auth.Identity{TenantID: tenant, UserID: uuid.New()}

	for _, tt := range []struct {
		name, body string
		who        auth.Identity
		canRead    bool
		want       int
		city       any
		method     any // nil: absent
	}{
		{"filled contact", `{"customer_id":"` + full.String() + `"}`, me, true, http.StatusOK, "Toulouse", "Bank transfer"},
		{"nothing filled: blank address, no payment method", `{"customer_id":"` + bare.String() + `"}`, me, true, http.StatusOK, "", nil},
		{"no contact permission", `{"customer_id":"` + full.String() + `"}`, me, false, http.StatusForbidden, nil, nil},
		{"another tenant", `{"customer_id":"` + full.String() + `"}`, auth.Identity{TenantID: uuid.New()}, true, http.StatusNotFound, nil, nil},
		{"malformed", `{"customer_id":7}`, me, true, http.StatusBadRequest, nil, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := serveAs(t, asContactReader(h.OnChangeCustomer, tt.canRead), http.MethodPost, tt.body, tt.who, "new")
			var out map[string]any
			_ = json.Unmarshal(rec.Body.Bytes(), &out)
			if rec.Code != tt.want || out["customer_address_city"] != tt.city || out["payment_method"] != tt.method {
				t.Fatalf("got %d %v, want %d city %v method %v", rec.Code, out, tt.want, tt.city, tt.method)
			}
		})
	}

	down := NewWorkflowHandler(testdb.Closed(t).DB, nil, nil, nil)
	rec := serveAs(t, asContactReader(down.OnChangeCustomer, true), http.MethodPost, `{"customer_id":"`+full.String()+`"}`, me, "new")
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("database down: %d, want 500", rec.Code)
	}
}
