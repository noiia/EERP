package auth

import (
	"context"
	"core/internal/httperr"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// PasswordPolicyKey is the app_settings key (tenant-wide slot) of the
// workspace password policy (#114).
const PasswordPolicyKey = "auth.password_policy"

// maxPasswordBytes is bcrypt's input limit: longer passwords would be cut.
const maxPasswordBytes = 72

// PasswordPolicy is what a new local password must satisfy. It is checked only
// when a password is set, so existing passwords keep working.
type PasswordPolicy struct {
	MinLength      int  `json:"min_length"`
	RequireUpper   bool `json:"require_upper"`
	RequireLower   bool `json:"require_lower"`
	RequireDigit   bool `json:"require_digit"`
	RequireSpecial bool `json:"require_special"`
}

// DefaultPasswordPolicy applies to a workspace that never saved one.
var DefaultPasswordPolicy = PasswordPolicy{MinLength: 12, RequireUpper: true, RequireLower: true, RequireDigit: true, RequireSpecial: true}

// ErrInvalidPasswordPolicy: min_length outside 8..72.
var ErrInvalidPasswordPolicy = errors.New("min_length must be between 8 and 72")

// Check returns the failed rule codes, in a fixed order (min_length,
// max_length, upper, lower, digit, special); nil when pw is acceptable.
// Length counts characters; the 72 limit counts bytes. Special = neither a
// letter nor a number (a space counts).
func (p PasswordPolicy) Check(pw string) []string {
	var upper, lower, digit, special bool
	for _, r := range pw {
		switch {
		case unicode.IsUpper(r):
			upper = true
		case unicode.IsLower(r):
			lower = true
		case unicode.IsDigit(r):
			digit = true
		case !unicode.IsLetter(r) && !unicode.IsNumber(r):
			special = true
		}
	}
	var failed []string
	add := func(bad bool, code string) {
		if bad {
			failed = append(failed, code)
		}
	}
	add(utf8.RuneCountInString(pw) < p.MinLength, "min_length")
	add(len(pw) > maxPasswordBytes, "max_length")
	add(p.RequireUpper && !upper, "upper")
	add(p.RequireLower && !lower, "lower")
	add(p.RequireDigit && !digit, "digit")
	add(p.RequireSpecial && !special, "special")
	return failed
}

// Message spells the failed rules out for an error response.
func (p PasswordPolicy) Message(failed []string) string {
	labels := map[string]string{
		"min_length": fmt.Sprintf("at least %d characters", p.MinLength),
		"max_length": fmt.Sprintf("at most %d bytes", maxPasswordBytes),
		"upper":      "an uppercase letter",
		"lower":      "a lowercase letter",
		"digit":      "a digit",
		"special":    "a special character",
	}
	parts := make([]string, 0, len(failed))
	for _, f := range failed {
		parts = append(parts, labels[f])
	}
	list := strings.Join(parts, ", ")
	if n := len(parts); n > 1 {
		list = strings.Join(parts[:n-1], ", ") + " and " + parts[n-1]
	}
	return "Password must have " + list + "."
}

// PasswordError writes the 422 every password-setting path answers: the API's
// usual `fields` (the field names) plus `rules`, the failed rule codes.
func PasswordError(c *echo.Context, p PasswordPolicy, failed []string) error {
	return c.JSON(http.StatusUnprocessableEntity, map[string]any{
		"error": map[string]any{
			"code":       "VALIDATION_ERROR",
			"message":    p.Message(failed),
			"fields":     []string{"password"},
			"rules":      failed,
			"request_id": c.Response().Header().Get(echo.HeaderXRequestID),
		},
	})
}

type passwordPolicySettings interface {
	Get(ctx context.Context, tenantID, companyID uuid.UUID, key string) (string, bool, error)
	Set(ctx context.Context, tenantID, companyID uuid.UUID, key, value string) error
}

// PasswordPolicyStore reads and writes the policy in app_settings.
type PasswordPolicyStore struct {
	settings passwordPolicySettings
}

// NewPasswordPolicyStore builds a store over the settings repository.
func NewPasswordPolicyStore(settings passwordPolicySettings) *PasswordPolicyStore {
	return &PasswordPolicyStore{settings: settings}
}

// Load returns tenant's policy; absent or unreadable reads as the default, so
// a workspace is never left without one.
func (s *PasswordPolicyStore) Load(ctx context.Context, tenant uuid.UUID) (PasswordPolicy, error) {
	raw, ok, err := s.settings.Get(ctx, tenant, uuid.Nil, PasswordPolicyKey)
	if err != nil {
		return PasswordPolicy{}, fmt.Errorf("auth: load password policy: %w", err)
	}
	var p PasswordPolicy
	if !ok || json.Unmarshal([]byte(raw), &p) != nil || p.validate() != nil {
		return DefaultPasswordPolicy, nil
	}
	return p, nil
}

// Save stores tenant's policy.
func (s *PasswordPolicyStore) Save(ctx context.Context, tenant uuid.UUID, p PasswordPolicy) error {
	if err := p.validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return s.settings.Set(ctx, tenant, uuid.Nil, PasswordPolicyKey, string(raw))
}

func (p PasswordPolicy) validate() error {
	if p.MinLength < 8 || p.MinLength > maxPasswordBytes {
		return ErrInvalidPasswordPolicy
	}
	return nil
}

// policyFor loads tenant's policy; a nil store means the default.
func (s *PasswordPolicyStore) policyFor(ctx context.Context, tenant uuid.UUID) (PasswordPolicy, error) {
	if s == nil {
		return DefaultPasswordPolicy, nil
	}
	return s.Load(ctx, tenant)
}

// GetSettings handles GET /api/v1/settings/auth/password_policy (settings:auth:read).
func (s *PasswordPolicyStore) GetSettings(c *echo.Context) error {
	p, err := s.Load(c.Request().Context(), MustIdentity(c.Request().Context()).TenantID)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, p)
}

// PutSettings handles PUT /api/v1/settings/auth/password_policy (settings:auth:write).
func (s *PasswordPolicyStore) PutSettings(c *echo.Context) error {
	var p PasswordPolicy
	if err := c.Bind(&p); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if err := s.Save(c.Request().Context(), MustIdentity(c.Request().Context()).TenantID, p); err != nil {
		if errors.Is(err, ErrInvalidPasswordPolicy) {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Minimum length must be between 8 and 72.")
		}
		return err
	}
	return c.JSON(http.StatusOK, p)
}

// Public handles the anonymous GET /api/v1/auth/password_policy: tenant's
// policy (the site tenant), nothing secret, for the live rule checklists.
func (s *PasswordPolicyStore) Public(tenant uuid.UUID) echo.HandlerFunc {
	return func(c *echo.Context) error {
		p, err := s.policyFor(c.Request().Context(), tenant)
		if err != nil {
			return err
		}
		return c.JSON(http.StatusOK, p)
	}
}
