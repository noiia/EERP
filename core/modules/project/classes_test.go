package project

import (
	"math"
	"testing"
	"time"

	"github.com/google/uuid"
)

// classesOf runs buildSchedule and indexes its task classes and link classes
// ("from->to") by the fixture's task names.
func classesOf(t *testing.T, names map[uuid.UUID]string, tasks []calcTask, links []calcLink, start time.Time,
	end map[uuid.UUID]bool, set scheduleConfig) (scheduleResponse, map[string]string, map[string]scheduleLink) {
	t.Helper()
	resp := buildSchedule(tasks, links, start, end, set)
	if resp.Cycle {
		t.Fatal("cycle on an acyclic graph")
	}
	cls, ls := map[string]string{}, map[string]scheduleLink{}
	for _, r := range resp.Tasks {
		cls[names[r.ID]] = r.Criticality
	}
	for _, l := range resp.Links {
		ls[names[l.From]+"->"+names[l.To]] = l
	}
	return resp, cls, ls
}

func named(n ...string) (map[string]uuid.UUID, map[uuid.UUID]string) {
	ids, names := map[string]uuid.UUID{}, map[uuid.UUID]string{}
	for _, x := range n {
		ids[x] = uuid.New()
		names[ids[x]] = x
	}
	return ids, names
}

func ptr[T any](v T) *T { return &v }

var day0 = time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)

func TestClasses_SimpleChain(t *testing.T) {
	id, names := named("A", "B", "C")
	tasks := []calcTask{{ID: id["A"], PlannedHours: 8}, {ID: id["B"], PlannedHours: 16}, {ID: id["C"], PlannedHours: 8}}
	links := []calcLink{{From: id["A"], To: id["B"]}, {From: id["B"], To: id["C"]}}
	resp, cls, ls := classesOf(t, names, tasks, links, day0, nil, scheduleConfig{mode: modeConstrained})
	for _, n := range []string{"A", "B", "C"} {
		if cls[n] != classCritical {
			t.Errorf("%s = %s, want critical", n, cls[n])
		}
	}
	if ls["A->B"].Criticality != classCritical || ls["B->C"].Slack != 0 {
		t.Errorf("links %+v", ls)
	}
	if len(resp.CriticalPath) != 3 || resp.CriticalPath[0] != id["A"] || resp.CriticalPath[2] != id["C"] ||
		resp.CriticalPathDays != 4 || resp.CriticalPathHours != 32 || resp.CriticalCount != 3 || resp.NearCount != 0 {
		t.Errorf("path %v %v d %v h, counts %d/%d", resp.CriticalPath, resp.CriticalPathDays, resp.CriticalPathHours, resp.CriticalCount, resp.NearCount)
	}
	if resp.ThresholdDays != 0 { // round(4 / 10)
		t.Errorf("threshold %v, want 0", resp.ThresholdDays)
	}
}

// Two branches from S to E: the long one (10 d) is critical, the short one
// (8 d, 2 d of slack) near under a 3-day threshold and normal under 1 day; a
// third, 1-day branch has 9 d of slack and stays normal.
func TestClasses_ParallelBranchesAndThreshold(t *testing.T) {
	id, names := named("S", "L", "M", "Q", "E")
	tasks := []calcTask{{ID: id["S"], PlannedHours: 8}, {ID: id["L"], PlannedHours: 80}, {ID: id["M"], PlannedHours: 64},
		{ID: id["Q"], PlannedHours: 8}, {ID: id["E"], PlannedHours: 8}}
	var links []calcLink
	for _, mid := range []string{"L", "M", "Q"} {
		links = append(links, calcLink{From: id["S"], To: id[mid]}, calcLink{From: id[mid], To: id["E"]})
	}
	for _, tc := range []struct {
		threshold float64
		m         string
	}{{3, classNear}, {1, classNormal}} {
		resp, cls, ls := classesOf(t, names, tasks, links, day0, nil, scheduleConfig{mode: modeConstrained, threshold: ptr(tc.threshold)})
		if cls["L"] != classCritical || cls["M"] != tc.m || cls["Q"] != classNormal {
			t.Errorf("threshold %v: L %s M %s Q %s", tc.threshold, cls["L"], cls["M"], cls["Q"])
		}
		// S and E are critical but S -> M doesn't drive M's... it does bind:
		// the link class follows its ends, slack 2.
		if ls["S->M"].Criticality != tc.m || ls["S->M"].Slack != 2 || ls["S->L"].Criticality != classCritical {
			t.Errorf("threshold %v: S->M %+v S->L %+v", tc.threshold, ls["S->M"], ls["S->L"])
		}
		if resp.ThresholdDays != tc.threshold {
			t.Errorf("threshold applied %v", resp.ThresholdDays)
		}
	}
}

