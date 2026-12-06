package cron

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"sync"
	"time"

	"core/internal/auth"
	"core/internal/cron"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// buildState is the Lint/Build wiring: the builder (nil = not configured)
// and the crons being built in this process.
type buildState struct {
	db      *orm.DB
	builder cron.Builder
	mu      sync.Mutex
	running map[string]bool
}

// UseBuilder wires the cron builder (nil = not configured: Lint/Build 503).
func (h *Handler) UseBuilder(db *orm.DB, b cron.Builder) {
	h.build.db, h.build.builder = db, b
}

func (h *Handler) building(id string) bool {
	h.build.mu.Lock()
	defer h.build.mu.Unlock()
	return h.build.running[id]
}

// claim marks a cron as being built; false when it already is.
// shortcut: per process — two core replicas could build one cron at once;
// harmless (the store re-checks the source and the last write wins), add
// an advisory lock if that ever matters.
func (h *Handler) claim(id string) bool {
	h.build.mu.Lock()
	defer h.build.mu.Unlock()
	if h.build.running == nil {
		h.build.running = map[string]bool{}
	}
	if h.build.running[id] {
		return false
	}
	h.build.running[id] = true
	return true
}

func (h *Handler) release(id string) {
	h.build.mu.Lock()
	defer h.build.mu.Unlock()
	delete(h.build.running, id)
}

// codeCron loads the caller's code cron for Lint/Build, answering the
// refusals itself (ok=false: the response is written).
func (h *Handler) codeCron(c *echo.Context) (row cron.Cron, ok bool, err error) {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, perr := echo.PathParam[uuid.UUID](c, "id")
	if perr != nil {
		return row, false, errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	row, ferr := h.repo.FindOne(ctx, orm.Cond("id = $1", id), orm.Cond("tenant_id = $1", identity.TenantID))
	if ferr != nil {
		return row, false, errorJSON(c, http.StatusNotFound, "NOT_FOUND", "Cron not found.")
	}
	if row.Kind != cron.KindCode {
		return row, false, errorJSON(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Only a code cron can be linted or built.")
	}
	if !h.canWriteCode(c) {
		return row, false, errorJSON(c, http.StatusForbidden, "FORBIDDEN", "Building cron code needs the "+CodePermission+" permission.")
	}
	if h.build.builder == nil {
		return row, false, errorJSON(c, http.StatusServiceUnavailable, "BUILDER_UNAVAILABLE", "The cron builder is not configured.")
	}
	return row, true, nil
}

func builderError(c *echo.Context, err error) error {
	if errors.Is(err, cron.ErrBuilderUnavailable) {
		return errorJSON(c, http.StatusServiceUnavailable, "BUILDER_UNAVAILABLE", "The cron builder could not be reached.")
	}
	return errorJSON(c, http.StatusServiceUnavailable, "BUILDER_UNAVAILABLE", err.Error())
}

// Lint handles POST /api/v1/cron/:id/lint: checks the stored code, stores
// the output, builds nothing and leaves the status alone.
func (h *Handler) Lint(c *echo.Context) error {
	row, ok, err := h.codeCron(c)
	if !ok {
		return err
	}
	ctx := c.Request().Context()
	res, err := h.build.builder.Run(ctx, "lint", row.Code)
	if err != nil {
		return builderError(c, err)
	}
	if _, err := h.repo.UpdateQuery().Set("build_output", res.Output).
		Where(orm.Cond("id = $1", row.ID)).Exec(ctx, h.build.db); err != nil {
		return errorJSON(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not store the lint output.")
	}
	return c.JSON(http.StatusOK, map[string]any{"ok": res.OK, "output": res.Output})
}

// Build handles POST /api/v1/cron/:id/build: compiles the stored code and,
// in one transaction, replaces the cron's WASM (or removes it on failure)
// and applies the status rules — a passing build moves a stopped cron to
// active, a failing one stops an active cron.
func (h *Handler) Build(c *echo.Context) error {
	row, ok, err := h.codeCron(c)
	if !ok {
		return err
	}
	if !h.claim(row.ID.String()) {
		return errorJSON(c, http.StatusConflict, "BUILD_RUNNING", "This cron is already being built.")
	}
	defer h.release(row.ID.String())

	ctx := c.Request().Context()
	source := row.Code
	res, err := h.build.builder.Run(ctx, "build", source)
	if err != nil {
		return builderError(c, err)
	}

	var stored cron.Cron
	err = orm.Transact(ctx, h.build.db, func(tx *orm.Tx) error {
		locked, err := h.repo.SelectForUpdate().Where(orm.Cond("id = $1", row.ID)).One(ctx, tx)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM cron_build WHERE cron_id = $1`, row.ID); err != nil {
			return err
		}
		now := time.Now()
		locked.BuildOutput, locked.BuiltAt = res.Output, &now
		switch {
		case locked.Code != source: // edited while it compiled: this build is already old
			locked.BuildStatus = cron.BuildStale
		case res.OK:
			sum := sha256.Sum256([]byte(source))
			if _, err := orm.MustRepo[cron.CronBuild](h.build.db).WithTx(tx).Create(ctx, cron.CronBuild{
				BaseModel: model.BaseModel{TenantID: row.TenantID}, CronID: row.ID,
				SourceHash: hex.EncodeToString(sum[:]), Wasm: res.Wasm, Size: len(res.Wasm),
			}); err != nil {
				return err
			}
			locked.BuildStatus = cron.BuildOK
			if locked.Status == cron.StatusStopped {
				locked.Status = cron.StatusActive
			}
		default:
			locked.BuildStatus = cron.BuildFailed
		}
		applyStatusRules(&locked, actionRegistered)
		stored, err = h.repo.WithTx(tx).Update(ctx, locked, locked.ID)
		return err
	})
	if err != nil {
		return errorJSON(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not store the build.")
	}
	return c.JSON(http.StatusOK, map[string]any{
		"ok": res.OK && stored.BuildStatus == cron.BuildOK, "output": res.Output, "record": toColumnMap(h.repo, stored),
	})
}
