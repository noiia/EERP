package auth_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/types"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"golang.org/x/crypto/bcrypt"
)

func buildHandler(user auth.Users, roles []string, findErr, validateErr error) *auth.Handler {
	cfg := &types.Config{
		MasterPassword:    "test-secret-key-32-bytes-minimum!",
		AccessTTLSeconds:  3600,
		RefreshTTLSeconds: 604800,
	}
	return auth.NewHandlerForTest(user, roles, findErr, auth.NewTokenService(cfg), validateErr)
}

func buildEchoForAuth() *echo.Echo {
	e := echo.New()
	return e
}

// ── Login ─────────────────────────────────────────────────────────────────────

func TestLogin_ValidCredentials_Returns200WithToken(t *testing.T) {
	hash, _ := bcrypt.GenerateFromPassword([]byte("secret"), bcrypt.MinCost)
	user := auth.Users{
		Email:        "alice@example.com",
		PasswordHash: string(hash),
	}
	user.BaseModel.ID = uuid.New()
	user.TenantID = uuid.New()

	h := buildHandler(user, []string{"admin"}, nil, nil)
	e := buildEchoForAuth()
	e.POST("/auth/login", h.Login)

	body := `{"email":"alice@example.com","password":"secret"}`
	req := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}

	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, ok := resp["access_token"]; !ok {
		t.Error("response missing access_token")
	}
	if resp["token_type"] != "Bearer" {
		t.Errorf("token_type = %v, want Bearer", resp["token_type"])
	}
	// Ensure refresh cookie is set.
	cookies := rec.Result().Cookies()
	var hasRefreshCookie bool
	for _, c := range cookies {
		if c.Name == "refresh_token" {
			hasRefreshCookie = true
			if !c.HttpOnly {
				t.Error("refresh_token cookie must be HttpOnly")
			}
		}
	}
	if !hasRefreshCookie {
		t.Error("response missing refresh_token cookie")
	}
}

func TestLogin_WrongPassword_Returns401(t *testing.T) {
	hash, _ := bcrypt.GenerateFromPassword([]byte("correct"), bcrypt.MinCost)
	user := auth.Users{Email: "alice@example.com", PasswordHash: string(hash)}
	user.BaseModel.ID = uuid.New()

	h := buildHandler(user, nil, nil, nil)
	e := buildEchoForAuth()
	e.POST("/auth/login", h.Login)

	req := httptest.NewRequest(http.MethodPost, "/auth/login",
		strings.NewReader(`{"email":"alice@example.com","password":"wrong"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
}

func TestLogin_UnknownEmail_Returns401(t *testing.T) {
	h := buildHandler(auth.Users{Email: "alice@example.com"}, nil, auth.ErrUserNotFound, nil)
	e := buildEchoForAuth()
	e.POST("/auth/login", h.Login)

	req := httptest.NewRequest(http.MethodPost, "/auth/login",
		strings.NewReader(`{"email":"unknown@example.com","password":"anything"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
}

func TestLogin_WrongAndUnknown_SameErrorMessage(t *testing.T) {
	hash, _ := bcrypt.GenerateFromPassword([]byte("correct"), bcrypt.MinCost)
	user := auth.Users{Email: "alice@example.com", PasswordHash: string(hash)}
	user.BaseModel.ID = uuid.New()

	e := buildEchoForAuth()
	e.POST("/wrong-pass", buildHandler(user, nil, nil, nil).Login)
	e.POST("/unknown", buildHandler(auth.Users{Email: "x"}, nil, auth.ErrUserNotFound, nil).Login)

	doReq := func(path, body string) string {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		var resp map[string]any
		json.Unmarshal(rec.Body.Bytes(), &resp) //nolint:errcheck
		if errObj, ok := resp["error"].(map[string]any); ok {
			return errObj["message"].(string)
		}
		return ""
	}

	msgWrong := doReq("/wrong-pass", `{"email":"alice@example.com","password":"bad"}`)
	msgUnknown := doReq("/unknown", `{"email":"ghost@example.com","password":"bad"}`)

	if msgWrong != msgUnknown {
		t.Errorf("messages differ (enumeration risk): wrong=%q unknown=%q", msgWrong, msgUnknown)
	}
	if msgWrong == "" {
		t.Error("error message must not be empty")
	}
}

// ── Logout ────────────────────────────────────────────────────────────────────

func TestLogout_Returns204_AndClearsCookie(t *testing.T) {
	h := buildHandler(auth.Users{}, nil, nil, nil)
	e := buildEchoForAuth()
	e.POST("/auth/logout", h.Logout)

	req := httptest.NewRequest(http.MethodPost, "/auth/logout", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Errorf("status = %d, want 204", rec.Code)
	}

	for _, c := range rec.Result().Cookies() {
		if c.Name == "refresh_token" && c.MaxAge != -1 {
			t.Error("refresh_token cookie MaxAge must be -1 (cleared)")
		}
	}
}

func TestLogin_RefusesTheOtherKind(t *testing.T) {
	hash, _ := bcrypt.GenerateFromPassword([]byte("secret"), bcrypt.MinCost)
	tests := []struct {
		name    string
		website bool   // handler flavour
		kind    string // stored user kind
		want    int
	}{
		{"erp login, internal user", false, "", http.StatusOK},
		{"erp login, website user", false, auth.KindWebsite, http.StatusUnauthorized},
		{"website login, website user", true, auth.KindWebsite, http.StatusOK},
		{"website login, internal user", true, "", http.StatusUnauthorized},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			user := auth.Users{Email: "alice@example.com", PasswordHash: string(hash), Kind: tt.kind}
			user.BaseModel.ID = uuid.New()
			user.TenantID = uuid.New()
			h := buildHandler(user, nil, nil, nil)
			if tt.website {
				h = h.ForWebsite(user.TenantID, nil, "")
			}
			e := buildEchoForAuth()
			e.POST("/login", h.Login)
			req := httptest.NewRequest(http.MethodPost, "/login",
				strings.NewReader(`{"email":"alice@example.com","password":"secret"}`))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Errorf("status = %d, want %d; body = %s", rec.Code, tt.want, rec.Body.String())
			}
		})
	}
}

