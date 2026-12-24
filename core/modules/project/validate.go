package project

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"core/internal/auth"
	"core/orm"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// The write invariants of the Project app, in front of the generic CRUD
// writes: every reference must be visible to the caller and inside the
// record's project, denormalized project_id columns are set from the parent
// task, manager-only writes are refused to others, and POSTs get defaults
// for the columns the generic create would otherwise require.

// rejection is a refused write, answered as {"error": {code, message, …}}.
type rejection struct {
	status int
	code   string
	msg    string
	fields []string
}

func (e *rejection) Error() string { return e.msg }

func invalid(field, msg string) error {
	return &rejection{http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, []string{field}}
}

var (
	errNotFound  = &rejection{status: http.StatusNotFound, code: "NOT_FOUND", msg: "not found"}
	errForbidden = &rejection{status: http.StatusForbidden, code: "FORBIDDEN", msg: "only the project's manager or a project admin can do this"}
)

// respond writes a rejection as JSON; any other error goes to Echo's handler.
func respond(c *echo.Context, err error) error {
	var r *rejection
	if !errors.As(err, &r) {
		return err
	}
	body := map[string]any{"code": r.code, "message": r.msg, "request_id": c.Response().Header().Get(echo.HeaderXRequestID)}
	if r.fields != nil {
		body["fields"] = r.fields
	}
	return c.JSON(r.status, map[string]any{"error": body})
}

type op int

const (
	opCreate op = iota // POST, and restore (re-checked as if created again)
	opUpdate
	opDelete
)

// request is one write under validation. body is what the generic handler
// will bind (the stored row on a restore); stored is the live row (nil on a
// create). Every read a rule makes goes through ex, the executor the write
// runs on: the pool on the HTTP path, a transaction for a caller outside it.
type request struct {
	h      *Handler
	ctx    context.Context
	ex     orm.Executor
	op     op
	tenant uuid.UUID
	user   uuid.UUID
	id     uuid.UUID
	body   map[string]any
	stored map[string]any
}

// get is the value after the write: the body's, else the stored one.
func (r *request) get(k string) any {
	if v, ok := r.body[k]; ok {
		return v
	}
	return r.stored[k]
}

// changed: the write sets k to something other than what is stored.
func (r *request) changed(k string) bool {
	v, ok := r.body[k]
	if !ok {
		return false
	}
	if r.stored == nil {
		return v != nil
	}
	return !same(v, r.stored[k])
}

func same(a, b any) bool {
	as, aok := a.(string)
	bs, bok := b.(string)
	if aok && bok {
		ai, aerr := uuid.Parse(as)
		bi, berr := uuid.Parse(bs)
		if aerr == nil && berr == nil {
			return ai == bi
		}
	}
	return reflect.DeepEqual(a, b)
}

// ref parses the id in k after the write (uuid.Nil when null).
func (r *request) ref(k string) (uuid.UUID, error) {
	switch v := r.get(k).(type) {
	case nil:
		return uuid.Nil, nil
	case string:
		if id, err := uuid.Parse(v); err == nil {
			return id, nil
		}
	}
	return uuid.Nil, invalid(k, k+" must be an id")
}

// visibleRef is ref, checked visible (orm.CanSeeRecord: tenant and row scope)
// when the write changes it; required refuses a null.
func (r *request) visibleRef(table, k string, required bool) (uuid.UUID, error) {
	id, err := r.ref(k)
	if err != nil {
		return id, err
	}
	if id == uuid.Nil {
		if required {
			return id, invalid(k, k+" is required")
		}
		return id, nil
	}
	if r.changed(k) {
		ok, err := orm.CanSeeRecord(r.ctx, r.ex, table, id)
		if err != nil {
			return id, err
		}
		if !ok {
			return id, invalid(k, k+" not found")
		}
	}
	return id, nil
}

// inProject checks an optional ref to a row of table that must belong to
// project pid.
func (r *request) inProject(table, k string, pid uuid.UUID) (uuid.UUID, error) {
	id, err := r.visibleRef(table, k, false)
	if err != nil || id == uuid.Nil || !(r.changed(k) || r.changed("project_id")) {
		return id, err
	}
	var owner uuid.UUID
	if err := r.ex.QueryRow(r.ctx, `SELECT project_id FROM `+table+` WHERE id = $1 AND tenant_id = $2`,
		id, r.tenant).Scan(&owner); err != nil {
		return id, err
	}
	if owner != pid {
		return id, invalid(k, k+" belongs to another project")
	}
	return id, nil
}

// manages: the caller is a project admin or pid's manager.
func (r *request) manages(pid uuid.UUID) (bool, error) {
	return r.h.managesOn(r.ctx, r.ex, r.tenant, r.user, pid)
}

func (h *Handler) manages(ctx context.Context, tenant, user, pid uuid.UUID) (bool, error) {
	return h.managesOn(ctx, h.db, tenant, user, pid)
}

// managesOn is manages reading through ex (the pool, or the transaction a
// bulk write runs in).
func (h *Handler) managesOn(ctx context.Context, ex orm.Executor, tenant, user, pid uuid.UUID) (bool, error) {
	if IsAdmin(ctx, h.perms) {
		return true, nil
	}
	var mine bool
	err := ex.QueryRow(ctx, `SELECT manager_id = $3 FROM project WHERE id = $1 AND tenant_id = $2`, pid, tenant, user).Scan(&mine)
	if errors.Is(err, orm.ErrNotFound) {
		return false, nil
	}
	return mine, err
}

