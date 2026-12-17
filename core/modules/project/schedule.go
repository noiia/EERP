package project

import (
	"context"
	"math"
	"net/http"
	"time"

	"core/orm"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// forwardPass is the PERT forward pass over the Kahn topological order,
// adding extra[id] days to each task's duration. Each link constrains its
// successor by its relation type and lag (linkBound); no start is before 0. It returns every task's
// early start and finish, the project finish (the longest path, in days),
// the topological order, and ok — false on a cycle. Links to unknown tasks
// are ignored.
func forwardPass(tasks []calcTask, links []calcLink, extra map[uuid.UUID]float64) (es, ef map[uuid.UUID]float64, finish float64, order []uuid.UUID, ok bool) {
	dur := make(map[uuid.UUID]float64, len(tasks))
	for _, t := range tasks {
		dur[t.ID] = taskDays(t) + extra[t.ID]
	}
	deg := map[uuid.UUID]int{}
	out := map[uuid.UUID][]calcLink{}
	for id := range dur {
		deg[id] = 0
	}
	for _, l := range links {
		if _, a := dur[l.From]; !a {
			continue
		}
		if _, b := dur[l.To]; !b {
			continue
		}
		out[l.From] = append(out[l.From], l)
		deg[l.To]++
	}
	var queue []uuid.UUID
	for id, d := range deg {
		if d == 0 {
			queue = append(queue, id)
		}
	}
	es = map[uuid.UUID]float64{}
	ef = map[uuid.UUID]float64{}
	order = make([]uuid.UUID, 0, len(dur))
	finish, seen := 0.0, 0
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		order = append(order, id)
		seen++
		e := es[id] + dur[id]
		ef[id] = e
		if e > finish {
			finish = e
		}
		for _, l := range out[id] {
			n := l.To
			if b := linkBound(l.Type, l.Lag, es[id], e, dur[n]); b > es[n] {
				es[n] = b
			}
			if deg[n]--; deg[n] == 0 {
				queue = append(queue, n)
			}
		}
	}
	return es, ef, finish, order, seen == len(dur)
}

// scheduleRow is one task's critical-path figures, in day offsets from the
// schedule's start. FreeSlack is how far the task can slip without moving a
// successor; Drag (critical activities only, else nil) is how much the
// project finish would gain if the task took no time. A summary task (one
// with subtasks) rolls its leaves up, has no drag and is never critical:
// only the leaves are activities, the summary already spans their time.
type scheduleRow struct {
	ID          uuid.UUID
	EarlyStart  float64
	EarlyFinish float64
	LateStart   float64
	LateFinish  float64
	Slack       float64
	FreeSlack   float64
	Drag        *float64
	Critical    bool
	Summary     bool
}

const cpmEps = 1e-6

