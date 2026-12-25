package project

import (
	"cmp"
	"context"
	"encoding/binary"
	"math"
	"net/http"
	"slices"
	"time"

	"core/orm"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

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
	Leaves      []uuid.UUID // the leaf tasks under it, itself for a leaf
}

const cpmEps = 1e-6

// schedule is the critical path method over a project's tasks (ADR-041 §
// Critical path), mirrored by pert.ts computePert and pinned to it by
// testdata/cpm_fixture.json:
//
//   - The activities are the leaf tasks; a link to or from a summary task
//     applies to every leaf under it. Between two summaries, the leaves meet at
//     a join point (joinLink), so a link costs A+B leaf links, not A*B.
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
	// out/in are the links between activities, join points included.
	out := map[uuid.UUID][]calcLink{}
	in := map[uuid.UUID][]calcLink{}
	add := func(l calcLink) {
		out[l.From] = append(out[l.From], l)
		in[l.To] = append(in[l.To], l)
	}
	joins := map[uuid.UUID]bool{}
	for _, l := range links {
		if _, a := known[l.From]; !a {
			continue
		}
		if _, b := known[l.To]; !b {
			continue
		}
		from, to := leaves(l.From, 0), leaves(l.To, 0)
		if len(from) > 1 && len(to) > 1 {
			join := joinID(len(joins) + 1)
			joins[join] = true
			acts = append(acts, join)
			joinLink(l, join, from, to, add)
			continue
		}
		for _, a := range from {
			for _, b := range to {
				if a != b {
					add(calcLink{From: a, To: b, Type: l.Type, Lag: l.Lag})
				}
			}
		}
	}

	// Kahn's order; the forward pass runs along it.
	deg := map[uuid.UUID]int{}
	var queue []uuid.UUID
	for _, id := range acts {
		deg[id] = len(in[id])
		if deg[id] == 0 {
			queue = append(queue, id)
		}
	}
	order := make([]uuid.UUID, 0, len(acts))
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		order = append(order, id)
		for _, l := range out[id] {
			if deg[l.To]--; deg[l.To] == 0 {
				queue = append(queue, l.To)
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
			slip := es[l.To] - bound(l)
			if joins[l.To] {
				slip += free[l.To] // a join point is no task: what counts is the room behind it
			}
			room = math.Min(room, slip)
		}
		lf[id], ls[id], free[id] = late, late-dur[id], room
	}
	tf := func(id uuid.UUID) float64 {
		if joins[id] {
			return math.Inf(1) // never the critical one, nor what caps a drag
		}
		return ls[id] - es[id]
	}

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

	parallel := parallelSlack(order, out, tf)
	drag := map[uuid.UUID]*float64{}
	for _, id := range order {
		if critical(id) && tf(id) < cpmEps {
			d := math.Min(dur[id], parallel[id])
			drag[id] = &d
		}
	}

	for _, t := range tasks {
		if len(children[t.ID]) == 0 {
			rows = append(rows, scheduleRow{ID: t.ID, EarlyStart: es[t.ID], EarlyFinish: ef[t.ID], LateStart: ls[t.ID],
				LateFinish: lf[t.ID], Slack: tf(t.ID), FreeSlack: free[t.ID], Drag: drag[t.ID], Critical: critical(t.ID), Leaves: leaves(t.ID, 0)})
			continue
		}
		r := scheduleRow{ID: t.ID, EarlyStart: math.Inf(1), LateStart: math.Inf(1), EarlyFinish: math.Inf(-1),
			LateFinish: math.Inf(-1), Slack: math.Inf(1), FreeSlack: math.Inf(1), Summary: true, Leaves: leaves(t.ID, 0)}
		for _, l := range r.Leaves {
			r.EarlyStart, r.EarlyFinish = math.Min(r.EarlyStart, es[l]), math.Max(r.EarlyFinish, ef[l])
			r.LateStart, r.LateFinish = math.Min(r.LateStart, ls[l]), math.Max(r.LateFinish, lf[l])
			r.Slack, r.FreeSlack = math.Min(r.Slack, tf(l)), math.Min(r.FreeSlack, free[l])
		}
		rows = append(rows, r)
	}
	return rows, finish, true
}

// joinID is the id of a schedule's n-th join point: small numbers, which no task's uuid is.
func joinID(n int) (id uuid.UUID) {
	binary.BigEndian.PutUint64(id[8:], uint64(n))
	return id
}

// joinLink spells a link between two summaries out through a join point, an
// activity of no duration. It stands at the latest start (ss, sf) or finish
// (fs, ff) of the from leaves; the to leaves' start (fs, ss) or finish (ff, sf)
// follows it by the lag, exactly as if every pair were linked.
func joinLink(l calcLink, join uuid.UUID, from, to []uuid.UUID, add func(calcLink)) {
	into, onto := "fs", "fs"
	if l.Type == "ss" || l.Type == "sf" {
		into = "ss"
	}
	if l.Type == "ff" || l.Type == "sf" {
		onto = "ff"
	}
	for _, a := range from {
		add(calcLink{From: a, To: join, Type: into})
	}
	for _, b := range to {
		add(calcLink{From: join, To: b, Type: onto, Lag: l.Lag})
	}
}