func (r *request) requireManage(pids ...uuid.UUID) error {
	for _, pid := range pids {
		ok, err := r.manages(pid)
		if err != nil {
			return err
		}
		if !ok {
			return errForbidden
		}
	}
	return nil
}

// storedRef is the stored id in k (uuid.Nil on a create).
func (r *request) storedRef(k string) uuid.UUID {
	s, _ := r.stored[k].(string)
	id, _ := uuid.Parse(s)
	return id
}

func (r *request) defaults(kv map[string]any) {
	if r.op != opCreate {
		return
	}
	for k, v := range kv {
		if r.body[k] == nil {
			r.body[k] = v
		}
	}
}

// guard builds the middleware running rules on table's writes.
func (h *Handler) guard(table string, rules func(*request) error) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			r, err := h.load(c, table)
			if err == nil {
				err = rules(r)
			}
			if err != nil {
				return respond(c, err)
			}
			if c.Request().Method != http.MethodDelete && !strings.HasSuffix(c.Path(), "/restore") {
				raw, _ := json.Marshal(r.body)
				c.Request().Body = io.NopCloser(bytes.NewReader(raw))
			}
			return next(c)
		}
	}
}

// load reads the caller, the stored row (404 unless visible; a restore reads
// the deleted row and checks it as a create) and the JSON body.
func (h *Handler) load(c *echo.Context, table string) (*request, error) {
	ctx := c.Request().Context()
	who, ok := auth.IdentityFromContext(ctx)
	if !ok {
		return nil, errNoCaller
	}
	tenant, _ := access.TenantFromContext(ctx)
	r := &request{h: h, ctx: ctx, ex: h.db, tenant: tenant, user: who.UserID}
	restore := strings.HasSuffix(c.Path(), "/restore")
	switch {
	case restore:
		r.op = opCreate
	case c.Request().Method == http.MethodPost:
		r.op = opCreate
	case c.Request().Method == http.MethodDelete:
		r.op = opDelete
	default:
		r.op = opUpdate
	}
	if r.op != opCreate || restore {
		id, err := echo.PathParam[uuid.UUID](c, "id")
		if err != nil {
			return nil, &rejection{status: http.StatusBadRequest, code: "BAD_REQUEST", msg: "invalid id format"}
		}
		r.id = id
		if restore { // the deleted row, read unchecked here: the rules check it as a create
			row, err := h.row(ctx, table, id, tenant, false)
			if err != nil {
				return nil, err
			}
			r.body = row
			return r, nil
		}
		row, err := h.visibleRowOn(ctx, h.db, table, id, tenant)
		if err != nil {
			return nil, err
		}
		r.stored = row
	}
	if r.op == opDelete {
		return r, nil
	}
	if err := json.NewDecoder(c.Request().Body).Decode(&r.body); err != nil || r.body == nil {
		return nil, &rejection{status: http.StatusBadRequest, code: "BAD_REQUEST", msg: "malformed body"}
	}
	return r, nil
}

// row reads one row of table as JSON values, live or deleted.
func (h *Handler) row(ctx context.Context, table string, id, tenant uuid.UUID, live bool) (map[string]any, error) {
	return h.rowOn(ctx, h.db, table, id, tenant, live)
}

// rowOn is row reading through ex (the pool, or the transaction a bulk write
// runs in).
func (h *Handler) rowOn(ctx context.Context, ex orm.Executor, table string, id, tenant uuid.UUID, live bool) (map[string]any, error) {
	var raw []byte
	err := ex.QueryRow(ctx, `SELECT to_jsonb(t) FROM `+table+` t
		WHERE id = $1 AND tenant_id = $2 AND (deleted_at IS NULL) = $3`, id, tenant, live).Scan(&raw)
	if errors.Is(err, orm.ErrNotFound) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	var m map[string]any
	return m, json.Unmarshal(raw, &m)
}

// visibleRowOn is the single visibility gate in front of rowOn: 404 unless the
// caller may see the row under its row scope, then read it through ex. The
// HTTP path (load, on the pool) and check (on the transaction a bulk write runs
// in) both go through it, so tightening the gate once holds for both.
//
// It reads the live row, always: the gate is CanSeeRecord, which is about the row a
// caller can currently see, and the one caller that wants a deleted row (a restore,
// which the rules check as a create) reads it through h.row outside here.
func (h *Handler) visibleRowOn(ctx context.Context, ex orm.Executor, table string, id, tenant uuid.UUID) (map[string]any, error) {
	seen, err := orm.CanSeeRecord(ctx, ex, table, id)
	if err != nil {
		return nil, err
	}
	if !seen {
		return nil, errNotFound
	}
	return h.rowOn(ctx, ex, table, id, tenant, true)
}

// rulesByTable are the tables a caller outside the HTTP path may validate a
// write of, with the same rules the guard middlewares run. Every entry is the
// very function Mount puts in front of that table's generic write.
var rulesByTable = map[string]func(*request) error{
	"project_task":            taskRules,
	"project_task_dependency": dependencyRules,
	"project_task_user":       userLinkRules,
	"project_milestone":       milestoneRules,
	"project_capacity":        capacityRules,
}

