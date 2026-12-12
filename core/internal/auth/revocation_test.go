package auth

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestSessionRevocations(t *testing.T) {
	now := time.Date(2026, 12, 11, 10, 0, 0, 500_000_000, time.UTC)
	var revokedAt *time.Time
	loads := 0
	r := &SessionRevocations{
		load:  func(context.Context, uuid.UUID) (*time.Time, error) { loads++; return revokedAt, nil },
		store: func(context.Context, uuid.UUID) error { at := now; revokedAt = &at; return nil },
		now:   func() time.Time { return now },
		cache: map[uuid.UUID]revocationEntry{},
	}
	ctx, user := context.Background(), uuid.New()
	if got, _ := r.Revoked(ctx, user, now.Add(-time.Hour)); got {
		t.Fatal("never revoked: token refused")
	}
	if err := r.Revoke(ctx, user); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		iat  time.Time
		want bool
	}{
		{"issued a second before", now.Add(-time.Second).Truncate(time.Second), true},
		{"issued in the revocation's second", now.Truncate(time.Second), true},
		{"issued a second after", now.Add(time.Second).Truncate(time.Second), false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got, err := r.Revoked(ctx, user, c.iat); err != nil || got != c.want {
				t.Fatalf("Revoked = %v, %v; want %v", got, err, c.want)
			}
		})
	}
	if loads != 2 {
		t.Fatalf("loads = %d: Revoke must drop the cache, then reads within 30 s reuse it", loads)
	}
	now = now.Add(revocationTTL)
	r.Revoked(ctx, user, now)
	if loads != 3 {
		t.Fatalf("loads = %d after the TTL, want a fresh read", loads)
	}
}
