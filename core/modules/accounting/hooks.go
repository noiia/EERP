package accounting

import (
	"context"
	"sync"
	"time"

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

// LinePricer prices one unlocked line of a draft out-move from the
// workspace's price lists. The variantID is the line's variant (accounting
// lines are keyed by variant; the pricer resolves its product and base
// price), and date is the move's pricing day. ok is false when no price
// list matches, so the caller falls back to the variant's base price.
// Accounting deliberately does not import sale: app.go registers sale's
// pricer, the only implementation.
type LinePricer interface {
	PriceLine(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID, date time.Time) (unitPrice float64, ok bool)
}

var (
	linePricerMu sync.RWMutex
	linePricer   LinePricer
)

// RegisterLinePricer installs the pricer consulted by repriceMove before
// it falls back to the variant base price. Re-registering replaces the
// previous one; a nil pricer disables price-list pricing.
func RegisterLinePricer(p LinePricer) {
	linePricerMu.Lock()
	defer linePricerMu.Unlock()
	linePricer = p
}

func currentLinePricer() LinePricer {
	linePricerMu.RLock()
	defer linePricerMu.RUnlock()
	return linePricer
}

// notifyLinesChanged runs every registered callback on ex (the caller's
// executor, typically the open transaction) for the given move.
func notifyLinesChanged(ctx context.Context, ex orm.Executor, tenant, moveID uuid.UUID) error {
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
