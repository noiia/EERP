package sale

import (
	"context"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// LinePricer is sale's accounting.LinePricer: a variant's unit price from
// the general price lists in effect on date, or ok=false when no list
// matches (including an unknown variant) so accounting falls back to the
// variant's base price. The interface carries no partner or quantity, so
// client-specific lists and quantity breaks above one unit do not apply
// here; the same priceCandidates/pickPrice rules as a document line do.
type LinePricer struct{}

// NewLinePricer returns the pricer app.go registers with accounting.
func NewLinePricer() *LinePricer { return &LinePricer{} }

func (p *LinePricer) PriceLine(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID, date time.Time) (float64, bool) {
	_, product, variant, err := loadVariant(ctx, ex, tenant, variantID)
	if err != nil {
		return 0, false
	}
	cands, err := priceCandidates(ctx, ex, tenant, docPricing{Day: pricingDay(nil, nil, date)}, []uuid.UUID{product.ID})
	if err != nil {
		return 0, false
	}
	price, list := pickPrice(cands[product.ID], variantID, 1, resolveUnitPrice(product, variant))
	if list == nil {
		return 0, false
	}
	return price, true
}