// Every relation type with a lag: P (2 d) -> X (2 d) on its own critical
// chain; each link's slack and class come from its own bound, not from both
// ends being critical.
func TestClasses_LinkTypesAndLags(t *testing.T) {
	for _, tc := range []struct {
		typ         string
		lag         float64
		finish      float64
		linkSlack   float64
		critical    bool
		xEarlyStart float64
	}{
		{"fs", 1, 5, 0, true, 3},
		{"ss", 1, 3, 0, true, 1},
		{"ff", 2, 4, 0, true, 2},
		{"sf", 3, 3, 0, true, 1}, // X must finish 3 days after P starts
	} {
		t.Run(tc.typ, func(t *testing.T) {
			id, names := named("P", "X")
			tasks := []calcTask{{ID: id["P"], PlannedHours: 16}, {ID: id["X"], PlannedHours: 16}}
			links := []calcLink{{From: id["P"], To: id["X"], Type: tc.typ, Lag: tc.lag}}
			resp := buildSchedule(tasks, links, day0, nil, scheduleConfig{mode: modeConstrained, threshold: ptr(0.0)})
			var x scheduleTask
			for _, r := range resp.Tasks {
				if names[r.ID] == "X" {
					x = r
				}
			}
			l := resp.Links[0]
			if math.Abs(x.EarlyStart-tc.xEarlyStart) > 1e-9 || math.Abs(resp.FinishDays-tc.finish) > 1e-9 {
				t.Errorf("X es %v finish %v, want %v %v", x.EarlyStart, resp.FinishDays, tc.xEarlyStart, tc.finish)
			}
			if (l.Criticality == classCritical) != tc.critical || math.Abs(l.Slack-tc.linkSlack) > 1e-9 || l.Type != tc.typ || l.Lag != tc.lag {
				t.Errorf("link %+v, want critical=%v slack %v", l, tc.critical, tc.linkSlack)
			}
		})
	}
}

// Two critical tasks joined by a non-binding link: A (1 d) -> C and B (3 d)
// -> C, plus A -> B. A, B, C are all critical; A -> C has 2 days of slack and
// is not critical although both its ends are.
func TestClasses_LinkBetweenCriticalTasksNotDriving(t *testing.T) {
	id, names := named("A", "B", "C")
	tasks := []calcTask{{ID: id["A"], PlannedHours: 8}, {ID: id["B"], PlannedHours: 24}, {ID: id["C"], PlannedHours: 8}}
	links := []calcLink{{From: id["A"], To: id["B"]}, {From: id["B"], To: id["C"]}, {From: id["A"], To: id["C"]}}
	_, cls, ls := classesOf(t, names, tasks, links, day0, nil, scheduleConfig{mode: modeConstrained, threshold: ptr(1.0)})
	if cls["A"] != classCritical || cls["C"] != classCritical {
		t.Fatalf("classes %v", cls)
	}
	if ls["A->C"].Criticality != classNormal || ls["A->C"].Slack != 3 || ls["A->B"].Criticality != classCritical {
		t.Errorf("A->C %+v A->B %+v", ls["A->C"], ls["A->B"])
	}
}

// A task pinned by its date: constrained mode makes it (and what follows it)
// the only critical work; logical mode ignores the date and shows the real
// longest chain of dependencies.
func TestClasses_PinnedTaskConstrainedVsLogical(t *testing.T) {
	id, names := named("A", "B", "C", "PIN")
	pin := day0.AddDate(0, 0, 20)
	tasks := []calcTask{{ID: id["A"], PlannedHours: 40}, {ID: id["B"], PlannedHours: 40}, {ID: id["C"], PlannedHours: 40},
		{ID: id["PIN"], PlannedHours: 8, DateStart: &pin}}
	links := []calcLink{{From: id["A"], To: id["B"]}, {From: id["B"], To: id["C"]}}

	resp, cls, _ := classesOf(t, names, tasks, links, day0, nil, scheduleConfig{mode: modeConstrained, threshold: ptr(2.0)})
	if resp.FinishDays != 21 || cls["PIN"] != classCritical || cls["A"] != classNormal || len(resp.CriticalPath) != 1 {
		t.Errorf("constrained: finish %v classes %v path %v", resp.FinishDays, cls, resp.CriticalPath)
	}
	resp, cls, ls := classesOf(t, names, tasks, links, day0, nil, scheduleConfig{mode: modeLogical, threshold: ptr(2.0)})
	if resp.Mode != modeLogical || resp.FinishDays != 15 || cls["A"] != classCritical || cls["C"] != classCritical || cls["PIN"] != classNormal {
		t.Errorf("logical: finish %v classes %v", resp.FinishDays, cls)
	}
	if ls["A->B"].Criticality != classCritical || resp.CriticalPathDays != 15 || len(resp.CriticalPath) != 3 {
		t.Errorf("logical: links %v path %v (%v d)", ls, resp.CriticalPath, resp.CriticalPathDays)
	}
}