// schedule is the critical path method over a project's tasks (ADR-041 §
// Critical path), mirrored by pert.ts computePert and pinned to it by
// testdata/cpm_fixture.json:
//
//   - The activities are the leaf tasks; a link to or from a summary task
//     applies to every leaf under it.
//   - A link is finish-to-start, start-to-start, finish-to-finish or
//     start-to-finish, with a lag in days (negative = lead); linkBound and
//     linkLateFinish define them.
//   - Forward pass: a task starts at the latest bound its incoming links give,
//     but never before its own date_start ("start no earlier than", in days
//     from origin; nil origin = no constraint) nor before the origin.
//   - Backward pass from the project finish (the latest early finish): total
//     float (Slack) and free float.
//   - The longest path is traced back from the end point (the activities of
//     end, else those finishing last) through the predecessors that drive
//     each start (a link whose bound equals the start). Critical = on that path; without an end point, a task with
//     zero total float is critical too. A path can carry float: a constrained
//     start, or an end point that finishes before the project.
//   - Drag of a zero-float critical activity: its duration, capped by the
//     least total float of the activities in parallel (neither upstream nor
//     downstream of it).
//
// finish is the project finish in days; ok is false on a cycle, when rows is
// empty.
func schedule(tasks []calcTask, links []calcLink, origin *time.Time, end map[uuid.UUID]bool) (rows []scheduleRow, finish float64, ok bool) {
	rows = make([]scheduleRow, 0, len(tasks))
	known := make(map[uuid.UUID]calcTask, len(tasks))
	for _, t := range tasks {
		known[t.ID] = t
	}
	children := map[uuid.UUID][]uuid.UUID{}
	for _, t := range tasks {
		if t.ParentID != nil {
			if _, in := known[*t.ParentID]; in {
				children[*t.ParentID] = append(children[*t.ParentID], t.ID)
			}
		}
	}
	leafMemo := map[uuid.UUID][]uuid.UUID{}
	var leaves func(id uuid.UUID, depth int) []uuid.UUID
	leaves = func(id uuid.UUID, depth int) []uuid.UUID {
		if l, done := leafMemo[id]; done {
			return l
		}
		kids := children[id]
		if len(kids) == 0 || depth > len(tasks) { // depth guards a parent loop
			leafMemo[id] = []uuid.UUID{id}
			return leafMemo[id]
		}
		var out []uuid.UUID
		for _, k := range kids {
			out = append(out, leaves(k, depth+1)...)
		}
		leafMemo[id] = out
		return out
	}

	var acts []uuid.UUID
	dur := map[uuid.UUID]float64{}
	cons := map[uuid.UUID]float64{}
	for _, t := range tasks {
		if len(children[t.ID]) > 0 {
			continue
		}
		acts = append(acts, t.ID)
		dur[t.ID] = taskDays(t)
		if origin != nil && t.DateStart != nil {
			cons[t.ID] = math.Max(0, t.DateStart.Sub(*origin).Hours()/24)
		}
	}
	// succ/pred are the task graph (one entry per leaf pair, for the order and
	// drag); out/in are the leaf links carrying their type and lag.
	succ := map[uuid.UUID][]uuid.UUID{}
	pred := map[uuid.UUID][]uuid.UUID{}
	out := map[uuid.UUID][]calcLink{}
	in := map[uuid.UUID][]calcLink{}
	seen := map[[2]uuid.UUID]bool{}
	seenLink := map[calcLink]bool{}
	for _, l := range links {
		if _, a := known[l.From]; !a {
			continue
		}
		if _, b := known[l.To]; !b {
			continue
		}
		if l.Type == "" {
			l.Type = "fs"
		}
		for _, a := range leaves(l.From, 0) {
			for _, b := range leaves(l.To, 0) {
				if a == b {
					continue
				}
				leaf := calcLink{From: a, To: b, Type: l.Type, Lag: l.Lag}
				if !seenLink[leaf] {
					seenLink[leaf] = true
					out[a] = append(out[a], leaf)
					in[b] = append(in[b], leaf)
				}
				if !seen[[2]uuid.UUID{a, b}] {
					seen[[2]uuid.UUID{a, b}] = true
					succ[a] = append(succ[a], b)
					pred[b] = append(pred[b], a)
				}
			}
		}
	}

	// Kahn's order; the forward pass runs along it.
	deg := map[uuid.UUID]int{}
	var queue []uuid.UUID
	for _, id := range acts {
		deg[id] = len(pred[id])
		if deg[id] == 0 {
			queue = append(queue, id)
		}
	}
	order := make([]uuid.UUID, 0, len(acts))
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		order = append(order, id)
		for _, n := range succ[id] {
			if deg[n]--; deg[n] == 0 {
				queue = append(queue, n)
			}
		}
	}
	if len(order) != len(acts) {
		return rows, 0, false
	}
	es, ef := map[uuid.UUID]float64{}, map[uuid.UUID]float64{}
	bound := func(l calcLink) float64 { return linkBound(l.Type, l.Lag, es[l.From], ef[l.From], dur[l.To]) }
	for _, id := range order {
		s := cons[id] // >= 0: a lead or a finish link never starts a task before the origin
		for _, l := range in[id] {
			s = math.Max(s, bound(l))
		}
		es[id], ef[id] = s, s+dur[id]
		finish = math.Max(finish, ef[id])
	}
	// Free float: how far a task can slip before it moves a successor's early
	// start (each link's room, es(succ) - bound) or the project finish.
	ls, lf, free := map[uuid.UUID]float64{}, map[uuid.UUID]float64{}, map[uuid.UUID]float64{}
	for i := len(order) - 1; i >= 0; i-- {
		id := order[i]
		late, room := finish, finish-ef[id]
		for _, l := range out[id] {
			late = math.Min(late, linkLateFinish(l.Type, l.Lag, ls[l.To], lf[l.To], dur[id]))
			room = math.Min(room, es[l.To]-bound(l))
		}
		lf[id], ls[id], free[id] = late, late-dur[id], room
	}
	tf := func(id uuid.UUID) float64 { return ls[id] - es[id] }

	// The longest path, traced back from the end point.
	var from []uuid.UUID
	if end != nil {
		target, ends := -1.0, map[uuid.UUID]bool{}
		for id := range end {
			if _, in := known[id]; !in {
				continue
			}
			for _, l := range leaves(id, 0) {
				ends[l] = true
				target = math.Max(target, ef[l])
			}
		}
		for _, id := range order {
			if ends[id] && math.Abs(ef[id]-target) < cpmEps {
				from = append(from, id)
			}
		}
	} else {
		for _, id := range order {
			if math.Abs(ef[id]-finish) < cpmEps {
				from = append(from, id)
			}
		}
	}
	path := map[uuid.UUID]bool{}
	for len(from) > 0 {
		id := from[0]
		from = from[1:]
		if path[id] {
			continue
		}
		path[id] = true
		for _, l := range in[id] { // the links that bind this start
			if math.Abs(bound(l)-es[id]) < cpmEps {
				from = append(from, l.From)
			}
		}
	}
	critical := func(id uuid.UUID) bool { return path[id] || (end == nil && tf(id) < cpmEps) }

	reach := func(id uuid.UUID, next map[uuid.UUID][]uuid.UUID, into map[uuid.UUID]bool) {
		stack := []uuid.UUID{id}
		for len(stack) > 0 {
			n := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			for _, m := range next[n] {
				if !into[m] {
					into[m] = true
					stack = append(stack, m)
				}
			}
		}
	}
	drag := map[uuid.UUID]*float64{}
	for _, id := range order {
		if !critical(id) || tf(id) >= cpmEps {
			continue
		}
		related := map[uuid.UUID]bool{id: true}
		reach(id, succ, related)
		reach(id, pred, related)
		d := dur[id]
		for _, o := range order {
			if !related[o] {
				d = math.Min(d, math.Max(0, tf(o)))
			}
		}
		drag[id] = &d
	}

	for _, t := range tasks {
		if len(children[t.ID]) == 0 {
			rows = append(rows, scheduleRow{ID: t.ID, EarlyStart: es[t.ID], EarlyFinish: ef[t.ID], LateStart: ls[t.ID],
				LateFinish: lf[t.ID], Slack: tf(t.ID), FreeSlack: free[t.ID], Drag: drag[t.ID], Critical: critical(t.ID)})
			continue
		}
		r := scheduleRow{ID: t.ID, EarlyStart: math.Inf(1), LateStart: math.Inf(1), EarlyFinish: math.Inf(-1),
			LateFinish: math.Inf(-1), Slack: math.Inf(1), FreeSlack: math.Inf(1), Summary: true}
		for _, l := range leaves(t.ID, 0) {
			r.EarlyStart, r.EarlyFinish = math.Min(r.EarlyStart, es[l]), math.Max(r.EarlyFinish, ef[l])
			r.LateStart, r.LateFinish = math.Min(r.LateStart, ls[l]), math.Max(r.LateFinish, lf[l])
			r.Slack, r.FreeSlack = math.Min(r.Slack, tf(l)), math.Min(r.FreeSlack, free[l])
		}
		rows = append(rows, r)
	}
	return rows, finish, true
}

