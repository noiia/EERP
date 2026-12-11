package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// ── Stubs ─────────────────────────────────────────────────────────────────────

type stubAdminUsers struct {
	users      []Users
	user       Users
	err        error
	gotTenant  uuid.UUID
	gotID      uuid.UUID
	gotProfile UserProfile
}

func (s *stubAdminUsers) ListByTenant(_ context.Context, tenantID uuid.UUID) ([]Users, error) {
	s.gotTenant = tenantID
	return s.users, s.err
}

func (s *stubAdminUsers) FindInTenant(_ context.Context, tenantID, id uuid.UUID) (Users, error) {
	s.gotTenant, s.gotID = tenantID, id
	return s.user, s.err
}

func (s *stubAdminUsers) CreateUser(_ context.Context, tenantID uuid.UUID, profile UserProfile) (Users, error) {
	s.gotTenant, s.gotProfile = tenantID, profile
	if s.err != nil {
		return Users{}, s.err
	}
	u := s.user
	u.Email = profile.Email
	return u, nil
}

func (s *stubAdminUsers) UpdateProfile(_ context.Context, tenantID, id uuid.UUID, profile UserProfile) (Users, error) {
	s.gotTenant, s.gotID, s.gotProfile = tenantID, id, profile
	if s.err != nil {
		return Users{}, s.err
	}
	u := s.user
	u.Email = profile.Email
	return u, nil
}

type stubAdminRoles struct {
	roles            []Roles
	role             Roles
	err              error
	gotName          string
	gotDesc          string
	gotTechnicalName *string
}

func (s *stubAdminRoles) ListByTenant(_ context.Context, _ uuid.UUID) ([]Roles, error) {
	return s.roles, s.err
}

func (s *stubAdminRoles) FindInTenant(_ context.Context, _, _ uuid.UUID) (Roles, error) {
	return s.role, s.err
}

func (s *stubAdminRoles) CreateRole(_ context.Context, _ uuid.UUID, name, description string, technicalName *string) (Roles, error) {
	s.gotName, s.gotDesc, s.gotTechnicalName = name, description, technicalName
	if s.err != nil {
		return Roles{}, s.err
	}
	return Roles{Name: name, Description: description, TechnicalName: technicalName}, nil
}

func (s *stubAdminRoles) UpdateRole(_ context.Context, _, _ uuid.UUID, name, description string, technicalName *string) (Roles, error) {
	s.gotName, s.gotDesc, s.gotTechnicalName = name, description, technicalName
	if s.err != nil {
		return Roles{}, s.err
	}
	r := s.role
	r.Name, r.Description, r.TechnicalName = name, description, technicalName
	return r, nil
}

// ── Helpers ───────────────────────────────────────────────────────────────────

func serveAdmin(t *testing.T, h echo.HandlerFunc, method, target, paramID, body string, identity Identity) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(SetIdentity(req.Context(), identity))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if paramID != "" {
		c.SetPathValues(append(c.PathValues(), echo.PathValue{Name: "id", Value: paramID}))
	}
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

// ── Users ─────────────────────────────────────────────────────────────────────