// check runs table's rules on ex for one write of id with body, the way the
// guard middleware does before a generic write, so a caller that writes
// outside the HTTP path (an import applying a whole file in one transaction)
// gets the same invariants and no second copy of the rules. The caller and
// the tenant come from ctx; the reads, including the visibility check and the
// stored row of an update or delete, go through ex. It returns the body to
// write, as the rules rewrote it.
func (h *Handler) check(ctx context.Context, ex orm.Executor, table string, o op, id uuid.UUID, body map[string]any) (map[string]any, error) {
	rules, ok := rulesByTable[table]
	if !ok {
		return nil, errors.New("project: no validation rules for table " + table)
	}
	who, ok := auth.IdentityFromContext(ctx)
	if !ok {
		return nil, errNoCaller
	}
	tenant, _ := access.TenantFromContext(ctx)
	if body == nil {
		body = map[string]any{}
	}
	r := &request{h: h, ctx: ctx, ex: ex, op: o, tenant: tenant, user: who.UserID, id: id, body: body}
	if o != opCreate { // load's gate and stored read, on ex
		stored, err := h.visibleRowOn(ctx, ex, table, id, tenant)
		if err != nil {
			return nil, err
		}
		r.stored = stored
	}
	if err := rules(r); err != nil {
		return nil, err
	}
	return r.body, nil
}

// ── Rules per table ──────────────────────────────────────────────────────────

