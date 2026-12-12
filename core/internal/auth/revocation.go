package auth

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// revocationTTL bounds how long another replica keeps accepting a revoked
// session: each user's revocation time is re-read at most this often.
const revocationTTL = 30 * time.Second

// SessionRevocations ends every session a user holds: access tokens issued at
// or before users.sessions_revoked_at are refused by the JWT middleware.
type SessionRevocations struct {
	load  func(ctx context.Context, user uuid.UUID) (*time.Time, error)
	store func(ctx context.Context, user uuid.UUID) error
	now   func() time.Time

	mu    sync.Mutex
	cache map[uuid.UUID]revocationEntry
}

type revocationEntry struct {
	at       *time.Time
	loadedAt time.Time
}

func NewSessionRevocations(db *orm.DB) *SessionRevocations {
	users := orm.MustRepo[Users](db)
	return &SessionRevocations{
		load: func(ctx context.Context, user uuid.UUID) (*time.Time, error) {
			var at *time.Time
			err := db.QueryRow(ctx, "SELECT sessions_revoked_at FROM users WHERE id = $1", user).Scan(&at)
			if errors.Is(err, orm.ErrNotFound) {
				return nil, nil
			}
			return at, err
		},
		store: func(ctx context.Context, user uuid.UUID) error {
			_, err := users.UpdateQuery().Set("sessions_revoked_at", time.Now()).
				Where(orm.Cond("id = $1", user)).Exec(ctx, db)
			return err
		},
		now:   time.Now,
		cache: map[uuid.UUID]revocationEntry{},
	}
}

// Revoke ends the user's current sessions (on this replica at once).
func (r *SessionRevocations) Revoke(ctx context.Context, user uuid.UUID) error {
	if err := r.store(ctx, user); err != nil {
		return fmt.Errorf("revoke sessions: %w", err)
	}
	r.mu.Lock()
	delete(r.cache, user)
	r.mu.Unlock()
	return nil
}

// Revoked reports whether a token issued at issuedAt (a JWT iat, whole
// seconds) predates the user's last revocation.
func (r *SessionRevocations) Revoked(ctx context.Context, user uuid.UUID, issuedAt time.Time) (bool, error) {
	r.mu.Lock()
	e, ok := r.cache[user]
	r.mu.Unlock()
	if !ok || r.now().Sub(e.loadedAt) >= revocationTTL {
		at, err := r.load(ctx, user)
		if err != nil {
			return false, fmt.Errorf("session revocation: %w", err)
		}
		e = revocationEntry{at: at, loadedAt: r.now()}
		r.mu.Lock()
		r.cache[user] = e
		r.mu.Unlock()
	}
	// iat is truncated to the second: a token from the revocation's own second
	// counts as revoked (a sign-in in that very second must just retry).
	return e.at != nil && !issuedAt.After(e.at.Truncate(time.Second)), nil
}