func TestAdminListUsers(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	users := &stubAdminUsers{users: []Users{
		{TenantID: identity.TenantID, Email: "a@x.io", PasswordHash: "secret-hash"},
	}}
	h := NewAdminHandler(users, &stubAdminRoles{})

	rec := serveAdmin(t, h.ListUsers, http.MethodGet, "/users", "", "", identity)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	if users.gotTenant != identity.TenantID {
		t.Errorf("tenant = %s, want the caller's %s", users.gotTenant, identity.TenantID)
	}
	body := rec.Body.String()
	if strings.Contains(body, "secret-hash") || strings.Contains(body, "password") {
		t.Fatalf("password hash leaked into the response: %s", body)
	}
	if strings.Contains(body, "tenant_id") {
		t.Fatalf("tenant_id leaked into the response: %s", body)
	}

	var resp struct {
		Data  []map[string]any `json:"data"`
		Total int              `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp.Total != 1 || len(resp.Data) != 1 {
		t.Fatalf("total = %d, data len = %d, want 1/1", resp.Total, len(resp.Data))
	}
	if resp.Data[0]["email"] != "a@x.io" {
		t.Errorf("email = %v, want a@x.io", resp.Data[0]["email"])
	}
}

func TestAdminGetUser(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	id := uuid.New()

	tests := []struct {
		name       string
		paramID    string
		stub       *stubAdminUsers
		wantStatus int
	}{
		{name: "found", paramID: id.String(), stub: &stubAdminUsers{user: Users{Email: "a@x.io"}}, wantStatus: http.StatusOK},
		{name: "invalid id", paramID: "not-a-uuid", stub: &stubAdminUsers{}, wantStatus: http.StatusBadRequest},
		{name: "missing or wrong tenant", paramID: id.String(), stub: &stubAdminUsers{err: orm.ErrNotFound}, wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewAdminHandler(tt.stub, &stubAdminRoles{})
			rec := serveAdmin(t, h.GetUser, http.MethodGet, "/users/"+tt.paramID, tt.paramID, "", identity)
			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
		})
	}
}

func TestAdminUpdateUser(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	id := uuid.New()

	tests := []struct {
		name       string
		body       string
		stubErr    error
		wantStatus int
		wantEmail  string
	}{
		{name: "valid email", body: `{"email":"new@x.io"}`, wantStatus: http.StatusOK, wantEmail: "new@x.io"},
		{name: "surrounding space trimmed", body: `{"email":"  new@x.io  "}`, wantStatus: http.StatusOK, wantEmail: "new@x.io"},
		{name: "extra fields ignored, email still whitelisted", body: `{"email":"new@x.io","password_hash":"evil","tenant_id":"11111111-1111-1111-1111-111111111111"}`, wantStatus: http.StatusOK, wantEmail: "new@x.io"},
		{name: "missing @", body: `{"email":"nope"}`, wantStatus: http.StatusBadRequest},
		{name: "leading @ only", body: `{"email":"@x.io"}`, wantStatus: http.StatusBadRequest},
		{name: "empty", body: `{"email":""}`, wantStatus: http.StatusBadRequest},
		{name: "not found", body: `{"email":"new@x.io"}`, stubErr: orm.ErrNotFound, wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			users := &stubAdminUsers{user: Users{Email: "old@x.io"}, err: tt.stubErr}
			h := NewAdminHandler(users, &stubAdminRoles{})
			rec := serveAdmin(t, h.UpdateUser, http.MethodPut, "/users/"+id.String(), id.String(), tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}
			if users.gotProfile.Email != tt.wantEmail {
				t.Errorf("saved email = %q, want %q", users.gotProfile.Email, tt.wantEmail)
			}
			if users.gotTenant != identity.TenantID || users.gotID != id {
				t.Errorf("update scoped to (%s,%s), want (%s,%s)", users.gotTenant, users.gotID, identity.TenantID, id)
			}
		})
	}
}

func TestAdminCreateUser(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantEmail  string
	}{
		{name: "valid email creates in the caller's tenant", body: `{"email":"new@x.io"}`, wantStatus: http.StatusCreated, wantEmail: "new@x.io"},
		{name: "extra fields ignored", body: `{"email":"new@x.io","password_hash":"evil","id":"11111111-1111-1111-1111-111111111111"}`, wantStatus: http.StatusCreated, wantEmail: "new@x.io"},
		{name: "invalid email rejected", body: `{"email":"nope"}`, wantStatus: http.StatusBadRequest},
		{name: "empty body rejected", body: `{}`, wantStatus: http.StatusBadRequest},
		{name: "a strong password creates an unlocked account", body: `{"email":"new@x.io","password":"Correct-Horse9"}`, wantStatus: http.StatusCreated, wantEmail: "new@x.io"},
		{name: "a weak password is refused with its rules", body: `{"email":"new@x.io","password":"longenough1"}`, wantStatus: http.StatusUnprocessableEntity},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			users := &stubAdminUsers{}
			h := NewAdminHandler(users, &stubAdminRoles{})
			rec := serveAdmin(t, h.CreateUser, http.MethodPost, "/users", "", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusCreated {
				return
			}
			if users.gotProfile.Email != tt.wantEmail || users.gotTenant != identity.TenantID {
				t.Errorf("created (%q, %s), want (%q, %s)", users.gotProfile.Email, users.gotTenant, tt.wantEmail, identity.TenantID)
			}
			if strings.Contains(rec.Body.String(), "password") {
				t.Fatalf("password material leaked: %s", rec.Body.String())
			}
		})
	}
}

// ── Roles ─────────────────────────────────────────────────────────────────────

func TestAdminListRoles(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	h := NewAdminHandler(&stubAdminUsers{}, &stubAdminRoles{roles: []Roles{{Name: "admin", Description: "all"}}})

	rec := serveAdmin(t, h.ListRoles, http.MethodGet, "/roles", "", "", identity)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Data  []map[string]any `json:"data"`
		Total int              `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp.Total != 1 || resp.Data[0]["name"] != "admin" {
		t.Fatalf("unexpected envelope: %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "tenant_id") {
		t.Fatalf("tenant_id leaked into the response: %s", rec.Body.String())
	}
}

func TestAdminUpdateRole(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	id := uuid.New()

	tests := []struct {
		name       string
		body       string
		stubErr    error
		wantStatus int
		wantName   string
		wantDesc   string
	}{
		{name: "valid", body: `{"name":"support","description":"helpdesk"}`, wantStatus: http.StatusOK, wantName: "support", wantDesc: "helpdesk"},
		{name: "empty name rejected", body: `{"name":"","description":"x"}`, wantStatus: http.StatusBadRequest},
		{name: "whitespace name rejected", body: `{"name":"   "}`, wantStatus: http.StatusBadRequest},
		{name: "overlong name rejected", body: `{"name":"` + strings.Repeat("a", 101) + `"}`, wantStatus: http.StatusBadRequest},
		{name: "not found", body: `{"name":"support"}`, stubErr: orm.ErrNotFound, wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			roles := &stubAdminRoles{role: Roles{Name: "old"}, err: tt.stubErr}
			h := NewAdminHandler(&stubAdminUsers{}, roles)
			rec := serveAdmin(t, h.UpdateRole, http.MethodPut, "/roles/"+id.String(), id.String(), tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus != http.StatusOK {
				return
			}
			if roles.gotName != tt.wantName || roles.gotDesc != tt.wantDesc {
				t.Errorf("saved (%q,%q), want (%q,%q)", roles.gotName, roles.gotDesc, tt.wantName, tt.wantDesc)
			}
		})
	}
}

func TestAdminCreateRole(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantName   string
	}{
		{name: "valid", body: `{"name":"support","description":"helpdesk"}`, wantStatus: http.StatusCreated, wantName: "support"},
		{name: "empty name rejected", body: `{"name":""}`, wantStatus: http.StatusBadRequest},
		{name: "overlong description rejected", body: `{"name":"x","description":"` + strings.Repeat("d", 501) + `"}`, wantStatus: http.StatusBadRequest},
		{name: "overlong technical_name rejected", body: `{"name":"x","technical_name":"` + strings.Repeat("t", 101) + `"}`, wantStatus: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			roles := &stubAdminRoles{}
			h := NewAdminHandler(&stubAdminUsers{}, roles)
			rec := serveAdmin(t, h.CreateRole, http.MethodPost, "/roles", "", tt.body, identity)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantStatus == http.StatusCreated && roles.gotName != tt.wantName {
				t.Errorf("created name = %q, want %q", roles.gotName, tt.wantName)
			}
		})
	}
}