// parallelSlack is, for every zero-slack task, the least slack among the tasks
// in parallel with it (neither upstream nor downstream; +Inf when none), in
// O(V log V + E). A zero-slack task off the longest chain of zero-slack tasks
// is in parallel with one of that chain — it would extend it otherwise — so
// its answer is 0. Along the chain, a task o is downstream of a first stretch
// and upstream of a last one: it is in parallel with the positions between.
func parallelSlack(order []uuid.UUID, out map[uuid.UUID][]calcLink, slack func(uuid.UUID) float64) map[uuid.UUID]float64 {
	zero := func(id uuid.UUID) bool { return slack(id) < cpmEps }
	// The longest chain: length[id] zero-slack tasks from id on, next its continuation.
	length, next := map[uuid.UUID]int{}, map[uuid.UUID]uuid.UUID{}
	var head uuid.UUID
	for i := len(order) - 1; i >= 0; i-- {
		id := order[i]
		for _, l := range out[id] {
			if length[l.To] > length[id] {
				length[id], next[id] = length[l.To], l.To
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
		for _, l := range out[id] {
			after[l.To] = max(after[l.To], after[id])
		}
	}
	for i := len(order) - 1; i >= 0; i-- {
		id := order[i]
		before[id] = len(chain) + 1
		if pos[id] > 0 {
			before[id] = pos[id]
		}
		for _, l := range out[id] {
			before[id] = min(before[id], before[l.To])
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

// scheduleLinks classifies every input link from the schedule's rows. Links to
// unknown tasks or between a task and itself (after expansion) are left out.
//
// Every pair of leaves (a, b) of a link has a slack of late(b) - early(a), and
// binds when early(a) reaches need(b), which it never exceeds: the extremes and
// one sorted side answer for all A*B pairs.
func scheduleLinks(links []calcLink, rows []scheduleRow, threshold float64) []linkRow {
	byID := make(map[uuid.UUID]scheduleRow, len(rows))
	for _, r := range rows {
		byID[r.ID] = r
	}
	out := make([]linkRow, 0, len(links))
	for _, l := range links {
		from, to := byID[l.From].Leaves, byID[l.To].Leaves
		if len(from) == 1 { // a summary and its own subtask: no link from the subtask to itself
			to = without(to, from[0])
		} else if len(to) == 1 {
			from = without(from, to[0])
		}
		if len(from) == 0 || len(to) == 0 {
			continue
		}
		if l.Type == "" {
			l.Type = "fs"
		}
		fromStart, toFinish := l.Type == "ss" || l.Type == "sf", l.Type == "ff" || l.Type == "sf"
		early, late := make([]float64, 0, len(from)), make([]float64, 0, len(to))
		reached, need := math.Inf(-1), math.Inf(1) // among the critical leaves
		for _, a := range from {
			r := byID[a]
			e := r.EarlyFinish
			if fromStart {
				e = r.EarlyStart
			}
			early = append(early, e)
			if r.Critical {
				reached = math.Max(reached, e)
			}
		}
		for _, b := range to {
			r := byID[b]
			e, f := r.EarlyStart, r.LateStart
			if toFinish {
				e, f = r.EarlyFinish, r.LateFinish
			}
			late = append(late, f-l.Lag)
			if r.Critical {
				need = math.Min(need, e-l.Lag)
			}
		}
		slices.Sort(late)
		row := linkRow{From: l.From, To: l.To, Type: l.Type, Lag: l.Lag, Class: classNormal,
			Slack: math.Max(0, late[0]-slices.Max(early))}
		if math.Abs(reached-need) < cpmEps {
			row.Class = classCritical
		} else {
			for _, e := range early { // near: some pair's slack is above 0 and within the threshold
				i, _ := slices.BinarySearchFunc(late, e+cpmEps, func(f, at float64) int {
					if f > at {
						return 1
					}
					return -1
				})
				if i < len(late) && classOf(false, late[i]-e, threshold) == classNear {
					row.Class = classNear
					break
				}
			}
		}
		out = append(out, row)
	}
	return out
}

func without(ids []uuid.UUID, id uuid.UUID) []uuid.UUID {
	return slices.DeleteFunc(slices.Clone(ids), func(x uuid.UUID) bool { return x == id })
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
	fillClasses(&resp, links, sched)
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
func fillClasses(resp *scheduleResponse, links []calcLink, sched []scheduleRow) {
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
			for _, l := range r.Leaves {
				if classRank[class[l]] > classRank[c] {
					c = class[l]
				}
			}
		}
		resp.Tasks = append(resp.Tasks, scheduleTask{ID: r.ID, EarlyStart: r.EarlyStart, EarlyFinish: r.EarlyFinish,
			LateStart: r.LateStart, LateFinish: r.LateFinish, Slack: r.Slack, FreeSlack: r.FreeSlack, Drag: r.Drag,
			Critical: r.Critical, Summary: r.Summary, Criticality: c})
	}
	for _, l := range scheduleLinks(links, sched, resp.ThresholdDays) {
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
