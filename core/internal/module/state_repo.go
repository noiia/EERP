package module

import (
	"context"
	"fmt"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// stateStore reads and writes module_state rows, the authority for a module's
// active flag (docs/superpowers/specs/2026-12-06-module-state-in-database-design.md).
type stateStore struct {
	repo *orm.Repository[ModuleState]
	db   *orm.DB
}

func newStateStore(db *orm.DB) *stateStore {
	return &stateStore{repo: orm.MustRepo[ModuleState](db), db: db}
}

// get returns name's row, or nil when none exists.
func (s *stateStore) get(ctx context.Context, name string) (*ModuleState, error) {
	rows, err := s.repo.FindAll(ctx, orm.Cond("name = $1", name))
	if err != nil {
		return nil, fmt.Errorf("module state: find %s: %w", name, err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return &rows[0], nil
}

// upsert inserts st or updates its active/manifest by name; data_purged_at is
// never touched here (clearPurged owns it).
func (s *stateStore) upsert(ctx context.Context, st ModuleState) error {
	if st.ID == uuid.Nil {
		st.ID = uuid.Must(uuid.NewV7())
	}
	_, err := s.repo.Upsert(ctx, st, []string{"name"},
		"active = EXCLUDED.active, manifest = EXCLUDED.manifest, manifest_hash = EXCLUDED.manifest_hash, updated_at = now()")
	if err != nil {
		return fmt.Errorf("module state: upsert %s: %w", st.Name, err)
	}
	return nil
}

func (s *stateStore) update(ctx context.Context, name string, set map[string]any) error {
	set["updated_at"] = time.Now()
	q := s.repo.UpdateQuery().Where(orm.Cond("name = $1", name))
	for col, v := range set {
		q = q.Set(col, v)
	}
	if _, err := q.Exec(ctx, s.db); err != nil {
		return fmt.Errorf("module state: update %s: %w", name, err)
	}
	return nil
}

func (s *stateStore) setActive(ctx context.Context, name string, active bool) error {
	return s.update(ctx, name, map[string]any{"active": active})
}

// setHash records the hash of the module.json Patch just wrote, so the next
// boot sees it as unchanged. The stored manifest stays the file as a human or
// release last wrote it: a later reset of the file to those bytes must not
// look like an edit of `active` (state.go reconcile).
func (s *stateStore) setHash(ctx context.Context, name, hash string) error {
	return s.update(ctx, name, map[string]any{"manifest_hash": hash})
}

func (s *stateStore) clearPurged(ctx context.Context, name string) error {
	return s.update(ctx, name, map[string]any{"data_purged_at": nil})
}

func (s *stateStore) all(ctx context.Context) (map[string]ModuleState, error) {
	rows, err := s.repo.FindAll(ctx)
	if err != nil {
		return nil, fmt.Errorf("module state: list: %w", err)
	}
	out := make(map[string]ModuleState, len(rows))
	for _, r := range rows {
		out[r.Name] = r
	}
	return out, nil
}
