package app

import (
	"net/http"

	"core/internal/common"
	"core/orm"

	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

// cacheStatsHandler serves GET /api/v1/cache/stats: the optional Redis read
// cache's rules and per-table counters for the database currently served
// (dbName is read per request — dbmanage can switch it live). With Redis off
// it answers enabled=false; with Redis unreachable, enabled=true and no rows,
// so the Developer page never fails on a cache outage.
func cacheStatsHandler(cache *orm.QueryCache, dbName func() string) echo.HandlerFunc {
	return func(c *echo.Context) error {
		tables, err := cache.Stats(c.Request().Context(), dbName())
		if err != nil {
			common.Logger.Warn("read cache stats unavailable", zap.Error(err))
			tables = []orm.CacheTableStats{}
		}
		return c.JSON(http.StatusOK, map[string]any{
			"enabled": cache != nil,
			"rules":   cache.Rules(),
			"tables":  tables,
		})
	}
}