// The milestone trace classifies the sub-path in both modes: the milestone's
// chain is critical even with float toward the project finish.
func TestClasses_MilestoneTraceBothModes(t *testing.T) {
	id, names := named("A", "B", "LONG")
	pin := day0.AddDate(0, 0, 2)
	tasks := []calcTask{{ID: id["A"], PlannedHours: 8}, {ID: id["B"], PlannedHours: 8}, {ID: id["LONG"], PlannedHours: 80, DateStart: &pin}}
	links := []calcLink{{From: id["A"], To: id["B"]}}
	for _, mode := range []string{modeConstrained, modeLogical} {
		resp, cls, ls := classesOf(t, names, tasks, links, day0, map[uuid.UUID]bool{id["B"]: true}, scheduleConfig{mode: mode, threshold: ptr(0.0)})
		if cls["A"] != classCritical || cls["B"] != classCritical || cls["LONG"] != classNormal || ls["A->B"].Criticality != classCritical {
			t.Errorf("%s: classes %v links %v", mode, cls, ls)
		}
		if len(resp.CriticalPath) != 2 || resp.CriticalPath[0] != id["A"] || resp.CriticalPathDays != 2 {
			t.Errorf("%s: path %v %v d", mode, resp.CriticalPath, resp.CriticalPathDays)
		}
	}
}

// A summary task takes its worst leaf's class; its own critical flag stays
// false. A cycle answers no classes.
func TestClasses_SummaryAndCycle(t *testing.T) {
	id, names := named("P", "K1", "K2")
	tasks := []calcTask{{ID: id["P"]}, {ID: id["K1"], PlannedHours: 8, ParentID: ptr(id["P"])}, {ID: id["K2"], PlannedHours: 80, ParentID: ptr(id["P"])}}
	resp, cls, _ := classesOf(t, names, tasks, nil, day0, nil, scheduleConfig{mode: modeConstrained, threshold: ptr(0.0)})
	for _, r := range resp.Tasks {
		if names[r.ID] == "P" && (r.Critical || cls["P"] != classCritical) {
			t.Errorf("summary %+v", r)
		}
	}
	end := day0.AddDate(0, 0, 12)
	if resp = buildSchedule(tasks, nil, day0, nil, scheduleConfig{mode: modeConstrained, dateEnd: &end}); resp.MarginDays == nil || *resp.MarginDays != 2 {
		t.Errorf("margin %v, want 2", resp.MarginDays)
	}
	a, b := uuid.New(), uuid.New()
	resp = buildSchedule([]calcTask{{ID: a}, {ID: b}}, []calcLink{{From: a, To: b}, {From: b, To: a}}, day0, nil, scheduleConfig{mode: modeConstrained})
	if !resp.Cycle || len(resp.Tasks) != 0 || len(resp.Links) != 0 || resp.CriticalPath == nil {
		t.Errorf("cycle answer %+v", resp)
	}
}

// Duration precedence: duration_days, then planned hours (0 = not filled),
// then the date span, then 1 day. Without duration_days a task schedules
// exactly as before the field existed.
func TestTaskDays_Precedence(t *testing.T) {
	s, e := day0, day0.AddDate(0, 0, 4)
	for _, tc := range []struct {
		name string
		t    calcTask
		want float64
	}{
		{"duration beats hours and dates", calcTask{DurationDays: ptr(3.0), PlannedHours: 80, DateStart: &s, Deadline: &e}, 3},
		{"hours beat dates", calcTask{PlannedHours: 16, DateStart: &s, Deadline: &e}, 2},
		{"0 hours = not filled: dates", calcTask{DateStart: &s, Deadline: &e}, 4},
		{"a zero duration is ignored", calcTask{DurationDays: ptr(0.0), PlannedHours: 8}, 1},
		{"nothing: 1 day", calcTask{}, 1},
	} {
		if got := taskDays(tc.t); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}