// A staff sign-in with a password weaker than the policy flags the account for
// a forced change, and the session carries the flag.
func TestLogin_WeakPasswordForcesChange(t *testing.T) {
	login := func(t *testing.T, password string, website bool, exempt bool) (marked int, claim bool) {
		t.Helper()
		hash, _ := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
		user := auth.Users{Email: "alice@example.com", PasswordHash: string(hash)}
		user.BaseModel.ID = uuid.New()
		user.TenantID = uuid.New()
		if website {
			user.Kind = auth.KindWebsite
		}
		h := buildHandler(user, nil, nil, nil).WithWeakPasswordCheck(
			func(_ context.Context, id uuid.UUID) error {
				if id == user.ID {
					marked++
				}
				return nil
			},
			func(auth.Users) bool { return exempt })
		if website {
			h = h.ForWebsite(user.TenantID, nil, "")
		}
		e := buildEchoForAuth()
		e.POST("/auth/login", h.Login)
		req := httptest.NewRequest(http.MethodPost, "/auth/login",
			strings.NewReader(`{"email":"alice@example.com","password":"`+password+`"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("login = %d %s", rec.Code, rec.Body.String())
		}
		var resp struct {
			AccessToken string `json:"access_token"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &resp)
		payload, _ := base64.RawURLEncoding.DecodeString(strings.Split(resp.AccessToken, ".")[1])
		return marked, strings.Contains(string(payload), `"must_change_password":true`)
	}
	tests := []struct {
		name            string
		password        string
		website, exempt bool
		wantMarked      bool
	}{
		{"weak staff password", "secret", false, false, true},
		{"compliant staff password", "Correct horse 9!", false, false, false},
		{"weak website password", "secret", true, false, false},
		{"exempt account (dev admin in development)", "secret", false, true, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			marked, claim := login(t, tc.password, tc.website, tc.exempt)
			if (marked == 1) != tc.wantMarked || claim != tc.wantMarked {
				t.Fatalf("marked = %d claim = %v, want %v", marked, claim, tc.wantMarked)
			}
		})
	}
}
