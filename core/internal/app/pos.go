package app

import (
	"context"
	"strings"
	"time"

	"core/internal/common"
	"core/internal/notify"
	"core/modules/pos"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

// posNotifier announces a device's sync block and late tickets to the pos
// category's audience (the administrators), once each: the module dedupes.
type posNotifier struct{ svc *notify.Service }

func (n posNotifier) announce(ctx context.Context, tenant uuid.UUID, title, body string) {
	run, err := n.svc.Start(ctx, tenant, notify.Activity{Category: "pos", Title: title, Link: "/pos/devices", Indeterminate: true})
	if err != nil {
		common.Logger.Warn("pos: notify", zap.String("title", title), zap.Error(err))
		return
	}
	run.Finish(nil, body, nil)
}

func (n posNotifier) ChainError(ctx context.Context, tenant uuid.UUID, device, detail string) {
	n.announce(ctx, tenant, "Till "+device+": sync refused", detail)
}

func (n posNotifier) LateTicket(ctx context.Context, tenant uuid.UUID, device, period string) {
	n.announce(ctx, tenant, "Late ticket: "+device+" "+period,
		"Till "+device+" synced a ticket issued in "+period+" after that period was sealed; it is stored flagged late.")
}

// runPOSClosures seals elapsed months/years hourly. A period held by an open
// session is announced once per device, period and day to the category's audience.
func (a *App) runPOSClosures(ctx context.Context) {
	told := map[string]bool{}
	tick := func(now time.Time) {
		if !a.modules.IsActive("pos") {
			return
		}
		today := now.Format("2006-01-02")
		for k := range told {
			if !strings.HasSuffix(k, today) {
				delete(told, k)
			}
		}
		held, err := pos.RunClosures(ctx, a.db.DB, []byte(a.cfg.MasterPassword), now)
		if err != nil {
			common.Logger.Warn("pos: run closures", zap.Error(err))
		}
		for _, h := range held {
			key := h.TenantID.String() + h.DeviceCode + h.Period + now.Format("2006-01-02")
			if told[key] {
				continue
			}
			told[key] = true
			run, err := a.notify.Start(ctx, h.TenantID, notify.Activity{Category: "pos", Title: "Closure held: " + h.DeviceCode + " " + h.Period, Link: "/pos", Indeterminate: true})
			if err != nil {
				common.Logger.Warn("pos: notify held closure", zap.Error(err))
				continue
			}
			run.Finish(nil, "A session is still open on till "+h.DeviceCode+"; close it to seal "+h.Period+".", nil)
		}
	}
	tick(time.Now())
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			tick(now)
		}
	}
}

// posGate refuses every /pos route while the module is deactivated:
// ActiveGateMiddleware keys on a table name and "pos" is none.
func posGate(isActive func(string) bool, status int, code, msg string) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			if !isActive("pos") {
				return c.JSON(status, map[string]any{"error": map[string]any{"code": code, "message": msg,
					"request_id": c.Response().Header().Get(echo.HeaderXRequestID)}})
			}
			return next(c)
		}
	}
}
