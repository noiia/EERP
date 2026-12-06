package cron

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"time"

	"core/internal/auth"
	"core/internal/cron"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// defaultHistoryRetentionYears seeds a freshly-created cron's own retention
// override so an admin sees a real number on the form immediately, not a
// misleading 0 (which internal/cron's retention sweep already treats as
// "use the default" — this is purely a form-UX nicety, not a correctness
// requirement).
const defaultHistoryRetentionYears = 1

// Handler serves the routes this module overrides for cron: Create, Update
// (and, for code crons, Lint/Build/Execute/Delete in later files). GET
// stays generic. Writes need interception because ActionCode must be
// (re)resolved from the Action registry, the status rules (rules.go) and
// schedule must be applied, and code changes need cron:code:write — the
// generic CRUD surface has no before-write hook for any of that.
type Handler struct {
	repo   *orm.Repository[cron.Cron]
	perms  PermissionChecker
	build  buildState
	runner Runner
}

// PermissionChecker is what the handler needs from auth.PermissionRepository.
type PermissionChecker interface {
	Has(ctx context.Context, roles []string, required string) (bool, error)
}

func NewHandler(db *orm.DB, perms PermissionChecker) *Handler {
	return &Handler{repo: orm.MustRepo[cron.Cron](db), perms: perms, build: buildState{db: db}}
}

func (h *Handler) canWriteCode(c *echo.Context) bool {
	ok, err := h.perms.Has(c.Request().Context(), auth.MustIdentity(c.Request().Context()).Roles, CodePermission)
	return err == nil && ok
}

// prepare applies what every write shares: a schedule is validated and,
// with no date set, puts the cron at its next occurrence; ActionCode is
// re-resolved; the status rules run last.
func prepare(row *cron.Cron) error {
	schedule, tz := deref(row.Schedule), deref(row.Timezone)
	if err := cron.ValidateSchedule(schedule, tz); err != nil {
		return err
	}
	if schedule != "" && row.ExecutionDate == nil {
		next, _ := cron.NextRun(schedule, tz, time.Now())
		row.ExecutionDate = &next
	}
	row.ActionCode = resolveActionCode(row.ActionID)
	applyStatusRules(row, actionRegistered)
	return nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// Create handles POST /api/v1/cron. Build fields never come from the body:
// a new cron has no build.
func (h *Handler) Create(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())

	var body cron.Cron
	if err := c.Bind(&body); err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if body.Kind == cron.KindCode && !h.canWriteCode(c) {
		return errorJSON(c, http.StatusForbidden, "FORBIDDEN", "Writing cron code needs the "+CodePermission+" permission.")
	}
	body.TenantID = identity.TenantID
	if body.Status == "" {
		body.Status = cron.StatusDeactivated
	}
	if body.HistoryRetentionYears <= 0 {
		body.HistoryRetentionYears = defaultHistoryRetentionYears
	}
	body.BuildStatus, body.BuildOutput, body.BuiltAt = cron.BuildNone, "", nil
	if err := prepare(&body); err != nil {
		return errorJSON(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
	}

	created, err := h.repo.Create(c.Request().Context(), body)
	if err != nil {
		return errorJSON(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not create the cron.")
	}
	return c.JSON(http.StatusCreated, toColumnMap(h.repo, created))
}

// Update handles PUT /api/v1/cron/:id as a partial update: a field absent
// from the body keeps its stored value; a field present (even null) takes
// the body's value. Build fields are never taken from the body. Changing a
// code cron's code, run-as user or kind needs cron:code:write; changed
// code marks a good build stale.
func (h *Handler) Update(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())
	ctx := c.Request().Context()

	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	// Tenant-pinned: an id from another tenant is a 404.
	existing, err := h.repo.FindOne(ctx, orm.Cond("id = $1", id), orm.Cond("tenant_id = $1", identity.TenantID))
	if err != nil {
		return errorJSON(c, http.StatusNotFound, "NOT_FOUND", "Cron not found.")
	}

	raw, err := io.ReadAll(c.Request().Body)
	var present map[string]json.RawMessage
	var body cron.Cron
	if err != nil || json.Unmarshal(raw, &present) != nil || json.Unmarshal(raw, &body) != nil {
		return errorJSON(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	has := func(k string) bool { _, ok := present[k]; return ok }

	merged := existing
	if has("name") && body.Name != "" {
		merged.Name = body.Name
	}
	if has("kind") && body.Kind != "" {
		merged.Kind = body.Kind
	}
	if has("action_id") {
		merged.ActionID = body.ActionID
	}
	if has("status") && body.Status != "" {
		merged.Status = body.Status
	}
	if has("code") {
		merged.Code = body.Code
	}
	if has("execution_date") {
		merged.ExecutionDate = body.ExecutionDate
	}
	if has("run_as_user_id") {
		merged.RunAsUserID = body.RunAsUserID
	}
	if has("schedule") {
		merged.Schedule = body.Schedule
	}
	if has("timezone") {
		merged.Timezone = body.Timezone
	}
	if has("history_retention_years") && body.HistoryRetentionYears > 0 {
		merged.HistoryRetentionYears = body.HistoryRetentionYears
	}

	codeChanged := merged.Code != existing.Code
	runAsChanged := !sameUser(merged.RunAsUserID, existing.RunAsUserID)
	becameCode := merged.Kind == cron.KindCode && existing.Kind != cron.KindCode
	if merged.Kind == cron.KindCode && (codeChanged || runAsChanged || becameCode) && !h.canWriteCode(c) {
		return errorJSON(c, http.StatusForbidden, "FORBIDDEN", "Changing cron code or its run-as user needs the "+CodePermission+" permission.")
	}
	if codeChanged && existing.BuildStatus == cron.BuildOK {
		merged.BuildStatus = cron.BuildStale
	}
	if err := prepare(&merged); err != nil {
		return errorJSON(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
	}

	updated, err := h.repo.Update(ctx, merged, id)
	if err != nil {
		return errorJSON(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update the cron.")
	}
	return c.JSON(http.StatusOK, toColumnMap(h.repo, updated))
}

func sameUser(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// resolveActionCode looks up actionID in the registry and returns its
// Source, or a clear placeholder when the id doesn't (yet, or anymore)
// match a registered Action — never an empty string, so the form's
// read-only Code page always shows something explaining the state instead
// of looking broken/blank.
func resolveActionCode(actionID string) string {
	if actionID == "" {
		return ""
	}
	action, ok := cron.Get(actionID)
	if !ok {
		return "// No action is registered under id \"" + actionID + "\"."
	}
	return action.Source
}

// toColumnMap mirrors the generic CRUD handler's JSON shape — snake_case db
// column names — using the same public metadata the query builders reflect
// over (Repository.Meta()). See modules/crminheritdemo/handler.go's twin
// helper for the full rationale.
func toColumnMap(repo *orm.Repository[cron.Cron], entity cron.Cron) map[string]any {
	meta := repo.Meta()
	v := reflect.ValueOf(entity)
	out := make(map[string]any, len(meta.Fields))
	for _, f := range meta.Fields {
		out[f.Column] = f.FieldValue(v).Interface()
	}
	return out
}

func errorJSON(c *echo.Context, status int, code, msg string) error {
	return c.JSON(status, map[string]any{
		"error": map[string]any{
			"code":       code,
			"message":    msg,
			"request_id": c.Response().Header().Get(echo.HeaderXRequestID),
		},
	})
}
