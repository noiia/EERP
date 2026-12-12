package auth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"golang.org/x/crypto/bcrypt"
)

const refreshCookieName = "refresh_token"

// ── Call-site interfaces (defined here, not at implementation) ────────────────

type userQuerier interface {
	FindByEmail(ctx context.Context, email string) (Users, error)
	FindByID(ctx context.Context, id uuid.UUID) (Users, error)
	FindRoleNames(ctx context.Context, userID uuid.UUID) ([]string, error)
	FindGroups(ctx context.Context, userID uuid.UUID) ([]string, error)
}

type tokenIssuer interface {
	IssueAccess(user Users, roles []string, groups []string, permissions []string) (string, error)
	IssueRefresh(userID uuid.UUID) (string, error)
	ParseRefresh(raw string) (uuid.UUID, error)
	accessTTLSeconds() int // lowercase: only implementations in this package
	refreshTTLDuration() time.Duration
}

// permissionSource resolves the effective permission codes for a role set —
// embedded in the access token so the frontend session mirror can gate UI.
type permissionSource interface {
	ForRoles(ctx context.Context, roles []string) ([]string, error)
}

type refreshStorer interface {
	Save(ctx context.Context, userID uuid.UUID, rawToken string, expiresAt time.Time) error
	Validate(ctx context.Context, userID uuid.UUID, rawToken string) error
	RevokeAll(ctx context.Context, userID uuid.UUID) error
}

// Handler serves the public auth endpoints.
type Handler struct {
	users   userQuerier
	tokens  tokenIssuer
	refresh refreshStorer
	perms   permissionSource
	// website flips this handler to the visitor flavour (ADR-024): only
	// kind=website users of siteTenant may log in / refresh, and Signup works.
	website    bool
	siteTenant uuid.UUID
	creator    WebsiteUserCreator
	siteURL    string               // verification links point here
	policies   *PasswordPolicyStore // signup's password policy; nil = the default
	// markWeak flags a staff account whose sign-in password breaks the policy
	// (nil = no check); exemptWeak skips accounts that may stay weak.
	markWeak   func(ctx context.Context, user uuid.UUID) error
	exemptWeak func(Users) bool
}

// WithPasswordPolicy makes signup follow the site tenant's stored policy (#114).
// WithWeakPasswordCheck turns on the sign-in check: a staff password breaking
// the workspace policy (only known at sign-in — hashes are all that's stored)
// marks the account for a forced change through mark.
func (h *Handler) WithWeakPasswordCheck(mark func(ctx context.Context, user uuid.UUID) error, exempt func(Users) bool) *Handler {
	h.markWeak, h.exemptWeak = mark, exempt
	return h
}

func (h *Handler) WithPasswordPolicy(s *PasswordPolicyStore) *Handler {
	h.policies = s
	return h
}

// WebsiteUserCreator creates a website account (Task 8: *UserRepository).
type WebsiteUserCreator interface {
	CreateWebsiteUser(ctx context.Context, tenantID uuid.UUID, email, password, name, siteURL string) (Users, error)
}

// ForWebsite returns a copy serving website (visitor) accounts.
func (h Handler) ForWebsite(siteTenant uuid.UUID, creator WebsiteUserCreator, siteURL string) *Handler {
	h.website, h.siteTenant, h.creator, h.siteURL = true, siteTenant, creator, siteURL
	return &h
}

// kindMatches: a handler only ever authenticates its own kind of user.
func (h *Handler) kindMatches(u Users) bool {
	return u.IsWebsite() == h.website && (!h.website || u.TenantID == h.siteTenant)
}

// NewHandler constructs an auth Handler from its dependencies (interfaces, so tests can pass fakes).
func NewHandler(users userQuerier, tokens tokenIssuer, refresh refreshStorer, perms permissionSource) *Handler {
	return &Handler{users: users, tokens: tokens, refresh: refresh, perms: perms}
}

// ── Response types ────────────────────────────────────────────────────────────

type tokenResponse struct {
	AccessToken string `json:"access_token"`
	TokenType   string `json:"token_type"`
	ExpiresIn   int    `json:"expires_in"`
}

