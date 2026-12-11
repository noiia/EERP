package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"core/internal/types"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func serveStats(t *testing.T, h echo.HandlerFunc) map[string]any {
	t.Helper()
	e := echo.New()
	rec := httptest.NewRecorder()
	if err := h(e.NewContext(httptest.NewRequest(http.MethodGet, "/api/v1/cache/stats", nil), rec)); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d; %s", rec.Code, rec.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCacheStats_Off(t *testing.T) {
	out := serveStats(t, cacheStatsHandler(nil, func() string { return "db" }))
	if out["enabled"] != false || len(out["tables"].([]any)) != 0 {
		t.Fatalf("off = %v", out)
	}
}

func TestCacheStats_OnPerDatabaseAndClosed(t *testing.T) {
	url := os.Getenv("REDIS_URL")
	if url == "" {
		t.Skip("REDIS_URL not set — skipping Redis-backed test")
	}
	ctx := context.Background()
	qc, err := orm.NewQueryCache(ctx, url, time.Minute, orm.CacheRules{})
	if err != nil {
		t.Fatal(err)
	}
	a, b := "stats_"+uuid.NewString(), "stats_"+uuid.NewString()
	var dst []int
	tk, _ := qc.Lookup(ctx, a, "items", "SELECT 1", nil, &dst)
	qc.Store(ctx, tk, []int{1})

	names := []string{a, b}
	h := cacheStatsHandler(qc, func() string { n := names[0]; names = names[1:]; return n })
	if out := serveStats(t, h); out["enabled"] != true || len(out["tables"].([]any)) != 1 ||
		out["tables"].([]any)[0].(map[string]any)["table"] != "items" {
		t.Fatalf("database a = %v", out)
	}
	if out := serveStats(t, h); len(out["tables"].([]any)) != 0 {
		t.Fatalf("database b (switched) = %v", out)
	}
	_ = qc.Close()
	names = []string{a}
	if out := serveStats(t, h); out["enabled"] != true || len(out["tables"].([]any)) != 0 {
		t.Fatalf("closed redis = %v", out)
	}
}

func TestBuild_RejectsBadRedisRules(t *testing.T) {
	cfg := types.Config{MasterPassword: "a-master-key-long-enough-to-sign-jwts-0123456789", DbPassword: "a-db-password",
		Environment: "development", RedisURL: "redis://127.0.0.1:1/0", RedisRules: orm.CacheRules{MinReads: -1}}
	if _, err := Build(context.Background(), &cfg, "", false); err == nil || !strings.Contains(err.Error(), "redis_rules") {
		t.Fatalf("Build err = %v, want a redis_rules error", err)
	}
}

// An existing config with a long redis_ttl_seconds and no redis_rules still boots.
func TestBuild_LongBaseTTLWithoutRulesBoots(t *testing.T) {
	buildAppWith(t, func(cfg *types.Config) {
		cfg.RedisURL, cfg.RedisTTLSeconds = "redis://127.0.0.1:1/0", 600 // unreachable: runs uncached
	})
}