func projectRules(r *request) error {
	if err := scheduleFieldRules(r); err != nil {
		return err
	}
	// a restore keeps its stored company, even one deleted since: the user couldn't clear it
	if r.changed("company_id") && (r.op != opCreate || r.id == uuid.Nil) {
		id, err := r.ref("company_id")
		if err != nil {
			return err
		}
		if id != uuid.Nil {
			var kind *string
			err := r.ex.QueryRow(r.ctx, `SELECT kind FROM contact WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, id, r.tenant).Scan(&kind)
			if err != nil && !errors.Is(err, orm.ErrNotFound) {
				return err
			}
			if kind == nil || *kind != "company" {
				return invalid("company_id", "company_id must be a company contact")
			}
		}
	}
	if r.op == opCreate && r.id == uuid.Nil { // a POST: anyone with write
		if r.body["manager_id"] == nil {
			r.body["manager_id"] = r.user.String()
		}
		r.defaults(map[string]any{"description": "", "visibility": "everyone", "active": true})
		return nil
	}
	if r.op == opCreate { // a restore: 404 unless the caller saw it when deleted
		var seen bool
		if err := r.ex.QueryRow(r.ctx, `SELECT `+visibleWhenDeleted, r.id, r.tenant, r.user).Scan(&seen); err != nil {
			return err
		}
		if !seen && !IsAdmin(r.ctx, r.h.perms) {
			return errNotFound
		}
	}
	return r.requireManage(r.id) // edit, delete, restore
}

// scheduleFieldRules checks a project's critical path settings: the mode is
// constrained, logical or null, the threshold a number >= 0 or null.
func scheduleFieldRules(r *request) error {
	if v, ok := r.body["critical_path_mode"]; ok && v != nil {
		if m, _ := v.(string); !validMode(m) {
			return invalid("critical_path_mode", "critical_path_mode must be constrained or logical")
		}
	}
	if v, ok := r.body["near_critical_threshold_days"]; ok && v != nil {
		if n, isNum := v.(float64); !isNum || n < 0 || math.IsInf(n, 0) || math.IsNaN(n) {
			return invalid("near_critical_threshold_days", "near_critical_threshold_days must be a number >= 0")
		}
	}
	return nil
}

// nonNegativeOrNull refuses a body value of k that is neither null nor a
// finite number >= 0 (0 reads as not filled, like planned_hours).
func nonNegativeOrNull(r *request, k string) error {
	if v, ok := r.body[k]; ok && v != nil {
		if n, isNum := v.(float64); !isNum || n < 0 || math.IsInf(n, 0) || math.IsNaN(n) {
			return invalid(k, k+" must be a number >= 0")
		}
	}
	return nil
}

// visibleWhenDeleted: the deleted project $1 of tenant $2 was visible to $3,
// counting the members deleted with it.
const visibleWhenDeleted = `EXISTS (SELECT 1 FROM project p WHERE p.id = $1 AND p.tenant_id = $2 AND (
	p.visibility = 'everyone' OR p.manager_id = $3 OR EXISTS (
		SELECT 1 FROM project_member pm WHERE pm.project_id = p.id AND pm.user_id = $3
		AND (pm.deleted_at IS NULL OR pm.deleted_at = p.deleted_at))))`

// fixedProject refuses moving a member, stage or milestone to another
// project: the tasks pointing at it would leave the same-project invariant.
func fixedProject(r *request) error {
	if r.op == opUpdate && r.changed("project_id") {
		return invalid("project_id", "project_id can't change: create the row in the other project instead")
	}
	return nil
}

// managedChildRules: members and stages, written by the manager or an admin.
func managedChildRules(extra func(*request, uuid.UUID) error) func(*request) error {
	return func(r *request) error {
		if err := fixedProject(r); err != nil {
			return err
		}
		pid, err := r.visibleRef("project", "project_id", true)
		if err != nil {
			return err
		}
		if err := r.requireManage(pid); err != nil {
			return err
		}
		if extra != nil {
			return extra(r, pid)
		}
		return nil
	}
}

var memberRules = managedChildRules(nil)

var stageRules = managedChildRules(func(r *request, pid uuid.UUID) error {
	if r.op != opCreate || r.body["sequence"] != nil {
		r.defaults(map[string]any{"closed": false})
		return nil
	}
	var next int // a new column goes last
	if err := r.ex.QueryRow(r.ctx, `SELECT COALESCE(max(sequence), 0) + 10 FROM project_stage
		WHERE project_id = $1 AND deleted_at IS NULL`, pid).Scan(&next); err != nil {
		return err
	}
	r.defaults(map[string]any{"closed": false, "sequence": next})
	return nil
})

func taskRules(r *request) error {
	if r.op == opDelete {
		return nil
	}
	code, _ := r.body["wbs_number"].(string)
	delete(r.body, "wbs_number") // trigger-maintained: a typed one becomes parent_id + sequence
	if code = strings.TrimSpace(code); code != "" {
		r.body["wbs_number"] = code
	}
	if err := nonNegativeOrNull(r, "duration_days"); err != nil {
		return err
	}
	pid, err := r.visibleRef("project", "project_id", true)
	if err != nil {
		return err
	}
	if r.stored != nil && r.changed("project_id") { // a move: UpdateTask does the rest
		delete(r.body, "wbs_number")
		// An assignee-only caller can't see the source project: moving would
		// expose its hidden subtasks and rows in the target.
		ok, err := orm.CanSeeRecord(r.ctx, r.ex, "project", r.storedRef("project_id"))
		if err != nil {
			return err
		}
		if !ok {
			return errNotFound
		}
		parent, err := r.ref("parent_id")
		if err == nil && parent != uuid.Nil {
			err = invalid("project_id", "a subtask can't change project: move its parent task, or clear parent_id first")
		}
		return err
	}
	if err := taskOrder(r, pid); err != nil {
		return err
	}
	r.defaults(map[string]any{"description": "", "priority": false, "planned_hours": 0, "sequence": 0})
	if r.op == opCreate && r.get("stage_id") == nil {
		var first *string
		if err := r.ex.QueryRow(r.ctx, `SELECT (SELECT id::text FROM project_stage WHERE project_id = $1 AND deleted_at IS NULL
			ORDER BY sequence, created_at LIMIT 1)`, pid).Scan(&first); err != nil {
			return err
		}
		if first != nil {
			r.body["stage_id"] = *first
		}
	}
	if _, err := r.inProject("project_stage", "stage_id", pid); err != nil {
		return err
	}
	if _, err := r.inProject("project_milestone", "milestone_id", pid); err != nil {
		return err
	}
	// Any task editor may link the deliverable a task produces (not only the manager).
	if _, err := r.inProject("project_pbs_item", "pbs_item_id", pid); err != nil {
		return err
	}
	parent, err := r.inProject("project_task", "parent_id", pid)
	if err != nil || parent == uuid.Nil || !r.changed("parent_id") || r.id == uuid.Nil {
		return err
	}
	// parent_id must not be the task itself nor one of its descendants.
	var cycle bool
	if err := r.ex.QueryRow(r.ctx, `WITH RECURSIVE up AS (
			SELECT $1::uuid AS id
			UNION SELECT t.parent_id FROM project_task t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL)
		SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)`, parent, r.id).Scan(&cycle); err != nil {
		return err
	}
	if cycle {
		return invalid("parent_id", "a task can't be its own parent or ancestor")
	}
	return nil
}

var orderNumber = regexp.MustCompile(`^[1-9][0-9]{0,5}(\.[1-9][0-9]{0,5})*$`)

// taskOrder turns a typed order number ("2.4": 4th child of task 2 of the
// same project, "3": 3rd top-level task) into parent_id + sequence; the
// triggers shift the siblings and renumber. A re-parent without one goes
// last among its new siblings (sequence 0).
func taskOrder(r *request, pid uuid.UUID) error {
	code, ok := r.body["wbs_number"].(string)
	delete(r.body, "wbs_number")
	if !ok || (r.stored != nil && code == r.stored["wbs_number"]) {
		if r.stored != nil && r.changed("parent_id") && !r.changed("sequence") {
			r.body["sequence"] = 0
		}
		return nil
	}
	if !orderNumber.MatchString(code) {
		return invalid("wbs_number", "an order number is positions separated by dots, e.g. 2.4")
	}
	parentCode, last := "", code
	if i := strings.LastIndexByte(code, '.'); i >= 0 {
		parentCode, last = code[:i], code[i+1:]
	}
	pos, _ := strconv.Atoi(last) // the regexp bounds it
	var parent any
	if parentCode != "" {
		var id uuid.UUID
		err := r.ex.QueryRow(r.ctx, `SELECT id FROM project_task
			WHERE tenant_id = $1 AND project_id = $2 AND wbs_number = $3 AND deleted_at IS NULL`, r.tenant, pid, parentCode).Scan(&id)
		if errors.Is(err, orm.ErrNotFound) {
			return invalid("wbs_number", "no task numbered "+parentCode+" in this project")
		}
		if err != nil {
			return err
		}
		parent = id.String()
	}
	r.body["parent_id"] = parent
	r.body["sequence"] = pos
	return nil
}

// taskLinkRules: a row hanging off a task (assignee, tag, dependency,
// timesheet). Its project_id is the task's, whatever the client sent.
func taskLinkRules(extra func(*request, uuid.UUID) error) func(*request) error {
	return func(r *request) error {
		if r.op == opDelete {
			if extra != nil {
				return extra(r, r.storedRef("project_id"))
			}
			return nil
		}
		task, err := r.visibleRef("project_task", "task_id", true)
		if err != nil {
			return err
		}
		var pid uuid.UUID
		if err := r.ex.QueryRow(r.ctx, `SELECT project_id FROM project_task WHERE id = $1 AND tenant_id = $2`,
			task, r.tenant).Scan(&pid); err != nil {
			return err
		}
		r.body["project_id"] = pid
		if extra != nil {
			return extra(r, pid)
		}
		return nil
	}
}

var userLinkRules = taskLinkRules(nil)

// sharedLinkRules: a task's link to a row of a shared (unscoped) table.
func sharedLinkRules(table, k string) func(*request) error {
	return taskLinkRules(func(r *request, _ uuid.UUID) error {
		id, err := r.ref(k)
		if err != nil || !r.changed(k) {
			return err
		}
		if id == uuid.Nil {
			return invalid(k, k+" is required")
		}
		var ok bool // no row scope: check the tenant
		if err := r.ex.QueryRow(r.ctx, `SELECT EXISTS (SELECT 1 FROM `+table+`
			WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL)`, id, r.tenant).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return invalid(k, k+" not found")
		}
		return nil
	})
}

var (
	tagLinkRules   = sharedLinkRules("project_tag", "tag_id")
	colorLinkRules = sharedLinkRules("project_color", "color_id")
)

var hexColor = regexp.MustCompile(`^#[0-9a-f]{6}$`)

// colorRules: a color group needs a name and a "#rrggbb" color, stored lowercase.
func colorRules(r *request) error {
	if r.op == opDelete {
		return nil
	}
	if name, _ := r.get("name").(string); strings.TrimSpace(name) == "" {
		return invalid("name", "name is required")
	}
	if _, set := r.body["color"]; !set && r.op == opUpdate {
		return nil
	}
	return lowerColor(r)
}

// lowerColor checks the color after the write is "#rrggbb" and stores it lowercase.
func lowerColor(r *request) error {
	color, _ := r.get("color").(string)
	color = strings.ToLower(strings.TrimSpace(color))
	if !hexColor.MatchString(color) {
		return invalid("color", "color must be a #rrggbb hex color")
	}
	r.body["color"] = color
	return nil
}

// obsRefs: the reference column each OBS box kind requires (the others must be null).
var obsRefs = map[string]string{"contact": "contact_id", "user": "user_id", "text": ""}

// obsRules: an OBS box is the manager's; its reference matches its kind, its
// parent is a box of the same project, never itself or a descendant.
var obsRules = managedChildRules(func(r *request, pid uuid.UUID) error {
	if r.op == opDelete {
		return nil
	}
	r.defaults(map[string]any{"x": 0, "y": 0})
	kind, _ := r.get("kind").(string)
	need, ok := obsRefs[kind]
	if !ok {
		return invalid("kind", "kind must be contact, user or text")
	}
	for _, k := range []string{"contact_id", "user_id"} {
		id, err := r.ref(k)
		if err != nil {
			return err
		}
		switch {
		case k != need && id != uuid.Nil:
			return invalid(k, k+" must be null for a "+kind+" box")
		case k == need && id == uuid.Nil:
			return invalid(k, k+" is required for a "+kind+" box")
		case id == uuid.Nil || !r.changed(k) || (r.op == opCreate && r.id != uuid.Nil): // a restore keeps a dead reference
			continue
		}
		q := `SELECT EXISTS (SELECT 1 FROM contact WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL)`
		if k == "user_id" {
			q = `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL AND kind <> 'website')`
		}
		var found bool
		if err := r.ex.QueryRow(r.ctx, q, id, r.tenant).Scan(&found); err != nil {
			return err
		}
		if !found {
			return invalid(k, k+" not found")
		}
	}
	for k, max := range map[string]int{"title": 200, "text": 2000} {
		if s, _ := r.get(k).(string); utf8.RuneCountInString(s) > max {
			return invalid(k, k+" is longer than "+strconv.Itoa(max)+" characters")
		}
	}
	if r.get("color") != nil {
		if err := lowerColor(r); err != nil {
			return err
		}
	}
	parent, err := r.inProject("project_obs_box", "parent_id", pid)
	if err != nil || parent == uuid.Nil || !r.changed("parent_id") || r.id == uuid.Nil {
		return err
	}
	var cycle bool // walk up from the new parent: reaching the box is a cycle
	if err := r.ex.QueryRow(r.ctx, `WITH RECURSIVE up AS (
			SELECT $1::uuid AS id
			UNION SELECT b.parent_id FROM project_obs_box b JOIN up ON b.id = up.id
			WHERE b.parent_id IS NOT NULL AND b.deleted_at IS NULL)
		SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)`, parent, r.id).Scan(&cycle); err != nil {
		return err
	}
	if cycle {
		return invalid("parent_id", "a box can't be its own parent or ancestor")
	}
	return nil
})

// pbsRules: a PBS item is the manager's; its parent is an item of the same
// project, never itself or a descendant.
var pbsRules = managedChildRules(func(r *request, pid uuid.UUID) error {
	if r.op == opDelete {
		return nil
	}
	r.defaults(map[string]any{"x": 0, "y": 0})
	if name, _ := r.get("name").(string); strings.TrimSpace(name) == "" {
		return invalid("name", "name is required")
	}
	for k, max := range map[string]int{"name": 200, "description": 2000} {
		if s, _ := r.get(k).(string); utf8.RuneCountInString(s) > max {
			return invalid(k, k+" is longer than "+strconv.Itoa(max)+" characters")
		}
	}
	if r.get("color") != nil {
		if err := lowerColor(r); err != nil {
			return err
		}
	}
	parent, err := r.inProject("project_pbs_item", "parent_id", pid)
	if err != nil || parent == uuid.Nil || !r.changed("parent_id") || r.id == uuid.Nil {
		return err
	}
	var cycle bool // walk up from the new parent: reaching the item is a cycle
	if err := r.ex.QueryRow(r.ctx, `WITH RECURSIVE up AS (
			SELECT $1::uuid AS id
			UNION SELECT b.parent_id FROM project_pbs_item b JOIN up ON b.id = up.id
			WHERE b.parent_id IS NOT NULL AND b.deleted_at IS NULL)
		SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)`, parent, r.id).Scan(&cycle); err != nil {
		return err
	}
	if cycle {
		return invalid("parent_id", "an item can't be its own parent or ancestor")
	}
	return nil
})

// maxLagDays bounds a dependency's lag (and lead), as the table's check does.
const maxLagDays = 365

var dependencyRules = taskLinkRules(func(r *request, _ uuid.UUID) error {
	if r.op != opDelete {
		r.defaults(map[string]any{"relation_type": "fs", "lag_days": float64(0), "relation_manual": false})
		if _, ok := r.get("relation_manual").(bool); !ok {
			return invalid("relation_manual", "relation_manual must be true or false")
		}
		switch r.get("relation_type") {
		case "fs", "ss", "ff", "sf":
		default:
			return invalid("relation_type", "relation_type must be fs, ss, ff or sf")
		}
		if v, ok := r.get("lag_days").(float64); !ok || v != math.Trunc(v) {
			return invalid("lag_days", "lag_days must be a whole number")
		} else if math.Abs(v) > maxLagDays {
			return invalid("lag_days", "lag_days must be between -365 and 365")
		}
	}
	on, err := r.visibleRef("project_task", "depends_on_id", true)
	if err != nil {
		return err
	}
	task, _ := r.ref("task_id")
	if on == task {
		return invalid("depends_on_id", "a task can't depend on itself")
	}
	if !r.changed("task_id") && !r.changed("depends_on_id") {
		return nil
	}
	// Both ends in one project: a schedule is computed per project, so a link
	// across two would bind a task to dates no view of its own project shows.
	var sameProject bool
	if err := r.ex.QueryRow(r.ctx, `SELECT count(DISTINCT project_id) = 1 FROM project_task
		WHERE id = ANY($1::uuid[]) AND tenant_id = $2`, []uuid.UUID{on, task}, r.tenant).Scan(&sameProject); err != nil {
		return err
	}
	if !sameProject {
		return invalid("depends_on_id", "both tasks must belong to the same project")
	}
	// depends_on_id must not already (transitively) depend on task_id.
	var cycle bool
	if err := r.ex.QueryRow(r.ctx, `WITH RECURSIVE dep AS (
			SELECT $1::uuid AS id
			UNION SELECT d.depends_on_id FROM project_task_dependency d JOIN dep ON d.task_id = dep.id
			WHERE d.deleted_at IS NULL AND d.tenant_id = $3 AND d.id <> $4)
		SELECT EXISTS (SELECT 1 FROM dep WHERE id = $2)`, on, task, r.tenant, r.id).Scan(&cycle); err != nil {
		return err
	}
	if cycle {
		return invalid("depends_on_id", "this dependency would create a cycle")
	}
	// Nor link a task and its own summary task: a summary spans its subtasks, so
	// either order is a loop (GanttProject and MS Project refuse such a link).
	var nested bool
	if err := r.ex.QueryRow(r.ctx, `WITH RECURSIVE up AS (
			SELECT t.parent_id AS id, t.id AS start FROM project_task t WHERE t.id = ANY($1::uuid[]) AND t.tenant_id = $2 AND t.parent_id IS NOT NULL
			UNION SELECT t.parent_id, up.start FROM project_task t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL AND t.tenant_id = $2)
		SELECT EXISTS (SELECT 1 FROM up WHERE (start = $3 AND id = $4) OR (start = $4 AND id = $3))`,
		[]uuid.UUID{on, task}, r.tenant, task, on).Scan(&nested); err != nil {
		return err
	}
	if nested {
		return invalid("depends_on_id", "a task can't depend on its own summary task or subtask")
	}
	return nil
})

// riskStaff checks a staff user (not a website visitor) of the tenant.
func riskStaff(r *request, k string) error {
	id, err := r.ref(k)
	if err != nil || id == uuid.Nil || !r.changed(k) {
		return err
	}
	var ok bool
	if err := r.ex.QueryRow(r.ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2
		AND deleted_at IS NULL AND kind <> 'website')`, id, r.tenant).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return invalid(k, k+" not found")
	}
	return nil
}

// riskRules: any viewer of the project writes its risks, only the manager
// or an admin deletes one. Scores stay in their ranges (the CHECKs backstop).
func riskRules(r *request) error {
	if r.op == opDelete {
		return r.requireManage(r.storedRef("project_id"))
	}
	if r.op == opCreate && r.id != uuid.Nil { // a restore undoes the manager's delete and keeps dead references
		pid, err := r.ref("project_id")
		if err != nil {
			return err
		}
		return r.requireManage(pid)
	}
	if err := fixedProject(r); err != nil {
		return err
	}
	pid, err := r.visibleRef("project", "project_id", true)
	if err != nil {
		return err
	}
	if name, _ := r.get("name").(string); strings.TrimSpace(name) == "" {
		return invalid("name", "name is required")
	}
	r.defaults(map[string]any{"impact_on": "delay"})
	switch r.get("impact_on") {
	case "delay", "cost", "quality":
	default:
		return invalid("impact_on", "impact_on must be delay, cost or quality")
	}
	for k, max := range map[string]float64{"likelihood": 3, "detectability": 3, "severity": 4,
		"residual_likelihood": 3, "residual_detectability": 3, "residual_severity": 4} {
		switch v := r.get(k).(type) {
		case nil:
		case float64:
			if v < 1 || v > max || v != math.Trunc(v) {
				return invalid(k, k+" must be a whole number from 1 to "+strconv.Itoa(int(max)))
			}
		default:
			return invalid(k, k+" must be a number")
		}
	}
	// A phase is a top-level task of the project.
	phase, err := r.inProject("project_task", "phase_task_id", pid)
	if err != nil {
		return err
	}
	if phase != uuid.Nil && (r.changed("phase_task_id") || r.changed("project_id")) {
		var top bool
		if err := r.ex.QueryRow(r.ctx, `SELECT parent_id IS NULL FROM project_task WHERE id = $1 AND tenant_id = $2`,
			phase, r.tenant).Scan(&top); err != nil {
			return err
		}
		if !top {
			return invalid("phase_task_id", "a phase is a top-level task")
		}
	}
	if cat, err := r.ref("category_id"); err != nil {
		return err
	} else if cat != uuid.Nil && r.changed("category_id") {
		var ok bool
		if err := r.ex.QueryRow(r.ctx, `SELECT EXISTS (SELECT 1 FROM project_risk_category
			WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL)`, cat, r.tenant).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return invalid("category_id", "category_id not found")
		}
	}
	return riskStaff(r, "responsible_id")
}

// riskLinkRules: a risk-task link lives in the risk's project and carries the
// estimate its risk's impact asks for (delay days, extra hours; none for quality).
var riskLinkRules = taskLinkRules(func(r *request, pid uuid.UUID) error {
	if r.op == opDelete {
		return nil
	}
	risk, err := r.visibleRef("project_risk", "risk_id", true)
	if err != nil {
		return err
	}
	var owner uuid.UUID
	var impact string
	if err := r.ex.QueryRow(r.ctx, `SELECT project_id, impact_on FROM project_risk WHERE id = $1 AND tenant_id = $2`,
		risk, r.tenant).Scan(&owner, &impact); err != nil {
		return err
	}
	if owner != pid {
		return invalid("task_id", "task_id belongs to another project")
	}
	for k, on := range map[string]string{"delay_days": "delay", "extra_hours": "cost"} {
		v, set := r.get(k).(float64)
		if r.get(k) != nil && !set {
			return invalid(k, k+" must be a number")
		}
		if set && v < 0 {
			return invalid(k, k+" can't be negative")
		}
		if impact == on && !set {
			return invalid(k, k+" is required on a "+impact+" risk")
		}
	}
	return nil
})

// riskCategoryRules: a name, and a "#rrggbb" color when one is given.
func riskCategoryRules(r *request) error {
	if r.op == opDelete {
		return nil
	}
	if name, _ := r.get("name").(string); strings.TrimSpace(name) == "" {
		return invalid("name", "name is required")
	}
	if r.get("color") == nil {
		return nil
	}
	return lowerColor(r)
}

// errBaselineGenericCreate refuses the generic create: a baseline is created
// with POST /api/v1/project/:id/baseline, which snapshots its tasks.
var errBaselineGenericCreate = &rejection{status: http.StatusForbidden, code: "FORBIDDEN",
	msg: "create a baseline with POST /api/v1/project/:id/baseline"}

// baselineRules: the manager or an admin deletes a baseline (and restores
// one, a delete undone); the generic create is refused; a plain rename stays
// open to any writer of a visible project, like a milestone's.
func baselineRules(r *request) error {
	switch r.op {
	case opDelete:
		return r.requireManage(r.storedRef("project_id"))
	case opCreate:
		if r.id == uuid.Nil { // a POST: only the /project/:id/baseline route creates
			return errBaselineGenericCreate
		}
		pid, err := r.ref("project_id") // a restore: the stored row
		if err != nil {
			return err
		}
		return r.requireManage(pid)
	}
	if err := fixedProject(r); err != nil {
		return err
	}
	if _, err := r.visibleRef("project", "project_id", true); err != nil {
		return err
	}
	if _, set := r.body["name"]; set {
		name, _ := r.get("name").(string)
		if strings.TrimSpace(name) == "" {
			return invalid("name", "name is required")
		}
		if utf8.RuneCountInString(name) > 200 {
			return invalid("name", "name is longer than 200 characters")
		}
	}
	return nil
}

// errBaselineTaskReadOnly refuses every write of a baseline's snapshot rows.
var errBaselineTaskReadOnly = &rejection{status: http.StatusForbidden, code: "FORBIDDEN",
	msg: "baseline task rows are a read-only snapshot"}

// baselineTaskRules: a baseline's task rows are the frozen snapshot:
// read-only, so every write (create, update, delete, restore) is refused.
func baselineTaskRules(r *request) error {
	return errBaselineTaskReadOnly
}

// timesheetRules: a user logs hours as themselves; another user's line is
// written by the project's manager or an admin.
var timesheetRules = taskLinkRules(func(r *request, pid uuid.UUID) error {
	if r.op == opCreate && r.body["user_id"] == nil {
		r.body["user_id"] = r.user.String()
	}
	others := r.stored != nil && r.storedRef("user_id") != r.user
	if r.op != opDelete {
		user, err := r.ref("user_id")
		if err != nil {
			return err
		}
		others = others || user != r.user
		if h, ok := r.get("hours").(float64); !ok || h <= 0 {
			return invalid("hours", "hours must be greater than 0")
		}
		if d, _ := r.get("date").(string); d == "" {
			return invalid("date", "date is required")
		}
		r.defaults(map[string]any{"description": ""})
	}
	if !others {
		return nil
	}
	pids := []uuid.UUID{pid}
	if old := r.storedRef("project_id"); old != uuid.Nil && old != pid {
		pids = append(pids, old)
	}
	return r.requireManage(pids...)
})

// milestoneRules: reached_at is the server's: stamped when reached turns
// true, cleared when it turns false.
func milestoneRules(r *request) error {
	if r.op == opDelete {
		return nil
	}
	if err := fixedProject(r); err != nil {
		return err
	}
	if _, err := r.visibleRef("project", "project_id", true); err != nil {
		return err
	}
	r.defaults(map[string]any{"reached": false})
	was := r.stored != nil && r.stored["reached"] == true
	now := r.get("reached") == true
	switch {
	case r.body["reached"] == nil && r.stored != nil:
		delete(r.body, "reached_at")
	case now && !was:
		r.body["reached_at"] = time.Now()
	case now:
		delete(r.body, "reached_at")
	default:
		r.body["reached_at"] = nil
	}
	return nil
}

// raciRoles are the RACI matrix roles.
var raciRoles = []string{"R", "A", "C", "I"}

// raciRules: a RACI row hangs off a visible task and takes its project; the
// user is staff (not a website visitor) and the role is one of R/A/C/I.
var raciRules = taskLinkRules(func(r *request, _ uuid.UUID) error {
	if r.op == opDelete {
		return nil
	}
	role, _ := r.get("role").(string)
	if !slices.Contains(raciRoles, role) {
		return invalid("role", "role must be R, A, C or I")
	}
	return riskStaff(r, "user_id")
})

// capacityRules: hours_per_week stays in (0, 168] and the user is a live one
// of the tenant. Shared by the whole tenant: no row scope, no manager rule.
func capacityRules(r *request) error {
	if r.op == opDelete {
		return nil
	}
	switch v := r.get("hours_per_week").(type) {
	case float64:
		if v <= 0 || v > 168 {
			return invalid("hours_per_week", "hours_per_week must be greater than 0 and at most 168")
		}
	default:
		return invalid("hours_per_week", "hours_per_week must be a number")
	}
	id, err := r.ref("user_id")
	if err != nil {
		return err
	}
	if id == uuid.Nil {
		return invalid("user_id", "user_id is required")
	}
	var ok bool
	if err := r.ex.QueryRow(r.ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2
		AND deleted_at IS NULL)`, id, r.tenant).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return invalid("user_id", "user_id not found")
	}
	return nil
}

// ── Middlewares, in front of the generic writes (mounted by Mount) ───────────

// ValidateProjectBody: a creator becomes manager unless one is given; any
// other write (edit, delete, restore) is the manager's or an admin's.
func (h *Handler) ValidateProjectBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project", projectRules)(next)
}

