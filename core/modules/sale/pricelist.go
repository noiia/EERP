package sale

import (
	"math"
	"sort"
	"time"

	"core/orm/model"

	"github.com/google/uuid"
)

// PriceList maps products to prices for a period and/or some clients (#112).
// A list with no live price_list_client row is general: it applies to every
// customer. Active and Priority are pointers so a generic create may omit
// them: NULL reads as active and priority 10.
type PriceList struct {
	model.BaseModel
	Name        string     `db:"name" json:"name"`
	Active      *bool      `db:"active" json:"active"`
	DateStart   *time.Time `db:"date_start" json:"date_start"`
	DateEnd     *time.Time `db:"date_end" json:"date_end"`
	Priority    *int       `db:"priority" json:"priority"`
	Description *string    `db:"description" json:"description"`
}

// PriceListClient maps a list to a contact (a person, or a company whose
// people it then covers through contact_company).
type PriceListClient struct {
	model.BaseModel
	PriceListID uuid.UUID `db:"price_list_id,index" json:"price_list_id"`
	ContactID   uuid.UUID `db:"contact_id" json:"contact_id"`
}

// PriceListItem is one price rule: a product (or one of its variants), from
// MinQuantity, at a fixed unit price or a discount off the base price.
type PriceListItem struct {
	model.BaseModel
	PriceListID     uuid.UUID  `db:"price_list_id,index" json:"price_list_id"`
	ProductID       uuid.UUID  `db:"product_id,index" json:"product_id"`
	VariantID       *uuid.UUID `db:"variant_id" json:"variant_id"`
	MinQuantity     *float64   `db:"min_quantity" json:"min_quantity"`
	Kind            string     `db:"kind" json:"kind"` // fixed | discount
	Price           *float64   `db:"price" json:"price"`
	DiscountPercent *float64   `db:"discount_percent" json:"discount_percent"`
}

// priceCandidate is one item of a list that applies to the document.
type priceCandidate struct {
	ListID          uuid.UUID
	Priority        int
	DateStart       *time.Time
	CreatedAt       time.Time
	VariantID       *uuid.UUID
	MinQuantity     float64
	Kind            string
	Price           *float64
	DiscountPercent *float64
}

// pickPrice returns the unit price for qty of variantID and the list that
// set it, or (base, nil) when no item matches. The winning list is the
// highest priority, then the latest start (none = oldest), then the latest
// created; inside it a variant item beats a product-wide one, then the
// highest minimum quantity.
func pickPrice(cands []priceCandidate, variantID uuid.UUID, qty, base float64) (float64, *uuid.UUID) {
	var match []priceCandidate
	for _, c := range cands {
		if c.MinQuantity <= qty && (c.VariantID == nil || *c.VariantID == variantID) {
			match = append(match, c)
		}
	}
	if len(match) == 0 {
		return base, nil
	}
	sort.SliceStable(match, func(i, j int) bool {
		a, b := match[i], match[j]
		if a.Priority != b.Priority {
			return a.Priority > b.Priority
		}
		if as, bs := startKey(a.DateStart), startKey(b.DateStart); !as.Equal(bs) {
			return as.After(bs)
		}
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.After(b.CreatedAt)
		}
		if a.ListID != b.ListID {
			return a.ListID.String() > b.ListID.String()
		}
		if (a.VariantID != nil) != (b.VariantID != nil) {
			return a.VariantID != nil
		}
		return a.MinQuantity > b.MinQuantity
	})
	best := match[0]
	price := base
	switch {
	case best.Kind == "fixed" && best.Price != nil:
		price = *best.Price
	case best.Kind == "discount" && best.DiscountPercent != nil:
		price = base * (1 - *best.DiscountPercent/100)
	}
	list := best.ListID
	return math.Round(price*100) / 100, &list
}

func startKey(t *time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	return *t
}

// pricingDay is the UTC date a document's lines are priced at: its delivery
// date when it prices on delivery and has one, else today.
func pricingDay(pricingDate *string, delivery *time.Time, now time.Time) time.Time {
	d := now
	if pricingDate != nil && *pricingDate == "delivery" && delivery != nil {
		d = *delivery
	}
	d = d.UTC()
	return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC)
}
