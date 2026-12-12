package cron

import (
	"context"
	"core/internal/httperr"
	"errors"
	"net/http"
	"time"

	"core/internal/auth"
	"core/internal/cron"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// Runner is what Execute needs from cron.Scheduler.
type Runner interface {
	RunNow(ctx context.Context, c cron.Cron) (uuid.UUID, error)
}

// UseScheduler wires Execute now (nil: 503).
func (h *Handler) UseScheduler(r Runner) { h.runner = r }

func (h *Handler) find(c *echo.Context) (row cron.Cron, ok bool, err error) {
	ctx := c.Request().Context()
	id, perr := echo.PathParam[uuid.UUID](c, "id")
	if perr != nil {
		return row, false, httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	row, ferr := h.repo.FindOne(ctx, orm.Cond("id = $1", id), orm.Cond("tenant_id = $1", auth.MustIdentity(ctx).TenantID))
	if ferr != nil {
		return row, false, httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Cron not found.")
	}
	return row, true, nil
}

// Execute handles POST /api/v1/cron/:id/execute: run the cron now, whatever
// its status or date (its last good build, or its action), asynchronously.
// 202 {history_id}; the outcome lands in the history, the cron activity and,
// on failure, the cron's chatter.
func (h *Handler) Execute(c *echo.Context) error {
	row, ok, err := h.find(c)
	if !ok {
		return err
	}
	if row.Kind == cron.KindCode && !h.canWriteCode(c) {
		return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Running cron code needs the "+CodePermission+" permission.")
	}
	if h.runner == nil {
		return httperr.Write(c, http.StatusServiceUnavailable, "SCHEDULER_UNAVAILABLE", "Crons can't be run on this server.")
	}
	hist, rerr := h.runner.RunNow(c.Request().Context(), row)
	if errors.Is(rerr, cron.ErrRunning) {
		return httperr.Write(c, http.StatusConflict, "RUN_RUNNING", "This cron is already running.")
	}
	if rerr != nil {
		return rerr
	}
	return c.JSON(http.StatusAccepted, map[string]any{"history_id": hist})
}

// Delete handles DELETE /api/v1/cron/:id: a soft delete, plus a hard delete
// of the cron's build. A code cron loses its build with it, so it is left
// stopped with no build: restored, it must be built again before it runs.
func (h *Handler) Delete(c *echo.Context) error {
	row, ok, err := h.find(c)
	if !ok {
		return err
	}
	ctx := c.Request().Context()
	err = orm.Transact(ctx, h.build.db, func(tx *orm.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM cron_build WHERE tenant_id = $1 AND cron_id = $2`, row.TenantID, row.ID); err != nil {
			return err
		}
		q := h.repo.UpdateQuery().Set("deleted_at", time.Now()).Where(orm.Cond("id = $1", row.ID))
		if row.Kind == cron.KindCode {
			q = q.Set("build_status", cron.BuildNone)
			if row.Status == cron.StatusActive {
				q = q.Set("status", cron.StatusStopped)
			}
		}
		_, err := q.Exec(ctx, tx)
		return err
	})
	if err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}