// ValidateStageBody: stages are written by the project's manager or an admin.
func (h *Handler) ValidateStageBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_stage", stageRules)(next)
}

// ValidateMemberBody: members are written by the project's manager or an admin.
func (h *Handler) ValidateMemberBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_member", memberRules)(next)
}

// ValidateTaskBody: references inside the task's project, no parent cycle,
// the first stage by default; a subtask can't change project.
func (h *Handler) ValidateTaskBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_task", taskRules)(next)
}

// ValidateMilestoneBody: a visible project; reached_at follows reached.
func (h *Handler) ValidateMilestoneBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_milestone", milestoneRules)(next)
}

// ValidateDependencyBody: both tasks visible (any project), no cycle.
func (h *Handler) ValidateDependencyBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_task_dependency", dependencyRules)(next)
}

// ValidateTaskLinkBody: an assignee (project_task_user), tag
// (project_task_tag) or color group (project_task_color) link of a visible task.
func (h *Handler) ValidateTaskLinkBody(table string) echo.MiddlewareFunc {
	switch table {
	case "project_task_tag":
		return h.guard(table, tagLinkRules)
	case "project_task_color":
		return h.guard(table, colorLinkRules)
	}
	return h.guard(table, userLinkRules)
}

// ValidateColorBody: a color group's name and lowercase #rrggbb color.
func (h *Handler) ValidateColorBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_color", colorRules)(next)
}

