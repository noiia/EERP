package accounting

import (
	"context"
	"sync"

	"core/orm"

	"github.com/google/uuid"
)

// OnLinesChanged callbacks run in the same transaction after any line write,
// post, cancel or reverse, so downstream modules (sale, event,
// propertymanagement) can react to a move's lines changing atomically with
// the write itself.
var (
	linesChangedMu sync.RWMutex
	linesChanged   []func(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error
)

// OnLinesChanged registers fn to be called by notifyLinesChanged.
func OnLinesChanged(fn func(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error) {
	linesChangedMu.Lock()
	defer linesChangedMu.Unlock()
	linesChanged = append(linesChanged, fn)
}

// notifyLinesChanged runs every registered callback on ex (the caller's
// executor, typically the open transaction) for the given move.
func (h *Handler) notifyLinesChanged(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error {
	linesChangedMu.RLock()
	callbacks := append([]func(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error(nil), linesChanged...)
	linesChangedMu.RUnlock()
	for _, fn := range callbacks {
		if err := fn(ctx, ex, tenant, moveID); err != nil {
			return err
		}
	}
	return nil
}
