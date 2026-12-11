package auth

import (
	"fmt"
	"slices"
	"context"
	"time"

	"core/internal/types"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

// AudienceWebsite marks a website-visitor token (ADR-024). ERP tokens carry no audience.
const AudienceWebsite = "website"

// IsWebsite reports whether the token was issued to a website user.
func (c *Claims) IsWebsite() bool { return slices.Contains(c.Audience, AudienceWebsite) }

// AudienceMCP marks a token issued to an OAuth MCP client (ADR-043). It is
// accepted only on the MCP endpoint and the API calls MCP makes on its behalf.
const AudienceMCP = "mcp"

// IsMCP reports whether the token was issued to an OAuth MCP client.
func (c *Claims) IsMCP() bool { return slices.Contains(c.Audience, AudienceMCP) }

// Claims is the JWT payload for access tokens.
type Claims struct {
	Sub    uuid.UUID `json:"sub"`
	Tenant uuid.UUID `json:"tenant"`
	Roles  []string  `json:"roles"`
	// Groups carries the role-derived, transitively-belonged-to technical
	// names (auth.UserRepository.FindGroups) — read back by
	// core/orm/access.WithGroups so the generic CRUD layer can omit
	// group-gated fields for a caller who doesn't hold them. Same "resolved
	// once at issue time" posture as Permissions below.
	Groups []string `json:"groups,omitempty"`
	// Permissions carries the role-derived permission codes so the frontend's
	// session mirror can gate UI (Create buttons, <Can>) without a round-trip.
	// UI convenience only — Go still authorizes every call from the DB, so a
	// stale claim (grants changed mid-token) can never widen real access.
	Permissions []string `json:"permissions,omitempty"`
	// MustChangePassword mirrors Users.MustChangePassword at issue time — read
	// by core/internal/middleware.PermissionMiddleware to lock the caller down
	// to the self-service credential-change route until they comply. Unlike
	// Permissions this IS a real gate, not just a UI mirror (see that
	// middleware's own doc comment on why a stale claim here is acceptable:
	// the token's own short TTL bounds how long a just-cleared flag can still
	// read as set).
	MustChangePassword bool `json:"must_change_password,omitempty"`
	// GrantID is the OAuth grant an MCP token was issued under (aud "mcp"
	// only): revoking the grant ends the token at once.
	GrantID uuid.UUID `json:"gid,omitempty"`
	jwt.RegisteredClaims
}

// TokenService issues and validates HS256 JWTs signed with master_key.
type TokenService struct {
	cfg         *types.Config
	revocations revocationChecker
}

type revocationChecker interface {
	Revoked(ctx context.Context, user uuid.UUID, issuedAt time.Time) (bool, error)
}

// WithRevocations makes Revoked consult r (nil = no token is ever revoked).
func (t *TokenService) WithRevocations(r revocationChecker) *TokenService {
	t.revocations = r
	return t
}

// Revoked reports whether claims' user had their sessions revoked after the
// token was issued.
func (t *TokenService) Revoked(ctx context.Context, claims *Claims) (bool, error) {
	if t.revocations == nil || claims.IssuedAt == nil {
		return false, nil
	}
	return t.revocations.Revoked(ctx, claims.Sub, claims.IssuedAt.Time)
}

// NewTokenService constructs a TokenService. cfg must have a non-empty MasterPassword.
func NewTokenService(cfg *types.Config) *TokenService {
	return &TokenService{cfg: cfg}
}

// IssueAccess issues a signed access token embedding user ID, tenant ID, roles,
// the role-derived group closure (see Claims.Groups), and the role-derived
// permission codes (see Claims.Permissions), valid for the configured
// access_ttl_seconds.
func (t *TokenService) IssueAccess(user Users, roles []string, groups []string, permissions []string) (string, error) {
	return t.IssueAccessWithTTL(user, roles, groups, permissions, t.accessTTL())
}

// IssueAccessWithTTL is IssueAccess with an explicit expiry instead of the
// configured access_ttl_seconds — for short-lived, narrowly-scoped tokens
// (e.g. the PDF report pipeline's internal print URL, docs/adr/ADR-010) that
// must not remain a valid credential for a full session.
func (t *TokenService) IssueAccessWithTTL(user Users, roles []string, groups []string, permissions []string, ttl time.Duration) (string, error) {
	claims := Claims{
		Sub:                user.ID,
		Tenant:             user.TenantID,
		Roles:              roles,
		Groups:             groups,
		Permissions:        permissions,
		MustChangePassword: user.MustChangePassword,
		Subject:            user.ID.String(),
		IssuedAt:           jwt.NewNumericDate(time.Now()),
		ExpiresAt:          jwt.NewNumericDate(time.Now().Add(ttl)),
	}
	if user.IsWebsite() {
		claims.Audience = jwt.ClaimStrings{AudienceWebsite}
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString([]byte(t.cfg.MasterPassword))
	if err != nil {
		return "", fmt.Errorf("token: sign access: %w", err)
	}
	return signed, nil
}

// IssueMCPAccess issues an access token for an OAuth MCP client: the user's
// usual claims, audience "mcp", and the grant it belongs to.
func (t *TokenService) IssueMCPAccess(user Users, roles, groups, permissions []string, grant uuid.UUID, ttl time.Duration) (string, error) {
	claims := Claims{
		Sub: user.ID, Tenant: user.TenantID, Roles: roles, Groups: groups, Permissions: permissions,
		MustChangePassword: user.MustChangePassword, GrantID: grant,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   user.ID.String(),
			Audience:  jwt.ClaimStrings{AudienceMCP},
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(ttl)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(t.cfg.MasterPassword))
	if err != nil {
		return "", fmt.Errorf("token: sign mcp access: %w", err)
	}
	return signed, nil
}

// IssueRefresh issues a minimal signed refresh token (sub only, no roles).
func (t *TokenService) IssueRefresh(userID uuid.UUID) (string, error) {
	ttl := t.refreshTTL()
	claims := jwt.RegisteredClaims{
		Subject:   userID.String(),
		IssuedAt:  jwt.NewNumericDate(time.Now()),
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(ttl)),
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString([]byte(t.cfg.MasterPassword))
	if err != nil {
		return "", fmt.Errorf("token: sign refresh: %w", err)
	}
	return signed, nil
}

// ParseAccess validates a raw access token and returns the claims.
func (t *TokenService) ParseAccess(raw string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(raw, &Claims{}, t.keyFunc())
	if err != nil {
		return nil, fmt.Errorf("token: parse access: %w", err)
	}
	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, fmt.Errorf("token: parse access: invalid claims")
	}
	return claims, nil
}

// ParseRefresh validates a raw refresh token and returns the user ID.
func (t *TokenService) ParseRefresh(raw string) (uuid.UUID, error) {
	token, err := jwt.ParseWithClaims(raw, &jwt.RegisteredClaims{}, t.keyFunc())
	if err != nil {
		return uuid.Nil, fmt.Errorf("token: parse refresh: %w", err)
	}
	claims, ok := token.Claims.(*jwt.RegisteredClaims)
	if !ok || !token.Valid {
		return uuid.Nil, fmt.Errorf("token: parse refresh: invalid claims")
	}
	id, err := uuid.Parse(claims.Subject)
	if err != nil {
		return uuid.Nil, fmt.Errorf("token: parse refresh: bad subject: %w", err)
	}
	return id, nil
}

func (t *TokenService) keyFunc() jwt.Keyfunc {
	return func(token *jwt.Token) (any, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("token: unexpected signing method: %v", token.Header["alg"])
		}
		return []byte(t.cfg.MasterPassword), nil
	}
}

func (t *TokenService) accessTTL() time.Duration {
	return t.accessTTLDuration()
}

func (t *TokenService) accessTTLDuration() time.Duration {
	if t.cfg.AccessTTLSeconds > 0 {
		return time.Duration(t.cfg.AccessTTLSeconds) * time.Second
	}
	return time.Hour
}

func (t *TokenService) accessTTLSeconds() int {
	if t.cfg.AccessTTLSeconds > 0 {
		return t.cfg.AccessTTLSeconds
	}
	return 3600
}

func (t *TokenService) refreshTTL() time.Duration {
	return t.refreshTTLDuration()
}

func (t *TokenService) refreshTTLDuration() time.Duration {
	if t.cfg.RefreshTTLSeconds > 0 {
		return time.Duration(t.cfg.RefreshTTLSeconds) * time.Second
	}
	return 7 * 24 * time.Hour
}

// AccessTTL is the configured ERP access token lifetime.
func (t *TokenService) AccessTTL() time.Duration { return t.accessTTLDuration() }

// RefreshTTL is the configured refresh token lifetime.
func (t *TokenService) RefreshTTL() time.Duration { return t.refreshTTLDuration() }