// ValidateTimesheetBody: hours > 0, a date, the caller's own line unless
// they manage the project.
func (h *Handler) ValidateTimesheetBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_timesheet", timesheetRules)(next)
}

// ValidateObsBody: OBS boxes are written by the project's manager or an admin.
func (h *Handler) ValidateObsBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_obs_box", obsRules)(next)
}

// ValidateRiskBody: see riskRules.
func (h *Handler) ValidateRiskBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_risk", riskRules)(next)
}

// ValidateRiskLinkBody: see riskLinkRules.
func (h *Handler) ValidateRiskLinkBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_risk_task", riskLinkRules)(next)
}

// ValidateRiskCategoryBody: see riskCategoryRules.
func (h *Handler) ValidateRiskCategoryBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_risk_category", riskCategoryRules)(next)
}

// ValidateBaselineBody: see baselineRules.
func (h *Handler) ValidateBaselineBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_baseline", baselineRules)(next)
}

// ValidateBaselineTaskBody: the snapshot rows are read-only.
func (h *Handler) ValidateBaselineTaskBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_baseline_task", baselineTaskRules)(next)
}

// ValidateRaciBody: see raciRules.
func (h *Handler) ValidateRaciBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_task_raci", raciRules)(next)
}

// ValidateCapacityBody: see capacityRules.
func (h *Handler) ValidateCapacityBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_capacity", capacityRules)(next)
}

// ValidatePbsBody: see pbsRules.
func (h *Handler) ValidatePbsBody(next echo.HandlerFunc) echo.HandlerFunc {
	return h.guard("project_pbs_item", pbsRules)(next)
}