func TestAdminCreateRole_TechnicalNameRoundTrips(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	roles := &stubAdminRoles{}
	h := NewAdminHandler(&stubAdminUsers{}, roles)

	rec := serveAdmin(t, h.CreateRole, http.MethodPost, "/roles", "", `{"name":"support","technical_name":"support_agent"}`, identity)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; body = %s", rec.Code, rec.Body.String())
	}
	if roles.gotTechnicalName == nil || *roles.gotTechnicalName != "support_agent" {
		t.Errorf("gotTechnicalName = %v, want support_agent", roles.gotTechnicalName)
	}
	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp["technical_name"] != "support_agent" {
		t.Errorf("response technical_name = %v, want support_agent", resp["technical_name"])
	}
}

func TestAdminCreateRole_DuplicateTechnicalName_Returns409(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	roles := &stubAdminRoles{err: ErrDuplicateTechnicalName}
	h := NewAdminHandler(&stubAdminUsers{}, roles)

	rec := serveAdmin(t, h.CreateRole, http.MethodPost, "/roles", "", `{"name":"support","technical_name":"support_agent"}`, identity)

	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409; body = %s", rec.Code, rec.Body.String())
	}
}

func TestAdminGetRole_NotFound(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	h := NewAdminHandler(&stubAdminUsers{}, &stubAdminRoles{err: orm.ErrNotFound})
	rec := serveAdmin(t, h.GetRole, http.MethodGet, "/roles/"+uuid.NewString(), uuid.NewString(), "", identity)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404; body = %s", rec.Code, rec.Body.String())
	}
}

