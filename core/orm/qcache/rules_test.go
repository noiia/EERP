package qcache

import (
	"testing"
	"time"
)

func TestRulesDecide(t *testing.T) {
	base := 60 * time.Second
	tests := []struct {
		name      string
		rules     Rules
		count     int64
		elapsed   time.Duration
		wantStore bool
		wantTTL   time.Duration
	}{
		{name: "first cheap read is not stored", count: 1, elapsed: 10 * time.Millisecond},
		{name: "second read is stored", count: 2, elapsed: time.Millisecond, wantStore: true, wantTTL: base},
		{name: "a slow first read is stored", count: 1, elapsed: 50 * time.Millisecond, wantStore: true, wantTTL: base},
		{name: "a hot shape lives longer", count: 20, elapsed: time.Millisecond, wantStore: true, wantTTL: 300 * time.Second},
		{name: "min_reads 1 stores everything", rules: Rules{MinReads: 1}, count: 1, elapsed: time.Millisecond, wantStore: true, wantTTL: base},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, ttl := tt.rules.WithDefaults().decide(tt.count, tt.elapsed, base)
			if store != tt.wantStore || (store && ttl != tt.wantTTL) {
				t.Fatalf("decide = %v, %v; want %v, %v", store, ttl, tt.wantStore, tt.wantTTL)
			}
		})
	}
}

func TestRulesDefaultsAndValidate(t *testing.T) {
	if got := (Rules{}).WithDefaults(); got != (Rules{WindowSeconds: 60, MinReads: 2, MinLatencyMs: 50, HotReads: 20, HotTTLSeconds: 300}) {
		t.Fatalf("defaults = %+v", got)
	}
	base := 60 * time.Second
	if err := (Rules{}).WithDefaults().Validate(base); err != nil {
		t.Fatalf("defaults invalid: %v", err)
	}
	for name, r := range map[string]Rules{
		"negative":           {MinReads: -1},
		"hot below min":      {MinReads: 5, HotReads: 3},
		"hot ttl below base": {HotTTLSeconds: 30},
		"negative window":    {WindowSeconds: -5},
	} {
		if err := r.WithDefaults().Validate(base); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}
