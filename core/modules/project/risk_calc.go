package project

import (
	"math"
	"time"

	"github.com/google/uuid"
)

type calcTask struct {
	ID                  uuid.UUID
	PlannedHours        float64
	DurationDays        *float64 // elapsed duration, set by hand; nil = derived
	DateStart, Deadline *time.Time
	Closed              bool
	// ParentID and MilestoneID feed the schedule only (summary tasks, end points).
	ParentID, MilestoneID *uuid.UUID
}

// calcLink: From is the predecessor, To the successor. Type is fs (also ""),
// ss, ff or sf; Lag is in days, negative for a lead.
type calcLink struct {
	From, To uuid.UUID
	Type     string
	Lag      float64
}

// linkBound is the earliest start a link allows its successor (duration
// succDur): the predecessor's start (ss, sf) or finish (fs, ff), plus the lag,
// minus the successor's duration when the link constrains its finish (ff, sf).
// It is the one place the four relation types are defined, mirrored by pert.ts
// linkBound.
func linkBound(typ string, lag, predES, predEF, succDur float64) float64 {
	switch typ {
	case "ss":
		return predES + lag
	case "ff":
		return predEF + lag - succDur
	case "sf":
		return predES + lag - succDur
	}
	return predEF + lag
}

// linkLateFinish is the latest finish a link allows its predecessor (duration
// predDur) given the successor's late start and finish: the backward-pass
// mirror of linkBound.
func linkLateFinish(typ string, lag, succLS, succLF, predDur float64) float64 {
	switch typ {
	case "ss":
		return succLS - lag + predDur
	case "ff":
		return succLF - lag
	case "sf":
		return succLF - lag + predDur
	}
	return succLS - lag
}

const hoursPerDay = 8 // PERT convention, same as pert.ts HOURS_PER_DAY

// taskDays is a task's duration in days: its duration_days, else its effort
// (planned hours / 8, 0 = not filled), else its date span, else 1 day. Before
// duration_days existed the rule was the same minus its first step, so a task
// without one schedules as it always did. Mirrored by pert.ts taskDuration.
func taskDays(t calcTask) float64 {
	if t.DurationDays != nil && *t.DurationDays > 0 {
		return *t.DurationDays
	}
	if t.PlannedHours > 0 {
		return t.PlannedHours / hoursPerDay
	}
	if t.DateStart != nil && t.Deadline != nil {
		if d := t.Deadline.Sub(*t.DateStart).Hours() / 24; d > 0 {
			return d
		}
	}
	return 1
}

// projectFinish is the longest path in days: the PERT forward pass over the
// Kahn topological order, adding extra[id] days to a task's duration. Each
// link constrains its successor by its relation type and lag (linkBound); no
// start is before 0. ok is false on a cycle. Links to unknown tasks are ignored.
func projectFinish(tasks []calcTask, links []calcLink, extra map[uuid.UUID]float64) (finish float64, ok bool) {
	dur := make(map[uuid.UUID]float64, len(tasks))
	for _, t := range tasks {
		dur[t.ID] = taskDays(t) + extra[t.ID]
	}
	deg := make(map[uuid.UUID]int, len(tasks))
	out := map[uuid.UUID][]calcLink{}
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
	for id := range dur {
		if deg[id] == 0 {
			queue = append(queue, id)
		}
	}
	es, seen := make(map[uuid.UUID]float64, len(tasks)), 0
	for ; seen < len(queue); seen++ {
		id := queue[seen]
		ef := es[id] + dur[id]
		finish = math.Max(finish, ef)
		for _, l := range out[id] {
			es[l.To] = math.Max(es[l.To], linkBound(l.Type, l.Lag, es[id], ef, dur[l.To]))
			if deg[l.To]--; deg[l.To] == 0 {
				queue = append(queue, l.To)
			}
		}
	}
	return finish, seen == len(dur)
}

func delaySeverity(days float64) int {
	days = math.Round(days*1e6) / 1e6 // float noise: 0.1-day sums must not land a hair under a threshold
	switch {
	case days < 1e-6:
		return 1
	case days < 7:
		return 2
	case days <= 14:
		return 3
	}
	return 4
}

func costSeverity(pct float64) int {
	switch {
	case pct < 1e-6:
		return 1
	case pct < 5:
		return 2
	case pct <= 10:
		return 3
	}
	return 4
}

// riskSeverity computes the severity implied by a risk's linked tasks. note is ""
// when computable; sev is nil for quality or when it cannot be computed.
// baseline is projectFinish without any delay, the same for every risk of a
// project: the caller computes it once, and only a delay risk asks for it.
func riskSeverity(impactOn string, tasks []calcTask, links []calcLink, plannedHours float64, risk []ProjectRiskTask, baseline func() (float64, bool)) (sev *int, note string) {
	if impactOn != "delay" && impactOn != "cost" {
		return nil, ""
	}
	closed := map[uuid.UUID]bool{}
	for _, t := range tasks {
		closed[t.ID] = t.Closed
	}
	extra := map[uuid.UUID]float64{}
	var hours float64
	estimated := false
	for _, r := range risk {
		v := r.DelayDays
		if impactOn == "cost" {
			v = r.ExtraHours
		}
		if v == nil {
			continue
		}
		estimated = true
		if closed[r.TaskID] { // work already done: nothing can slip
			continue
		}
		extra[r.TaskID] += *v
		hours += *v
	}
	if impactOn == "cost" && plannedHours <= 0 {
		return nil, "no_planned_hours"
	}
	if !estimated {
		return nil, "no_estimate"
	}
	var s int
	if impactOn == "cost" {
		s = costSeverity(hours / plannedHours * 100)
	} else {
		f0, ok := baseline()
		if !ok {
			return nil, "cycle"
		}
		f1, _ := projectFinish(tasks, links, extra)
		s = delaySeverity(f1 - f0)
	}
	return &s, ""
}
