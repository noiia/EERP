package middleware_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"core/internal/auth"
	authmw "core/internal/middleware"
	"core/internal/types"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func newSvc() *auth.TokenService {
	return auth.NewTokenService(&types.Config{
		MasterPassword:   "test-secret-key-32-bytes-minimum!",
		AccessTTLSeconds: 3600,
	})
}

func testEcho() *echo.Echo {
	e := echo.New()
	return e
}

// recordingHandler is the sentinel handler that, if reached, records the identity.
func recordingHandler(reachedPtr *bool) echo.HandlerFunc {
	return func(c *echo.Context) error {
		*reachedPtr = true
		return c.String(http.StatusOK, "ok")
	}
}

// ── JWTMiddleware ─────────────────────────────────────────────────────────────

func TestJWTMiddleware_NoHeader_Returns401(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	reached := false

	e.GET("/test", recordingHandler(&reached), authmw.JWTMiddleware(svc))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
	if reached {
		t.Error("handler must not be reached without valid token")
	}
}

func TestJWTMiddleware_InvalidToken_Returns401(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	reached := false

	e.GET("/test", recordingHandler(&reached), authmw.JWTMiddleware(svc))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set("Authorization", "Bearer not.a.real.token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
	if reached {
		t.Error("handler must not be reached with invalid token")
	}
}

func TestJWTMiddleware_ValidToken_InjectsIdentityAndCalls200(t *testing.T) {
	e := testEcho()
	svc := newSvc()

	user := auth.Users{
		TenantID: uuid.MustParse("00000000-0000-0000-0000-000000000001"),
	}
	user.BaseModel.ID = uuid.MustParse("00000000-0000-0000-0000-000000000002")

	raw, err := svc.IssueAccess(user, []string{"admin"}, nil, nil)
	if err != nil {
		t.Fatalf("IssueAccess: %v", err)
	}

	var capturedIdentity auth.Identity
	e.GET("/test", func(c *echo.Context) error {
		id, ok := auth.IdentityFromContext(c.Request().Context())
		if !ok {
			return c.String(http.StatusInternalServerError, "no identity")
		}
		capturedIdentity = id
		return c.String(http.StatusOK, "ok")
	}, authmw.JWTMiddleware(svc))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("status = %d, want 200", rec.Code)
	}
	if capturedIdentity.UserID != user.ID {
		t.Errorf("UserID = %v, want %v", capturedIdentity.UserID, user.ID)
	}
	if capturedIdentity.TenantID != user.TenantID {
		t.Errorf("TenantID = %v, want %v", capturedIdentity.TenantID, user.TenantID)
	}
}

func TestJWTMiddleware_WrongKeyword_Returns401(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	reached := false

	e.GET("/test", recordingHandler(&reached), authmw.JWTMiddleware(svc))

	user := auth.Users{TenantID: uuid.New()}
	user.BaseModel.ID = uuid.New()
	raw, _ := svc.IssueAccess(user, nil, nil, nil)

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set("Authorization", "Token "+raw) // wrong scheme
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
}

// ── JWTOrCookieMiddleware ─────────────────────────────────────────────────────

func issueToken(t *testing.T, svc *auth.TokenService) (string, auth.Users) {
	t.Helper()
	user := auth.Users{TenantID: uuid.New()}
	user.BaseModel.ID = uuid.New()
	raw, err := svc.IssueAccess(user, []string{"admin"}, nil, nil)
	if err != nil {
		t.Fatalf("IssueAccess: %v", err)
	}
	return raw, user
}

func TestJWTOrCookieMiddleware_NoHeaderNoCookie_Returns401(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	reached := false

	e.GET("/test", recordingHandler(&reached), authmw.JWTOrCookieMiddleware(svc, "eerp_access"))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
	if reached {
		t.Error("handler must not be reached with neither header nor cookie")
	}
}

func TestJWTOrCookieMiddleware_HeaderPresent_UsesHeaderNotCookie(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	raw, user := issueToken(t, svc)

	var captured auth.Identity
	e.GET("/test", func(c *echo.Context) error {
		captured, _ = auth.IdentityFromContext(c.Request().Context())
		return c.String(http.StatusOK, "ok")
	}, authmw.JWTOrCookieMiddleware(svc, "eerp_access"))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	req.AddCookie(&http.Cookie{Name: "eerp_access", Value: "garbage-should-be-ignored"})
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if captured.UserID != user.ID {
		t.Errorf("UserID = %v, want %v (should authenticate off the header, not the garbage cookie)", captured.UserID, user.ID)
	}
}

func TestJWTOrCookieMiddleware_NoHeader_FallsBackToCookie(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	raw, user := issueToken(t, svc)

	var captured auth.Identity
	e.GET("/test", func(c *echo.Context) error {
		captured, _ = auth.IdentityFromContext(c.Request().Context())
		return c.String(http.StatusOK, "ok")
	}, authmw.JWTOrCookieMiddleware(svc, "eerp_access"))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.AddCookie(&http.Cookie{Name: "eerp_access", Value: raw})
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if captured.UserID != user.ID {
		t.Errorf("UserID = %v, want %v", captured.UserID, user.ID)
	}
}

func TestJWTOrCookieMiddleware_InvalidCookie_Returns401(t *testing.T) {
	e := testEcho()
	svc := newSvc()
	reached := false

	e.GET("/test", recordingHandler(&reached), authmw.JWTOrCookieMiddleware(svc, "eerp_access"))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.AddCookie(&http.Cookie{Name: "eerp_access", Value: "not.a.real.token"})
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
	if reached {
		t.Error("handler must not be reached with an invalid cookie token")
	}
}