// scheduleTask is one task of the schedule answer (day offsets from start).
type scheduleTask struct {
	ID          uuid.UUID `json:"id"`
	EarlyStart  float64   `json:"early_start"`
	EarlyFinish float64   `json:"early_finish"`
	LateStart   float64   `json:"late_start"`
	LateFinish  float64   `json:"late_finish"`
	Slack       float64   `json:"slack"`
	FreeSlack   float64   `json:"free_slack"`
	Drag        *float64  `json:"drag"`
	Critical    bool      `json:"critical"`
	Summary     bool      `json:"summary"`
}

// scheduleResponse is GET /api/v1/project/:id/schedule.
type scheduleResponse struct {
	Start      string         `json:"start"`
	FinishDays float64        `json:"finish_days"`
	Cycle      bool           `json:"cycle"`
	Tasks      []scheduleTask `json:"tasks"`
}

// Schedule handles GET /api/v1/project/:id/schedule: the project's critical
// path schedule. start is the project's date_start, else the earliest task's
// date_start, else today; the day offsets run from it. A dependency cycle
// answers cycle: true with an empty task list. ?milestone=<id> makes that
// milestone's tasks the end point the longest path is traced to (a malformed
// id is a 400). An invisible project is a
// 404, so its series and task ids never reach an outsider or a mere task
// assignee.
func (h *Handler) Schedule(c *echo.Context) error {
	ctx := c.Request().Context()
	tenant, _ := access.TenantFromContext(ctx)
	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid id format")
	}
	var milestone *uuid.UUID
	if raw := c.QueryParam("milestone"); raw != "" {
		m, err := uuid.Parse(raw)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid milestone id")
		}
		milestone = &m
	}
	visible, err := orm.CanSeeRecord(ctx, h.db, "project", id)
	if err != nil {
		return err
	}
	if !visible {
		return respond(c, errNotFound)
	}
	start, err := h.scheduleOrigin(ctx, tenant, id)
	if err != nil {
		return err
	}

	tasks, links, err := h.scheduleInput(ctx, tenant, id)
	if err != nil {
		return err
	}

	resp := scheduleResponse{Start: start.Format("2006-01-02"), Tasks: []scheduleTask{}}
	var end map[uuid.UUID]bool
	if milestone != nil {
		end = map[uuid.UUID]bool{}
		for _, t := range tasks {
			if t.MilestoneID != nil && *t.MilestoneID == *milestone {
				end[t.ID] = true
			}
		}
	}
	sched, finish, ok := schedule(tasks, links, &start, end)
	if !ok {
		resp.Cycle = true
		return c.JSON(http.StatusOK, resp)
	}
	resp.FinishDays = finish
	for _, r := range sched {
		resp.Tasks = append(resp.Tasks, scheduleTask{ID: r.ID, EarlyStart: r.EarlyStart, EarlyFinish: r.EarlyFinish,
			LateStart: r.LateStart, LateFinish: r.LateFinish, Slack: r.Slack, FreeSlack: r.FreeSlack, Drag: r.Drag, Critical: r.Critical, Summary: r.Summary})
	}
	return c.JSON(http.StatusOK, resp)
}

