package project

import (
	"cmp"
	"context"
	"math"
	"net/http"
	"slices"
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

// leafIndex indexes a task list: the tasks by id, each task's children, and
// leaves(id, 0), the leaf tasks under id (itself when it has no children) — a
// link to or from a summary task applies to each of them.
func leafIndex(tasks []calcTask) (known map[uuid.UUID]calcTask, children map[uuid.UUID][]uuid.UUID, leaves func(uuid.UUID, int) []uuid.UUID) {
	known = make(map[uuid.UUID]calcTask, len(tasks))
	for _, t := range tasks {
		known[t.ID] = t
	}
	children = map[uuid.UUID][]uuid.UUID{}
	for _, t := range tasks {
		if t.ParentID != nil {
			if _, in := known[*t.ParentID]; in {
				children[*t.ParentID] = append(children[*t.ParentID], t.ID)
			}
		}
	}
	leafMemo := map[uuid.UUID][]uuid.UUID{}
	var rec func(id uuid.UUID, depth int) []uuid.UUID
	rec = func(id uuid.UUID, depth int) []uuid.UUID {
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
			out = append(out, rec(k, depth+1)...)
		}
		leafMemo[id] = out
		return out
	}
	return known, children, rec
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
	known, children, leaves := leafIndex(tasks)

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

	zero := func(id uuid.UUID) bool { return tf(id) < cpmEps }
	parallel := parallelSlack(order, succ, zero, tf)
	drag := map[uuid.UUID]*float64{}
	for _, id := range order {
		if critical(id) && zero(id) {
			d := math.Min(dur[id], parallel[id])
			drag[id] = &d
		}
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

// parallelSlack is, for every zero-slack task, the least slack among the tasks
// in parallel with it (neither upstream nor downstream; +Inf when none), in
// O(V log V + E). A zero-slack task off the longest chain of zero-slack tasks
// is in parallel with one of that chain — it would extend it otherwise — so
// its answer is 0. Along the chain, a task o is downstream of a first stretch
// and upstream of a last one: it is in parallel with the positions between.
func parallelSlack(order []uuid.UUID, succ map[uuid.UUID][]uuid.UUID, zero func(uuid.UUID) bool, slack func(uuid.UUID) float64) map[uuid.UUID]float64 {
	// The longest chain: length[id] zero-slack tasks from id on, next its continuation.
	length, next := map[uuid.UUID]int{}, map[uuid.UUID]uuid.UUID{}
	var head uuid.UUID
	for i := len(order) - 1; i >= 0; i-- {
		id := order[i]
		for _, n := range succ[id] {
			if length[n] > length[id] {
				length[id], next[id] = length[n], n
			}
		}
		if zero(id) {
			length[id]++
		}
		if length[id] > length[head] {
			head = id
		}
	}
	var chain []uuid.UUID
	pos := map[uuid.UUID]int{} // 1-based position on the chain
	for id := head; length[id] > 0; id = next[id] {
		if zero(id) {
			chain = append(chain, id)
			pos[id] = len(chain)
		}
	}
	// after[o]: the last chain position upstream of o (or o's own); before[o]: the first downstream.
	after, before := map[uuid.UUID]int{}, map[uuid.UUID]int{}
	for _, id := range order {
		after[id] = max(after[id], pos[id])
		for _, n := range succ[id] {
			after[n] = max(after[n], after[id])
		}
	}
	for i := len(order) - 1; i >= 0; i-- {
		id := order[i]
		before[id] = len(chain) + 1
		if pos[id] > 0 {
			before[id] = pos[id]
		}
		for _, n := range succ[id] {
			before[id] = min(before[id], before[n])
		}
	}
	// Least slack first, each task settles the still open positions between the two;
	// open[p] leads to the first open position from p on.
	least := map[uuid.UUID]float64{}
	for _, id := range order {
		if zero(id) {
			least[id] = 0
		}
	}
	for _, id := range chain {
		least[id] = math.Inf(1)
	}
	open := make([]int, len(chain)+2)
	for p := range open {
		open[p] = p
	}
	find := func(p int) int {
		for open[p] != p {
			open[p] = open[open[p]]
			p = open[p]
		}
		return p
	}
	bySlack := slices.Clone(order)
	slices.SortFunc(bySlack, func(a, b uuid.UUID) int { return cmp.Compare(slack(a), slack(b)) })
	for _, id := range bySlack {
		for p := find(after[id] + 1); p < before[id]; p = find(p) {
			least[chain[p-1]] = math.Max(0, slack(id))
			open[p] = p + 1
		}
	}
	return least
}

// Criticality classes (ADR-041 § Critical path classes): critical = on the
// traced longest path; near = off it with a total slack above 0 and at most
// the project's threshold; normal = the rest (including a zero-slack task off
// a milestone's path: it is critical to the finish, not to that milestone).
const (
	classCritical = "critical"
	classNear     = "near"
	classNormal   = "normal"
)

func classOf(critical bool, slack, threshold float64) string {
	switch {
	case critical:
		return classCritical
	case slack > cpmEps && slack <= threshold+cpmEps:
		return classNear
	}
	return classNormal
}

var classRank = map[string]int{classNormal: 0, classNear: 1, classCritical: 2}

// linkRow is one dependency's figures. Slack is the link's own total float:
// how far its predecessor's finish can move before this link alone pushes the
// successor past its late dates (linkLateFinish - EF). Binding: the link sets
// its successor's early start (zero link free float). A link is critical when
// it binds and both ends are on the path — two critical tasks joined by a
// link that doesn't drive the successor are not enough. A link to or from a
// summary task covers its leaves: the least slack, the worst class.
type linkRow struct {
	From, To uuid.UUID
	Type     string
	Lag      float64
	Slack    float64
	Class    string
}

// scheduleLinks classifies every input link from the schedule's leaf rows.
// Links to unknown tasks or between a task and itself (after expansion) are
// left out.
func scheduleLinks(tasks []calcTask, links []calcLink, rows []scheduleRow, threshold float64) []linkRow {
	known, _, leaves := leafIndex(tasks)
	byID := make(map[uuid.UUID]scheduleRow, len(rows))
	for _, r := range rows {
		byID[r.ID] = r
	}
	out := make([]linkRow, 0, len(links))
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
		row, found := linkRow{From: l.From, To: l.To, Type: l.Type, Lag: l.Lag, Slack: math.Inf(1), Class: classNormal}, false
		for _, a := range leaves(l.From, 0) {
			for _, b := range leaves(l.To, 0) {
				if a == b {
					continue
				}
				p, q := byID[a], byID[b]
				pd, qd := p.EarlyFinish-p.EarlyStart, q.EarlyFinish-q.EarlyStart
				slack := math.Max(0, linkLateFinish(l.Type, l.Lag, q.LateStart, q.LateFinish, pd)-p.EarlyFinish)
				binds := math.Abs(linkBound(l.Type, l.Lag, p.EarlyStart, p.EarlyFinish, qd)-q.EarlyStart) < cpmEps
				class := classOf(p.Critical && q.Critical && binds, slack, threshold)
				found = true
				row.Slack = math.Min(row.Slack, slack)
				if classRank[class] > classRank[row.Class] {
					row.Class = class
				}
			}
		}
		if found {
			out = append(out, row)
		}
	}
	return out
}

// defaultThreshold is the near-critical threshold when the project sets none:
// 10% of the project's span (its finish, in days), rounded.
func defaultThreshold(finish float64) float64 { return math.Round(finish / 10) }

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
	// Criticality: critical | near | normal. A summary task takes its worst
	// leaf's class (it is never critical itself, but it holds critical work).
	Criticality string `json:"criticality"`
}