type errorBody struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"request_id"`
}

type errEnvelope struct {
	Error errorBody `json:"error"`
}

// ── Handlers ──────────────────────────────────────────────────────────────────

// dummyHash is a valid bcrypt hash generated once at startup, at the same cost as
// stored password hashes (bcrypt.DefaultCost). The login handler compares against it
// when the email is unknown so that path performs the same KDF work as a real
// credential check — closing the timing side-channel that would otherwise reveal
// whether an account exists. Generating it (rather than hard-coding a literal) keeps
// the cost in lock-step with DefaultCost if it is ever changed.
var dummyHash = mustDummyHash()

func mustDummyHash() []byte {
	h, err := bcrypt.GenerateFromPassword([]byte("timing-attack-mitigation-constant"), bcrypt.DefaultCost)
	if err != nil {
		panic("auth: cannot generate timing-mitigation dummy hash: " + err.Error())
	}
	return h
}

// Login handles POST /api/v{version}/auth/login.
func (h *Handler) Login(c *echo.Context) error {
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := c.Bind(&req); err != nil {
		return h.unauthMsg(c, "Invalid email or password.")
	}

	const errMsg = "Invalid email or password."
	if h.website {
		req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	}

	user, err := h.users.FindByEmail(c.Request().Context(), req.Email)
	if err != nil {
		if errors.Is(err, orm.ErrNotFound) || errors.Is(err, ErrUserNotFound) {
			// Do the same bcrypt work for an unknown user as for a real one, so the
			// response time does not reveal whether the email exists. dummyHash is a
			// valid hash at the same cost as stored passwords, so this comparison runs
			// the full KDF (the previous placeholder was not a valid hash, so bcrypt
			// returned instantly and the timing side-channel remained open).
			_ = bcrypt.CompareHashAndPassword(dummyHash, []byte(req.Password))
			return h.unauthMsg(c, errMsg)
		}
		return fmt.Errorf("login: %w", err)
	}

	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.Password)); err != nil {
		return h.unauthMsg(c, errMsg)
	}

	if user.DeletedAt != nil || !h.kindMatches(user) {
		return h.unauthMsg(c, errMsg)
	}
	if !h.website && h.markWeak != nil && !user.MustChangePassword && (h.exemptWeak == nil || !h.exemptWeak(user)) {
		policy, err := h.policies.policyFor(c.Request().Context(), user.TenantID)
		if err != nil {
			return fmt.Errorf("login: password policy: %w", err)
		}
		if len(policy.Check(req.Password)) > 0 {
			if err := h.markWeak(c.Request().Context(), user.ID); err != nil {
				return fmt.Errorf("login: flag weak password: %w", err)
			}
			user.MustChangePassword = true
		}
	}

	return h.issueSession(c, user)
}

// issueSession resolves roles/groups/permissions and issues the access token
// plus refresh cookie for an already-authenticated user (Login, Signup).
func (h *Handler) issueSession(c *echo.Context, user Users) error {

	roles, err := h.users.FindRoleNames(c.Request().Context(), user.ID)
	if err != nil {
		return fmt.Errorf("login: find roles: %w", err)
	}

	groups, err := h.users.FindGroups(c.Request().Context(), user.ID)
	if err != nil {
		return fmt.Errorf("login: find groups: %w", err)
	}

	permissions, err := h.perms.ForRoles(c.Request().Context(), roles)
	if err != nil {
		return fmt.Errorf("login: resolve permissions: %w", err)
	}

	accessToken, err := h.tokens.IssueAccess(user, roles, groups, permissions)
	if err != nil {
		return fmt.Errorf("login: issue access token: %w", err)
	}

	rawRefresh, err := h.tokens.IssueRefresh(user.ID)
	if err != nil {
		return fmt.Errorf("login: issue refresh token: %w", err)
	}

	expiresAt := time.Now().Add(h.tokens.refreshTTLDuration())
	if err := h.refresh.Save(c.Request().Context(), user.ID, rawRefresh, expiresAt); err != nil {
		return fmt.Errorf("login: save refresh token: %w", err)
	}

	h.setRefreshCookie(c, rawRefresh, expiresAt)

	return c.JSON(http.StatusOK, tokenResponse{
		AccessToken: accessToken,
		TokenType:   "Bearer",
		ExpiresIn:   h.tokens.accessTTLSeconds(),
	})
}

// Refresh handles POST /api/v{version}/auth/refresh.
func (h *Handler) Refresh(c *echo.Context) error {
	rawRefresh := h.readRefreshToken(c)
	if rawRefresh == "" {
		return h.unauthMsg(c, "Authentication required.")
	}

	userID, err := h.tokens.ParseRefresh(rawRefresh)
	if err != nil {
		return h.unauthMsg(c, "Authentication required.")
	}

	if err := h.refresh.Validate(c.Request().Context(), userID, rawRefresh); err != nil {
		if errors.Is(err, ErrTokenReplayed) {
			_ = h.refresh.RevokeAll(c.Request().Context(), userID)
		}
		return h.unauthMsg(c, "Authentication required.")
	}

	user, err := h.users.FindByID(c.Request().Context(), userID)
	if err != nil || user.DeletedAt != nil || !h.kindMatches(user) {
		return h.unauthMsg(c, "Authentication required.")
	}

	roles, err := h.users.FindRoleNames(c.Request().Context(), user.ID)
	if err != nil {
		return fmt.Errorf("refresh: find roles: %w", err)
	}

	groups, err := h.users.FindGroups(c.Request().Context(), user.ID)
	if err != nil {
		return fmt.Errorf("refresh: find groups: %w", err)
	}

	permissions, err := h.perms.ForRoles(c.Request().Context(), roles)
	if err != nil {
		return fmt.Errorf("refresh: resolve permissions: %w", err)
	}

	accessToken, err := h.tokens.IssueAccess(user, roles, groups, permissions)
	if err != nil {
		return fmt.Errorf("refresh: issue access token: %w", err)
	}

	newRefresh, err := h.tokens.IssueRefresh(user.ID)
	if err != nil {
		return fmt.Errorf("refresh: issue refresh token: %w", err)
	}

	expiresAt := time.Now().Add(h.tokens.refreshTTLDuration())
	if err := h.refresh.Save(c.Request().Context(), user.ID, newRefresh, expiresAt); err != nil {
		return fmt.Errorf("refresh: save refresh token: %w", err)
	}

	h.setRefreshCookie(c, newRefresh, expiresAt)

	return c.JSON(http.StatusOK, tokenResponse{
		AccessToken: accessToken,
		TokenType:   "Bearer",
		ExpiresIn:   h.tokens.accessTTLSeconds(),
	})
}

// Logout handles POST /api/v{version}/auth/logout.
func (h *Handler) Logout(c *echo.Context) error {
	rawRefresh := h.readRefreshToken(c)
	if rawRefresh != "" {
		if userID, err := h.tokens.ParseRefresh(rawRefresh); err == nil {
			_ = h.refresh.RevokeAll(c.Request().Context(), userID)
		}
	}

	cookie := &http.Cookie{
		Name:     refreshCookieName,
		Value:    "",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
		Path:     "/",
	}
	c.SetCookie(cookie)
	return c.NoContent(http.StatusNoContent)
}

// ── helpers ───────────────────────────────────────────────────────────────────

func (h *Handler) readRefreshToken(c *echo.Context) string {
	if cookie, err := c.Cookie(refreshCookieName); err == nil && cookie.Value != "" {
		return cookie.Value
	}
	var body struct {
		RefreshToken string `json:"refresh_token"`
	}
	_ = c.Bind(&body)
	return body.RefreshToken
}

func (h *Handler) setRefreshCookie(c *echo.Context, token string, expiresAt time.Time) {
	cookie := &http.Cookie{
		Name:     refreshCookieName,
		Value:    token,
		Expires:  expiresAt,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
		Path:     "/",
	}
	c.SetCookie(cookie)
}

func (h *Handler) unauthMsg(c *echo.Context, msg string) error {
	return c.JSON(http.StatusUnauthorized, errEnvelope{
		Error: errorBody{
			Code:      "UNAUTHENTICATED",
			Message:   msg,
			RequestID: c.Response().Header().Get(echo.HeaderXRequestID),
		},
	})
}

// ErrUserNotFound is the sentinel for "user not found" that stubs can return.
var ErrUserNotFound = errors.New("user not found")

// Signup handles POST /api/v1/website/auth/signup (website flavour only).
// The "already registered" 409 does reveal that an address has an account —
// accepted for signup (standard UX); login and booking never reveal it.
func (h *Handler) Signup(c *echo.Context) error {
	if !h.website || h.creator == nil {
		return echo.NewHTTPError(http.StatusNotFound, "not found")
	}
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
		Name     string `json:"name"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "malformed body")
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if addr, err := mail.ParseAddress(email); err != nil || addr.Address != email {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid email")
	}
	policy, err := h.policies.policyFor(c.Request().Context(), h.siteTenant)
	if err != nil {
		return err
	}
	if failed := policy.Check(req.Password); len(failed) > 0 {
		return PasswordError(c, policy, failed)
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len(name) > 200 {
		return echo.NewHTTPError(http.StatusBadRequest, "name is required (max 200 characters)")
	}
	user, err := h.creator.CreateWebsiteUser(c.Request().Context(), h.siteTenant, email, req.Password, name, h.siteURL)
	if errors.Is(err, ErrEmailTaken) {
		return echo.NewHTTPError(http.StatusConflict, "this email cannot be used")
	}
	if err != nil {
		return fmt.Errorf("signup: %w", err)
	}
	return h.issueSession(c, user)
}

// IssueSessionForUser issues the normal ERP session for an already
// externally-authenticated user (LDAP/OIDC, internal/auth/providers).
// A deleted or website user gets the same generic 401 as a bad password.
func (h *Handler) IssueSessionForUser(c *echo.Context, userID uuid.UUID) error {
	user, err := h.users.FindByID(c.Request().Context(), userID)
	if err != nil {
		if errors.Is(err, orm.ErrNotFound) || errors.Is(err, ErrUserNotFound) {
			return h.unauthMsg(c, "Invalid username or password.")
		}
		return fmt.Errorf("external login: %w", err)
	}
	if user.DeletedAt != nil || !h.kindMatches(user) {
		return h.unauthMsg(c, "Invalid username or password.")
	}
	return h.issueSession(c, user)
}
