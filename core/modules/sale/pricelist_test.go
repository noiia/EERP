package sale

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func f64(v float64) *float64 { return &v }

func TestPickPrice(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	l1, l2 := uuid.New(), uuid.New()
	day := func(d int) *time.Time { v := time.Date(2026, 1, d, 0, 0, 0, 0, time.UTC); return &v }
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	fixed := func(list uuid.UUID, prio int, min, price float64) priceCandidate {
		return priceCandidate{ListID: list, Priority: prio, CreatedAt: t0, MinQuantity: min, Kind: "fixed", Price: f64(price)}
	}
	tests := []struct {
		name     string
		cands    []priceCandidate
		qty      float64
		want     float64
		wantList *uuid.UUID
	}{
		{"no candidates", nil, 1, 10, nil},
		{"fixed", []priceCandidate{fixed(l1, 10, 0, 8)}, 1, 8, &l1},
		{"discount 15%", []priceCandidate{{ListID: l1, Kind: "discount", DiscountPercent: f64(15)}}, 1, 8.5, &l1},
		{"rounding", []priceCandidate{{ListID: l1, Kind: "discount", DiscountPercent: f64(33.333)}}, 1, 6.67, &l1},
		{"quantity break reached", []priceCandidate{fixed(l1, 10, 0, 9), fixed(l1, 10, 10, 7)}, 12, 7, &l1},
		{"quantity break not reached", []priceCandidate{fixed(l1, 10, 0, 9), fixed(l1, 10, 10, 7)}, 9, 9, &l1},
		{"below every min", []priceCandidate{fixed(l1, 10, 5, 9)}, 2, 10, nil},
		{"other variant", []priceCandidate{{ListID: l1, VariantID: &b, Kind: "fixed", Price: f64(5)}}, 1, 10, nil},
		{"variant beats product-wide", []priceCandidate{fixed(l1, 10, 5, 9), {ListID: l1, Priority: 10, VariantID: &a, Kind: "fixed", Price: f64(6), CreatedAt: t0}}, 10, 6, &l1},
		{"priority", []priceCandidate{fixed(l1, 10, 0, 5), fixed(l2, 20, 0, 9)}, 1, 9, &l2},
		{"tie start", []priceCandidate{
			{ListID: l1, Priority: 10, DateStart: nil, Kind: "fixed", Price: f64(5)},
			{ListID: l2, Priority: 10, DateStart: day(3), Kind: "fixed", Price: f64(9)},
		}, 1, 9, &l2},
		{"tie start later wins", []priceCandidate{
			{ListID: l1, Priority: 10, DateStart: day(5), Kind: "fixed", Price: f64(5)},
			{ListID: l2, Priority: 10, DateStart: day(3), Kind: "fixed", Price: f64(9)},
		}, 1, 5, &l1},
		{"tie created", []priceCandidate{
			{ListID: l1, Priority: 10, CreatedAt: t0, Kind: "fixed", Price: f64(5)},
			{ListID: l2, Priority: 10, CreatedAt: t0.Add(time.Hour), Kind: "fixed", Price: f64(9)},
		}, 1, 9, &l2},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, list := pickPrice(tt.cands, a, tt.qty, 10)
			if got != tt.want {
				t.Errorf("price = %v, want %v", got, tt.want)
			}
			if (list == nil) != (tt.wantList == nil) || (list != nil && *list != *tt.wantList) {
				t.Errorf("list = %v, want %v", list, tt.wantList)
			}
		})
	}
}

func TestPricingDay(t *testing.T) {
	now := time.Date(2026, 3, 4, 22, 30, 0, 0, time.FixedZone("x", 3*3600))
	today := time.Date(2026, 3, 4, 0, 0, 0, 0, time.UTC)
	deliv := time.Date(2026, 5, 6, 15, 0, 0, 0, time.UTC)
	s := func(v string) *string { return &v }
	tests := []struct {
		name string
		mode *string
		del  *time.Time
		want time.Time
	}{
		{"nil mode", nil, &deliv, time.Date(2026, 3, 4, 0, 0, 0, 0, time.UTC)},
		{"delivery set", s("delivery"), &deliv, time.Date(2026, 5, 6, 0, 0, 0, 0, time.UTC)},
		{"delivery unset", s("delivery"), nil, today},
		{"now with date", s("now"), &deliv, today},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// now is 19:30 UTC on the 4th.
			if got := pricingDay(tt.mode, tt.del, now); !got.Equal(tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}