// scheduleLink is one dependency of the schedule answer (see linkRow).
type scheduleLink struct {
	From        uuid.UUID `json:"from"`
	To          uuid.UUID `json:"to"`
	Type        string    `json:"type"`
	Lag         float64   `json:"lag"`
	Slack       float64   `json:"slack"`
	Criticality string    `json:"criticality"`
}

// scheduleResponse is GET /api/v1/project/:id/schedule.
type scheduleResponse struct {
	Start      string         `json:"start"`
	FinishDays float64        `json:"finish_days"`
	Cycle      bool           `json:"cycle"`
	Tasks      []scheduleTask `json:"tasks"`
	// Mode is the critical path mode applied (constrained | logical);
	// ThresholdDays the near-critical threshold applied.
	Mode          string         `json:"mode"`
	ThresholdDays float64        `json:"threshold_days"`
	Links         []scheduleLink `json:"links"`
	// CriticalPath: the critical leaf tasks in path order (early start, then
	// early finish); its length runs from the first one's start to the last
	// one's finish, in days and in hours (8 a day).
	CriticalPath      []uuid.UUID `json:"critical_path"`
	CriticalPathDays  float64     `json:"critical_path_days"`
	CriticalPathHours float64     `json:"critical_path_hours"`
	// MarginDays: the project's date_end minus the finish, in days (negative
	// = late); null when the project has no date_end.
	MarginDays    *float64 `json:"margin_days"`
	CriticalCount int      `json:"critical_count"`
	NearCount     int      `json:"near_count"`
}

