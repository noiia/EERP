package app

import (
	"context"
	"errors"
	"sync"
	"time"

	"core/internal/auth"
	"core/internal/cron"
	"core/internal/mcpbridge"

	"github.com/google/uuid"
)

// cronTokenTTL bounds the access token a code cron's API calls carry. It is
// re-minted (roles and permissions re-read) once less than a minute is left,
// so a long run keeps working and a revoked right lags by minutes at most.
const cronTokenTTL = 5 * time.Minute

// cronAPI runs code crons' API calls (ADR-046) as their run-as user through
// the API router, via the MCP bridge's CallAs: the router stays the
// authorization boundary, exactly as for an MCP client.
type cronAPI struct {
	callAs func(ctx context.Context, authorization string, id auth.Identity, method, path string, query map[string]string, body []byte) (mcpbridge.Response, error)
	tokens *auth.TokenService
	users  *auth.UserRepository
	perms  *auth.PermissionRepository

	mu     sync.Mutex
	minted map[[2]uuid.UUID]mintedToken
}

type mintedToken struct {
	bearer  string
	id      auth.Identity
	expires time.Time
}

func newCronAPI(b *mcpbridge.Bridge, tokens *auth.TokenService, users *auth.UserRepository, perms *auth.PermissionRepository) *cronAPI {
	return &cronAPI{callAs: b.CallAs, tokens: tokens, users: users, perms: perms, minted: map[[2]uuid.UUID]mintedToken{}}
}

func (a *cronAPI) token(ctx context.Context, tenant, userID uuid.UUID) (mintedToken, error) {
	key := [2]uuid.UUID{tenant, userID} // never reuse a token across workspaces
	a.mu.Lock()
	t, ok := a.minted[key]
	a.mu.Unlock()
	if ok && time.Until(t.expires) > time.Minute {
		return t, nil
	}
	user, err := a.users.FindByID(ctx, userID)
	if err != nil || user.TenantID != tenant || user.IsWebsite() {
		return mintedToken{}, errors.New("the run-as user does not exist in this workspace")
	}
	roles, err := a.users.FindRoleNames(ctx, userID)
	if err != nil {
		return mintedToken{}, err
	}
	groups, err := a.users.FindGroups(ctx, userID)
	if err != nil {
		return mintedToken{}, err
	}
	perms, err := a.perms.ForRoles(ctx, roles)
	if err != nil {
		return mintedToken{}, err
	}
	signed, err := a.tokens.IssueAccessWithTTL(user, roles, groups, perms, cronTokenTTL)
	if err != nil {
		return mintedToken{}, err
	}
	t = mintedToken{bearer: "Bearer " + signed, id: auth.Identity{UserID: userID, TenantID: tenant, Roles: roles, Groups: groups},
		expires: time.Now().Add(cronTokenTTL)}
	a.mu.Lock()
	a.minted[key] = t
	a.mu.Unlock()
	return t, nil
}

// Call implements cron.APICaller.
func (a *cronAPI) Call(ctx context.Context, tenant, user uuid.UUID, req cron.APIRequest) (cron.APIResponse, error) {
	t, err := a.token(ctx, tenant, user)
	if err != nil {
		return cron.APIResponse{}, err
	}
	body := []byte(req.Body)
	if string(body) == "null" {
		body = nil // the SDK's "no body"
	}
	resp, err := a.callAs(ctx, t.bearer, t.id, req.Method, req.Path, req.Query, body)
	if err != nil && resp.Status == 0 {
		return cron.APIResponse{}, err
	}
	return cron.APIResponse{Status: resp.Status, Data: resp.Data}, nil
}