// scheduleOrigin is day 0 of a project's schedule: its date_start, else the
// earliest task's date_start, else today.
func (h *Handler) scheduleOrigin(ctx context.Context, tenant, id uuid.UUID) (time.Time, error) {
	var dateStart *time.Time
	err := h.db.QueryRow(ctx, `SELECT coalesce(p.date_start, (SELECT min(t.date_start) FROM project_task t
			WHERE t.project_id = p.id AND t.tenant_id = p.tenant_id AND t.deleted_at IS NULL))
		FROM project p WHERE p.id = $1 AND p.tenant_id = $2`, id, tenant).Scan(&dateStart)
	if err != nil {
		return time.Time{}, err
	}
	if dateStart == nil {
		return time.Now().UTC(), nil
	}
	return *dateStart, nil
}

// scheduleInput reads a project's live tasks and dependency links, the
// schedule's input (tenant-pinned).
func (h *Handler) scheduleInput(ctx context.Context, tenant, id uuid.UUID) ([]calcTask, []calcLink, error) {
	rows, err := h.db.Query(ctx, `SELECT id, planned_hours, date_start, deadline, parent_id, milestone_id FROM project_task
		WHERE project_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, id, tenant)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var tasks []calcTask
	for rows.Next() {
		var t calcTask
		if err := rows.Scan(&t.ID, &t.PlannedHours, &t.DateStart, &t.Deadline, &t.ParentID, &t.MilestoneID); err != nil {
			return nil, nil, err
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	// depends_on_id is the predecessor of task_id.
	deps, err := h.db.Query(ctx, `SELECT depends_on_id, task_id, relation_type, lag_days FROM project_task_dependency
		WHERE project_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, id, tenant)
	if err != nil {
		return nil, nil, err
	}
	defer deps.Close()
	var links []calcLink
	for deps.Next() {
		var l calcLink
		var lag int
		if err := deps.Scan(&l.From, &l.To, &l.Type, &lag); err != nil {
			return nil, nil, err
		}
		l.Lag = float64(lag)
		links = append(links, l)
	}
	if err := deps.Err(); err != nil {
		return nil, nil, err
	}

	return tasks, links, nil
}