// Schedule handles GET /api/v1/project/:id/schedule: the project's critical
// path schedule. start is the project's date_start, else the earliest task's
// date_start, else today; the day offsets run from it. A dependency cycle
// answers cycle: true with an empty task list. ?milestone=<id> makes that
// milestone's tasks the end point the longest path is traced to (a malformed
// id is a 400). ?mode=constrained|logical overrides the project's
// critical_path_mode for this read (another value is a 400). An invisible
// project is a 404, so its series and task ids never reach an outsider or a
// mere task assignee.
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
	mode := c.QueryParam("mode")
	if mode != "" && !validMode(mode) {
		return echo.NewHTTPError(http.StatusBadRequest, "mode must be constrained or logical")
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
	set, err := h.scheduleSettings(ctx, tenant, id)
	if err != nil {
		return err
	}
	if mode == "" {
		mode = set.mode
	}

	tasks, links, err := h.scheduleInput(ctx, tenant, id)
	if err != nil {
		return err
	}

	var end map[uuid.UUID]bool
	if milestone != nil {
		end = map[uuid.UUID]bool{}
		for _, t := range tasks {
			if t.MilestoneID != nil && *t.MilestoneID == *milestone {
				end[t.ID] = true
			}
		}
	}
	set.mode = mode
	return c.JSON(http.StatusOK, buildSchedule(tasks, links, start, end, set))
}

// buildSchedule is the schedule answer for tasks and links from start, traced
// to end (nil = the project finish), under set's mode, threshold and date_end.
func buildSchedule(tasks []calcTask, links []calcLink, start time.Time, end map[uuid.UUID]bool, set scheduleConfig) scheduleResponse {
	resp := scheduleResponse{Start: start.Format("2006-01-02"), Mode: set.mode, Tasks: []scheduleTask{},
		Links: []scheduleLink{}, CriticalPath: []uuid.UUID{}}
	sched, finish, ok := schedule(tasks, links, modeOrigin(set.mode, &start), end)
	if !ok {
		resp.Cycle = true
		return resp
	}
	resp.FinishDays = finish
	resp.ThresholdDays = defaultThreshold(finish)
	if set.threshold != nil {
		resp.ThresholdDays = *set.threshold
	}
	if set.dateEnd != nil {
		m := set.dateEnd.Sub(start).Hours()/24 - finish
		resp.MarginDays = &m
	}
	fillClasses(&resp, tasks, links, sched)
	return resp
}

