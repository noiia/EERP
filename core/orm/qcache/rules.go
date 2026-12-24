package qcache

import (
	"errors"
	"fmt"
	"time"
)

// Rules decide which reads the cache stores and for how long
// (docs/adr/ADR-022-optional-redis-query-cache.md § Promotion rules). A read
// is stored once its query shape (sql + args) was read MinReads times in the
// current window, or when its Postgres read took MinLatencyMs or more; a shape
// read HotReads times in the window is kept HotTTLSeconds instead of the base
// TTL. A zero field takes its default (WithDefaults).
type Rules struct {
	WindowSeconds int `json:"window_seconds"`
	MinReads      int `json:"min_reads"`
	MinLatencyMs  int `json:"min_latency_ms"`
	HotReads      int `json:"hot_reads"`
	HotTTLSeconds int `json:"hot_ttl_seconds"`
}

// DefaultTTL is the base TTL when redis_ttl_seconds is unset.
const DefaultTTL = 60 * time.Second

// WithDefaults fills zero fields: 60 s window, stored from the 2nd read or a
// 50 ms read, hot from 20 reads with a 300 s TTL — or baseTTL when longer, so a
// long redis_ttl_seconds never makes the default rules invalid.
func (r Rules) WithDefaults(baseTTL time.Duration) Rules {
	def := func(v *int, d int) {
		if *v == 0 {
			*v = d
		}
	}
	def(&r.WindowSeconds, 60)
	def(&r.MinReads, 2)
	def(&r.MinLatencyMs, 50)
	def(&r.HotReads, 20)
	def(&r.HotTTLSeconds, max(300, int(baseTTL/time.Second)))
	return r
}

// Validate refuses rules that can't mean anything; baseTTL is the cache's
// TTL (redis_ttl_seconds), which the hot TTL must not undercut.
func (r Rules) Validate(baseTTL time.Duration) error {
	if r.WindowSeconds < 0 || r.MinReads < 0 || r.MinLatencyMs < 0 || r.HotReads < 0 || r.HotTTLSeconds < 0 {
		return errors.New("redis_rules: values must not be negative")
	}
	if r.HotReads < r.MinReads {
		return fmt.Errorf("redis_rules: hot_reads (%d) must be at least min_reads (%d)", r.HotReads, r.MinReads)
	}
	if time.Duration(r.HotTTLSeconds)*time.Second < baseTTL {
		return fmt.Errorf("redis_rules: hot_ttl_seconds (%d) must be at least redis_ttl_seconds (%s)", r.HotTTLSeconds, baseTTL)
	}
	return nil
}

// decide applies the rules to a read: count is its shape's reads in the
// window (this one included), elapsed the Postgres read's duration.
func (r Rules) decide(count int64, elapsed, baseTTL time.Duration) (store bool, ttl time.Duration) {
	if count < int64(r.MinReads) && elapsed < time.Duration(r.MinLatencyMs)*time.Millisecond {
		return false, 0
	}
	if count >= int64(r.HotReads) {
		return true, time.Duration(r.HotTTLSeconds) * time.Second
	}
	return true, baseTTL
}