func TestAdminListUsers_SearchAndIDs(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	ann, bob := uuid.New(), uuid.New()
	users := &stubAdminUsers{users: []Users{
		{BaseModel: model.BaseModel{ID: ann}, Email: "ann@x.io", DisplayName: "Ann Smith"},
		{BaseModel: model.BaseModel{ID: bob}, Email: "bob@x.io", DisplayName: "Bob"},
	}}
	h := NewAdminHandler(users, &stubAdminRoles{})

	emails := func(target string) ([]string, int) {
		rec := serveAdmin(t, h.ListUsers, http.MethodGet, target, "", "", identity)
		var resp struct {
			Data []struct {
				Email string `json:"email"`
			} `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &resp)
		out := []string{}
		for _, d := range resp.Data {
			out = append(out, d.Email)
		}
		return out, rec.Code
	}

	for _, tc := range []struct {
		name, target string
		want         []string
		code         int
	}{
		{"search is case-insensitive contains", "/users?search%5Bemail%5D=ANN", []string{"ann@x.io"}, 200},
		{"searches other columns", "/users?search%5Bdisplay_name%5D=smith", []string{"ann@x.io"}, 200},
		{"in[id] keeps the listed ids", "/users?in%5Bid%5D=" + bob.String(), []string{"bob@x.io"}, 200},
		{"no params lists everyone", "/users", []string{"ann@x.io", "bob@x.io"}, 200},
		{"unknown column is a 400", "/users?search%5Bnope%5D=a", []string{}, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, code := emails(tc.target)
			if code != tc.code {
				t.Fatalf("status = %d, want %d", code, tc.code)
			}
			if strings.Join(got, ",") != strings.Join(tc.want, ",") {
				t.Errorf("emails = %v, want %v", got, tc.want)
			}
		})
	}
}

// The policy is checked on create and update alike; a blank password keeps
// its meaning (locked on create, unchanged on update).
func TestAdminUserPasswordPolicy(t *testing.T) {
	identity := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	h := NewAdminHandler(&stubAdminUsers{}, &stubAdminRoles{})

	rec := serveAdmin(t, h.CreateUser, http.MethodPost, "/users", "", `{"email":"new@x.io","password":"Ab1!"}`, identity)
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), `"fields":["password"]`) || !strings.Contains(rec.Body.String(), `"rules":["min_length"]`) {
		t.Errorf("create weak = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "at least 12 characters") {
		t.Errorf("message does not name the rule: %s", rec.Body.String())
	}
	id := uuid.New().String()
	rec = serveAdmin(t, h.UpdateUser, http.MethodPut, "/users/:id", id, `{"email":"new@x.io","password":"alllowercase-1"}`, identity)
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), `"rules":["upper"]`) {
		t.Errorf("update weak = %d %s", rec.Code, rec.Body.String())
	}
	rec = serveAdmin(t, h.CreateUser, http.MethodPost, "/users", "", `{"email":"new@x.io","password":""}`, identity)
	if rec.Code != http.StatusCreated {
		t.Errorf("blank password (locked account) = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAdminUpdateUserRevokesSessions(t *testing.T) {
	admin := Identity{UserID: uuid.New(), TenantID: uuid.New()}
	type call struct{ tenant, user uuid.UUID }
	var calls []call
	h := NewAdminHandler(&stubAdminUsers{}, &stubAdminRoles{}).WithSessionRevoker(func(_ context.Context, tenant, user uuid.UUID) error {
		calls = append(calls, call{tenant, user})
		return nil
	})
	other := uuid.New()
	rec := serveAdmin(t, h.UpdateUser, http.MethodPut, "/users/:id", other.String(), `{"email":"u@x.io","password":"Correct horse 9!"}`, admin)
	if rec.Code != http.StatusOK || len(calls) != 1 || calls[0] != (call{admin.TenantID, other}) {
		t.Fatalf("password on another user = %d %v", rec.Code, calls)
	}
	calls = nil
	serveAdmin(t, h.UpdateUser, http.MethodPut, "/users/:id", other.String(), `{"email":"u@x.io","password":""}`, admin)
	serveAdmin(t, h.UpdateUser, http.MethodPut, "/users/:id", admin.UserID.String(), `{"email":"me@x.io","password":"Correct horse 9!"}`, admin)
	if len(calls) != 0 {
		t.Fatalf("blank or own password revoked: %v", calls)
	}
}