func validMode(m string) bool { return m == modeConstrained || m == modeLogical }

const (
	modeConstrained = "constrained"
	modeLogical     = "logical"
)

// modeOrigin is the origin schedule gets: in logical mode none, which drops
// every date_start "start no earlier than" constraint, so the path is the
// longest chain of dependencies alone.
func modeOrigin(mode string, start *time.Time) *time.Time {
	if mode == modeLogical {
		return nil
	}
	return start
}

// fillClasses adds the tasks, their classes, the links and the path summary
// to resp, whose ThresholdDays is set.
func fillClasses(resp *scheduleResponse, tasks []calcTask, links []calcLink, sched []scheduleRow) {
	_, _, leaves := leafIndex(tasks)
	class := map[uuid.UUID]string{}
	var path []scheduleRow
	for _, r := range sched {
		if r.Summary {
			continue
		}
		class[r.ID] = classOf(r.Critical, r.Slack, resp.ThresholdDays)
		switch class[r.ID] {
		case classCritical:
			resp.CriticalCount++
			path = append(path, r)
		case classNear:
			resp.NearCount++
		}
	}
	for _, r := range sched {
		c := class[r.ID]
		if r.Summary { // its worst leaf
			c = classNormal
			for _, l := range leaves(r.ID, 0) {
				if classRank[class[l]] > classRank[c] {
					c = class[l]
				}
			}
		}
		resp.Tasks = append(resp.Tasks, scheduleTask{ID: r.ID, EarlyStart: r.EarlyStart, EarlyFinish: r.EarlyFinish,
			LateStart: r.LateStart, LateFinish: r.LateFinish, Slack: r.Slack, FreeSlack: r.FreeSlack, Drag: r.Drag,
			Critical: r.Critical, Summary: r.Summary, Criticality: c})
	}
	for _, l := range scheduleLinks(tasks, links, sched, resp.ThresholdDays) {
		resp.Links = append(resp.Links, scheduleLink{From: l.From, To: l.To, Type: l.Type, Lag: l.Lag, Slack: l.Slack, Criticality: l.Class})
	}
	slices.SortStableFunc(path, func(a, b scheduleRow) int {
		return cmp.Or(cmp.Compare(a.EarlyStart, b.EarlyStart), cmp.Compare(a.EarlyFinish, b.EarlyFinish))
	})
	if len(path) > 0 {
		first, last := path[0].EarlyStart, path[0].EarlyFinish
		for _, r := range path {
			resp.CriticalPath = append(resp.CriticalPath, r.ID)
			first, last = math.Min(first, r.EarlyStart), math.Max(last, r.EarlyFinish)
		}
		resp.CriticalPathDays = last - first
		resp.CriticalPathHours = resp.CriticalPathDays * hoursPerDay
	}
}

// scheduleConfig is a project's critical path settings.
type scheduleConfig struct {
	mode      string
	threshold *float64
	dateEnd   *time.Time
}

func (h *Handler) scheduleSettings(ctx context.Context, tenant, id uuid.UUID) (scheduleConfig, error) {
	var set scheduleConfig
	var mode *string
	err := h.db.QueryRow(ctx, `SELECT critical_path_mode, near_critical_threshold_days, date_end
		FROM project WHERE id = $1 AND tenant_id = $2`, id, tenant).Scan(&mode, &set.threshold, &set.dateEnd)
	set.mode = modeConstrained
	if mode != nil && validMode(*mode) {
		set.mode = *mode
	}
	return set, err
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
	rows, err := h.db.Query(ctx, `SELECT id, planned_hours, duration_days, date_start, deadline, parent_id, milestone_id FROM project_task
		WHERE project_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, id, tenant)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var tasks []calcTask
	for rows.Next() {
		var t calcTask
		if err := rows.Scan(&t.ID, &t.PlannedHours, &t.DurationDays, &t.DateStart, &t.Deadline, &t.ParentID, &t.MilestoneID); err != nil {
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