func TestAudienceIsEnforced(t *testing.T) {
	svc := newSvc()
	erpTok, _ := svc.IssueAccess(auth.Users{ID: uuid.New(), TenantID: uuid.New()}, nil, nil, nil)
	siteTok, _ := svc.IssueAccess(auth.Users{ID: uuid.New(), TenantID: uuid.New(), Kind: auth.KindWebsite}, nil, nil, nil)
	tests := []struct {
		name  string
		mw    echo.MiddlewareFunc
		token string
		want  int
	}{
		{"erp token on erp route", authmw.JWTMiddleware(svc), erpTok, http.StatusOK},
		{"website token on erp route", authmw.JWTMiddleware(svc), siteTok, http.StatusForbidden},
		{"website token on cookie route", authmw.JWTOrCookieMiddleware(svc, "eerp_access"), siteTok, http.StatusForbidden},
		{"website token on website route", authmw.WebsiteJWTMiddleware(svc), siteTok, http.StatusOK},
		{"erp token on website route", authmw.WebsiteJWTMiddleware(svc), erpTok, http.StatusForbidden},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := testEcho()
			reached := false
			e.GET("/t", recordingHandler(&reached), tt.mw)
			req := httptest.NewRequest(http.MethodGet, "/t", nil)
			req.Header.Set("Authorization", "Bearer "+tt.token)
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Errorf("status = %d, want %d", rec.Code, tt.want)
			}
		})
	}
}

func TestOptionalWebsiteJWT(t *testing.T) {
	svc := newSvc()
	siteTok, _ := svc.IssueAccess(auth.Users{ID: uuid.New(), TenantID: uuid.New(), Kind: auth.KindWebsite}, nil, nil, nil)
	erpTok, _ := svc.IssueAccess(auth.Users{ID: uuid.New(), TenantID: uuid.New()}, nil, nil, nil)
	for _, tt := range []struct {
		name, header string
		want         int
		wantIdentity bool
	}{
		{"anonymous", "", http.StatusOK, false},
		{"website token", "Bearer " + siteTok, http.StatusOK, true},
		{"erp token", "Bearer " + erpTok, http.StatusForbidden, false},
		{"garbage", "Bearer x", http.StatusUnauthorized, false},
		{"non-bearer scheme", "Basic x", http.StatusUnauthorized, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := testEcho()
			var got bool
			e.GET("/t", func(c *echo.Context) error {
				_, got = auth.IdentityFromContext(c.Request().Context())
				return c.NoContent(http.StatusOK)
			}, authmw.OptionalWebsiteJWTMiddleware(svc))
			req := httptest.NewRequest(http.MethodGet, "/t", nil)
			if tt.header != "" {
				req.Header.Set("Authorization", tt.header)
			}
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			if rec.Code != tt.want || got != tt.wantIdentity {
				t.Errorf("code=%d identity=%v, want %d %v", rec.Code, got, tt.want, tt.wantIdentity)
			}
		})
	}
}

// An OAuth MCP token (aud "mcp", ADR-043) is accepted only where the request is
// marked as MCP's: never as an ERP session, never on the website.
func TestJWTMiddleware_MCPAudience(t *testing.T) {
	svc := newSvc()
	user := auth.Users{Email: "a@b.c"}
	user.ID, user.TenantID = uuid.New(), uuid.New()
	grant := uuid.New()
	mcpToken, err := svc.IssueMCPAccess(user, nil, nil, nil, grant, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	erpToken, _ := svc.IssueAccess(user, nil, nil, nil)
	website := user
	website.Kind = auth.KindWebsite
	siteToken, _ := svc.IssueAccess(website, nil, nil, nil)

	markMCP := func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			c.SetRequest(c.Request().WithContext(auth.WithMCPRequest(c.Request().Context())))
			return next(c)
		}
	}
	var seen auth.Identity
	ok := func(c *echo.Context) error {
		seen = auth.MustIdentity(c.Request().Context())
		return c.NoContent(http.StatusOK)
	}
	e := testEcho()
	e.GET("/erp", ok, authmw.JWTMiddleware(svc))
	e.GET("/mcp", ok, markMCP, authmw.JWTMiddleware(svc))
	e.GET("/site", ok, authmw.WebsiteJWTMiddleware(svc))

	for _, tc := range []struct {
		path, token string
		want        int
	}{
		{"/erp", mcpToken, http.StatusForbidden},
		{"/site", mcpToken, http.StatusForbidden},
		{"/mcp", mcpToken, http.StatusOK},
		{"/mcp", erpToken, http.StatusOK}, // an ERP token still works on MCP (Claude Code, scripts)
		{"/mcp", siteToken, http.StatusForbidden},
		{"/erp", erpToken, http.StatusOK},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: %d, want %d", tc.path, rec.Code, tc.want)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/mcp", nil)
	req.Header.Set("Authorization", "Bearer "+mcpToken)
	e.ServeHTTP(httptest.NewRecorder(), req)
	if seen.GrantID != grant || seen.UserID != user.ID {
		t.Errorf("identity %+v, want the grant and user", seen)
	}
}

type revokeAll struct{}

func (revokeAll) Revoked(context.Context, uuid.UUID, time.Time) (bool, error) { return true, nil }

// A token issued before its user's sessions were revoked is refused.
func TestJWTMiddleware_RevokedSession_Returns401(t *testing.T) {
	e := testEcho()
	svc := newSvc().WithRevocations(revokeAll{})
	reached := false
	e.GET("/test", recordingHandler(&reached), authmw.JWTMiddleware(svc))
	raw, err := svc.IssueAccess(auth.Users{BaseModel: model.BaseModel{ID: uuid.New()}}, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || reached {
		t.Errorf("status = %d reached = %v, want 401 unreached", rec.Code, reached)
	}
}
