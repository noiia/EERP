package project

import (
	"encoding/json"
	"math"
	"net/http"
	"os"
	"testing"
	"time"

	"core/internal/auth"

	"github.com/google/uuid"
)

func TestSchedule_CriticalChain(t *testing.T) {
	// A -> B -> D runs 1 + 2 + 2 days, A -> C -> D runs 1 + 1 + 2: the first
	// chain is the longest path, so A, B and D are critical and C's slack is
	// the 1-day difference.
	a, b, c, d := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	tasks := []calcTask{{ID: a, PlannedHours: 8}, {ID: b, PlannedHours: 16}, {ID: c, PlannedHours: 8}, {ID: d, PlannedHours: 16}}
	links := []calcLink{{From: a, To: b}, {From: a, To: c}, {From: b, To: d}, {From: c, To: d}}

	rows, finish, ok := schedule(tasks, links, nil, nil)
	if !ok {
		t.Fatal("ok=false on a cycle-free graph")
	}
	if math.Abs(finish-5) > 1e-9 {
		t.Fatalf("finish = %v, want 5", finish)
	}
	byID := map[uuid.UUID]scheduleRow{}
	for _, r := range rows {
		byID[r.ID] = r
	}
	if len(byID) != 4 {
		t.Fatalf("rows = %d, want 4", len(byID))
	}
	want := map[uuid.UUID]struct {
		es, ef, ls, lf, slack float64
		critical              bool
	}{
		a: {0, 1, 0, 1, 0, true},
		b: {1, 3, 1, 3, 0, true},
		c: {1, 2, 2, 3, 1, false},
		d: {3, 5, 3, 5, 0, true},
	}
	for id, w := range want {
		r, found := byID[id]
		if !found {
			t.Fatalf("row %s missing", id)
		}
		got := []float64{r.EarlyStart, r.EarlyFinish, r.LateStart, r.LateFinish, r.Slack}
		want := []float64{w.es, w.ef, w.ls, w.lf, w.slack}
		for i, name := range []string{"early_start", "early_finish", "late_start", "late_finish", "slack"} {
			if math.Abs(got[i]-want[i]) > 1e-9 {
				t.Errorf("task %s: %s = %v, want %v", id, name, got[i], want[i])
			}
		}
		if r.Critical != w.critical {
			t.Errorf("task %s: critical = %v, want %v", id, r.Critical, w.critical)
		}
	}
}

// Any directed cycle is refused, whatever its links' relation types: a start
// link back to a finish-linked predecessor is still a loop.
func TestSchedule_MixedTypeCycle(t *testing.T) {
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	tasks := []calcTask{{ID: a, PlannedHours: 8}, {ID: b, PlannedHours: 8}, {ID: c, PlannedHours: 8}}
	links := []calcLink{{From: a, To: b, Type: "ss", Lag: 2}, {From: b, To: c, Type: "ff"}, {From: c, To: a, Type: "sf", Lag: -1}}
	if _, _, ok := schedule(tasks, links, nil, nil); ok {
		t.Fatal("schedule: ok=true on a mixed-type cycle")
	}
	if _, ok := projectFinish(tasks, links, nil); ok {
		t.Fatal("projectFinish: ok=true on a mixed-type cycle")
	}
}

// The risk delay's forward pass reads the relation types too: a start-to-start
// successor follows its predecessor's start, not its finish.
func TestProjectFinish_RelationTypes(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	tasks := []calcTask{{ID: a, PlannedHours: 80}, {ID: b, PlannedHours: 40}} // 10 and 5 days
	for _, tc := range []struct {
		typ  string
		lag  float64
		want float64
	}{{"", 0, 15}, {"fs", 3, 18}, {"ss", 8, 13}, {"ff", 2, 12}, {"sf", 0, 10}} {
		got, ok := projectFinish(tasks, []calcLink{{From: a, To: b, Type: tc.typ, Lag: tc.lag}}, nil)
		if !ok || got != tc.want {
			t.Errorf("%s lag %v: finish = %v (ok=%v), want %v", tc.typ, tc.lag, got, ok, tc.want)
		}
	}
}

// TestSchedule_EachTypeAndLag: B's early start for each relation type with no
// lag, a lag and a lead (A 10 days from day 0, B 5 days).
func TestSchedule_EachTypeAndLag(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	tasks := []calcTask{{ID: a, PlannedHours: 80}, {ID: b, PlannedHours: 40}}
	for _, tc := range []struct {
		typ     string
		lag     float64
		wantES  float64
		comment string
	}{
		{"fs", 0, 10, "starts when A finishes"},
		{"fs", 2, 12, "two days after A finishes"},
		{"fs", -2, 8, "two days before A finishes"},
		{"ss", 0, 0, "starts with A"},
		{"ss", 2, 2, "two days after A starts"},
		{"ss", -2, 0, "a lead before day 0 is clamped"},
		{"ff", 0, 5, "finishes with A"},
		{"ff", 2, 7, "finishes two days after A"},
		{"ff", -2, 3, "finishes two days before A"},
		{"sf", 0, 0, "finishes when A starts: clamped to day 0"},
		{"sf", 7, 2, "finishes seven days after A starts"},
		{"sf", -2, 0, "a lead before day 0 is clamped"},
	} {
		t.Run(tc.typ+" "+tc.comment, func(t *testing.T) {
			rows, _, ok := schedule(tasks, []calcLink{{From: a, To: b, Type: tc.typ, Lag: tc.lag}}, nil, nil)
			if !ok {
				t.Fatal("ok=false")
			}
			for _, r := range rows {
				if r.ID == b && r.EarlyStart != tc.wantES {
					t.Errorf("B starts at %v, want %v", r.EarlyStart, tc.wantES)
				}
			}
		})
	}
}

func TestSchedule_Cycle(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	tasks := []calcTask{{ID: a, PlannedHours: 8}, {ID: b, PlannedHours: 8}}
	links := []calcLink{{From: a, To: b}, {From: b, To: a}}
	rows, finish, ok := schedule(tasks, links, nil, nil)
	if ok {
		t.Fatal("ok=true on a cycle")
	}
	if len(rows) != 0 {
		t.Fatalf("rows = %d, want none", len(rows))
	}
	if finish != 0 {
		t.Fatalf("finish = %v, want 0", finish)
	}

	// The endpoint answers cycle: true with an empty task list.
	f := newFixture(t)
	m := f.caller(uuid.New())
	p := f.project(m.UserID, "everyone")
	t1, t2 := f.task(p, nil, nil), f.task(p, nil, nil)
	f.exec(`UPDATE project_task SET planned_hours = 8 WHERE id = ANY($1)`, []uuid.UUID{t1, t2})
	f.dependency(p, t1, t2)
	f.dependency(p, t2, t1)
	code, body := f.get(m, "project/"+p.String()+"/schedule")
	if code != http.StatusOK {
		t.Fatalf("schedule: %d %v, want 200", code, body)
	}
	if body["cycle"] != true {
		t.Errorf("cycle = %v, want true", body["cycle"])
	}
	if list, _ := body["tasks"].([]any); list == nil || len(list) != 0 {
		t.Errorf("tasks = %v, want []", body["tasks"])
	}
}

func TestSchedule_Visibility(t *testing.T) {
	f := newFixture(t)
	manager, member, outsider, assignee := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	p := f.project(manager, "members")
	f.member(p, member)
	t1 := f.task(p, nil, nil)
	f.exec(`UPDATE project SET date_start = '2026-01-05' WHERE id = $1`, p)
	f.exec(`UPDATE project_task SET planned_hours = 16 WHERE id = $1`, t1)
	f.assign(p, t1, assignee) // sees the task only: still no project

	path := "project/" + p.String() + "/schedule"
	for name, who := range map[string]auth.Identity{
		"outsider":      f.caller(outsider),
		"task assignee": f.caller(assignee),
	} {
		t.Run(name+" gets 404", func(t *testing.T) {
			if code, body := f.get(who, path); code != http.StatusNotFound {
				t.Errorf("schedule: %d %v, want 404", code, body)
			}
		})
	}
	for name, who := range map[string]auth.Identity{
		"manager": f.caller(manager),
		"member":  f.caller(member),
		"admin":   f.caller(uuid.New(), AdminGroup),
	} {
		t.Run(name+" sees the schedule", func(t *testing.T) {
			code, body := f.get(who, path)
			if code != http.StatusOK {
				t.Fatalf("schedule: %d %v, want 200", code, body)
			}
			if body["start"] != "2026-01-05" {
				t.Errorf("start = %v, want 2026-01-05", body["start"])
			}
			if body["cycle"] != false {
				t.Errorf("cycle = %v, want false", body["cycle"])
			}
			if body["finish_days"] != float64(2) { // 16h at 8h per day
				t.Errorf("finish_days = %v, want 2", body["finish_days"])
			}
			tasks, _ := body["tasks"].([]any)
			if len(tasks) != 1 || tasks[0].(map[string]any)["id"] != t1.String() {
				t.Errorf("tasks = %v, want the one task", body["tasks"])
			}
		})
	}
	t.Run("start falls back to the earliest task, then to today", func(t *testing.T) {
		other := f.project(manager, "everyone")
		t2 := f.task(other, nil, nil)
		f.exec(`UPDATE project_task SET date_start = '2026-02-01', planned_hours = 8 WHERE id = $1`, t2)
		code, body := f.get(f.caller(manager), "project/"+other.String()+"/schedule")
		if code != http.StatusOK || body["start"] != "2026-02-01" {
			t.Fatalf("no project date: %d %v, want start 2026-02-01", code, body)
		}
		nodate := f.project(manager, "everyone")
		f.task(nodate, nil, nil)
		code, body = f.get(f.caller(manager), "project/"+nodate.String()+"/schedule")
		if code != http.StatusOK || body["start"] != time.Now().UTC().Format("2006-01-02") {
			t.Fatalf("no dates at all: %d %v, want today", code, body)
		}
		if body["finish_days"] != float64(1) { // a dateless task counts 1 day
			t.Errorf("finish_days = %v, want 1", body["finish_days"])
		}
	})
}

func TestRiskCalc_UnchangedByRefactor(t *testing.T) {
	// The fixture pins
	// projectFinish, and riskSeverity's delay path still derives the severity
	// from the finish delta.
	raw, err := os.ReadFile("testdata/risk_pert_fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Tasks []struct {
			ID           string     `json:"id"`
			PlannedHours *float64   `json:"plannedHours"`
			DateStart    *time.Time `json:"dateStart"`
			Deadline     *time.Time `json:"deadline"`
		} `json:"tasks"`
		Links  []struct{ From, To string } `json:"links"`
		Finish float64                     `json:"finish"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	ids := map[string]uuid.UUID{}
	var tasks []calcTask
	for _, x := range fx.Tasks {
		id := uuid.New()
		ids[x.ID] = id
		ct := calcTask{ID: id, DateStart: x.DateStart, Deadline: x.Deadline}
		if x.PlannedHours != nil {
			ct.PlannedHours = *x.PlannedHours
		}
		tasks = append(tasks, ct)
	}
	var links []calcLink
	for _, l := range fx.Links {
		links = append(links, calcLink{From: ids[l.From], To: ids[l.To]})
	}
	got, ok := projectFinish(tasks, links, nil)
	if !ok || math.Abs(got-fx.Finish) > 1e-6 {
		t.Fatalf("projectFinish = %v (ok=%v), want %v", got, ok, fx.Finish)
	}

	a, b := uuid.New(), uuid.New()
	ts := []calcTask{{ID: a, PlannedHours: 8}, {ID: b, PlannedHours: 80}} // 1 + 10 days
	ls := []calcLink{{From: a, To: b}}
	slip := 8.0
	sev, note := riskSeverity("delay", ts, ls, 0, []ProjectRiskTask{{TaskID: b, DelayDays: &slip}},
		func() (float64, bool) { return projectFinish(ts, ls, nil) })
	if note != "" || sev == nil || *sev != 3 {
		t.Fatalf("riskSeverity = %v (note %q), want 3 ''", sev, note)
	}
}

// TestSchedule_CPMFixture runs testdata/cpm_fixture.json, which pert.test.ts
// runs through computePert too: the two critical path methods can't drift.
func TestSchedule_CPMFixture(t *testing.T) {
	raw, err := os.ReadFile("testdata/cpm_fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	type figures struct {
		ES, EF, LS, LF, Slack, Free float64
		Drag                        *float64
		Critical                    bool
	}
	var fx struct {
		Cases []struct {
			Name  string
			Tasks []struct {
				ID           string
				PlannedHours float64
				DateStart    *time.Time
				ParentID     *string
			}
			Links []struct {
				From, To, Type string
				Lag            float64
			}
			End    []string
			Finish float64
			Expect map[string]figures
		}
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	for _, tc := range fx.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			ids, names := map[string]uuid.UUID{}, map[uuid.UUID]string{}
			for _, x := range tc.Tasks {
				ids[x.ID] = uuid.New()
				names[ids[x.ID]] = x.ID
			}
			var origin *time.Time
			var tasks []calcTask
			for _, x := range tc.Tasks {
				ct := calcTask{ID: ids[x.ID], PlannedHours: x.PlannedHours, DateStart: x.DateStart}
				if x.ParentID != nil {
					p := ids[*x.ParentID]
					ct.ParentID = &p
				}
				if x.DateStart != nil && (origin == nil || x.DateStart.Before(*origin)) {
					origin = x.DateStart
				}
				tasks = append(tasks, ct)
			}
			var links []calcLink
			for _, l := range tc.Links {
				links = append(links, calcLink{From: ids[l.From], To: ids[l.To], Type: l.Type, Lag: l.Lag})
			}
			var end map[uuid.UUID]bool
			if tc.End != nil {
				end = map[uuid.UUID]bool{}
				for _, e := range tc.End {
					end[ids[e]] = true
				}
			}
			rows, finish, ok := schedule(tasks, links, origin, end)
			if !ok || math.Abs(finish-tc.Finish) > 1e-9 {
				t.Fatalf("finish = %v ok=%v, want %v", finish, ok, tc.Finish)
			}
			for _, r := range rows {
				w := tc.Expect[names[r.ID]]
				got := figures{r.EarlyStart, r.EarlyFinish, r.LateStart, r.LateFinish, r.Slack, r.FreeSlack, r.Drag, r.Critical}
				same := got.Critical == w.Critical && (got.Drag == nil) == (w.Drag == nil) &&
					(got.Drag == nil || math.Abs(*got.Drag-*w.Drag) < 1e-9)
				for i, v := range []float64{got.ES, got.EF, got.LS, got.LF, got.Slack, got.Free} {
					same = same && math.Abs(v-[]float64{w.ES, w.EF, w.LS, w.LF, w.Slack, w.Free}[i]) < 1e-9
				}
				if !same {
					t.Errorf("%s: got %+v (drag %v), want %+v (drag %v)", names[r.ID], got, deref(got.Drag), w, deref(w.Drag))
				}
			}
		})
	}
}

func deref(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}

// TestSchedule_EndpointDirectionAndMilestone: a dependency's depends_on task
// comes first, a start date holds a task back, and ?milestone= traces the
// longest path to that milestone's tasks.
func TestSchedule_EndpointDirectionAndMilestone(t *testing.T) {
	f := newFixture(t)
	m := f.caller(uuid.New())
	p := f.project(m.UserID, "everyone")
	f.exec(`UPDATE project SET date_start = '2026-01-05' WHERE id = $1`, p)
	ms := f.milestone(p)
	first, second := f.task(p, nil, nil), f.task(p, nil, &ms)
	long := f.task(p, nil, nil)
	f.exec(`UPDATE project_task SET planned_hours = 8 WHERE id = ANY($1)`, []uuid.UUID{first, second})
	f.exec(`UPDATE project_task SET planned_hours = 80, date_start = '2026-01-07' WHERE id = $1`, long)
	f.dependency(p, second, first) // second depends on first

	byID := func(body map[string]any) map[string]map[string]any {
		out := map[string]map[string]any{}
		for _, x := range body["tasks"].([]any) {
			r := x.(map[string]any)
			out[r["id"].(string)] = r
		}
		return out
	}
	path := "project/" + p.String() + "/schedule"
	code, body := f.get(m, path)
	if code != http.StatusOK {
		t.Fatalf("schedule: %d %v", code, body)
	}
	rows := byID(body)
	if rows[first.String()]["early_start"] != float64(0) || rows[second.String()]["early_start"] != float64(1) {
		t.Errorf("first %v, second %v: want first then second", rows[first.String()], rows[second.String()])
	}
	// long starts on day 2 (its date) and ends the project on day 12.
	if body["finish_days"] != float64(12) || rows[long.String()]["critical"] != true || rows[long.String()]["drag"] != float64(10) {
		t.Errorf("finish %v, long %v: want 12, critical with drag 10", body["finish_days"], rows[long.String()])
	}
	if rows[second.String()]["critical"] != false || rows[second.String()]["free_slack"] != float64(10) {
		t.Errorf("second %v: want not critical, free slack 10", rows[second.String()])
	}

	code, body = f.get(m, path+"?milestone="+ms.String())
	if code != http.StatusOK {
		t.Fatalf("schedule to milestone: %d %v", code, body)
	}
	rows = byID(body)
	if rows[first.String()]["critical"] != true || rows[second.String()]["critical"] != true || rows[long.String()]["critical"] != false {
		t.Errorf("to the milestone: first %v second %v long %v, want first and second critical only",
			rows[first.String()]["critical"], rows[second.String()]["critical"], rows[long.String()]["critical"])
	}
	if code, _ := f.get(m, path+"?milestone=nope"); code != http.StatusBadRequest {
		t.Errorf("malformed milestone: %d, want 400", code)
	}

	// The additive fields, untouched settings: constrained, threshold
	// round(12 / 10) = 1, the pinned task alone on the path.
	_, body = f.get(m, path)
	rows = byID(body)
	if body["mode"] != "constrained" || body["threshold_days"] != float64(1) || body["margin_days"] != nil {
		t.Errorf("mode %v threshold %v margin %v, want constrained 1 null", body["mode"], body["threshold_days"], body["margin_days"])
	}
	if cp := body["critical_path"].([]any); len(cp) != 1 || cp[0] != long.String() ||
		body["critical_path_days"] != float64(10) || body["critical_path_hours"] != float64(80) {
		t.Errorf("path %v %v d %v h, want [long] 10 80", cp, body["critical_path_days"], body["critical_path_hours"])
	}
	if rows[long.String()]["criticality"] != "critical" || rows[first.String()]["criticality"] != "normal" {
		t.Errorf("classes: long %v first %v", rows[long.String()]["criticality"], rows[first.String()]["criticality"])
	}
	if ls := body["links"].([]any); len(ls) != 1 || ls[0].(map[string]any)["criticality"] != "normal" ||
		ls[0].(map[string]any)["slack"] != float64(10) || ls[0].(map[string]any)["from"] != first.String() {
		t.Errorf("links %v, want first -> second, normal, slack 10", ls)
	}

	// Project settings: logical mode drops long's date (finish 10), a
	// 9-day threshold makes the chain first -> second near-critical, and
	// date_end gives the margin.
	if code, b := f.do(m, http.MethodPut, "project/"+p.String(), map[string]any{"critical_path_mode": "logical",
		"near_critical_threshold_days": 9}); code != http.StatusOK {
		t.Fatalf("settings: %d %v", code, b)
	}
	f.exec(`UPDATE project SET date_end = '2026-01-20' WHERE id = $1`, p)
	_, body = f.get(m, path)
	rows = byID(body)
	if body["mode"] != "logical" || body["finish_days"] != float64(10) || body["margin_days"] != float64(5) ||
		rows[first.String()]["criticality"] != "near" || body["near_count"] != float64(2) || body["critical_count"] != float64(1) {
		t.Errorf("logical: mode %v finish %v margin %v first %v near %v critical %v", body["mode"], body["finish_days"],
			body["margin_days"], rows[first.String()]["criticality"], body["near_count"], body["critical_count"])
	}
	if _, body = f.get(m, path+"?mode=constrained"); body["mode"] != "constrained" || body["finish_days"] != float64(12) {
		t.Errorf("?mode=constrained: %v %v", body["mode"], body["finish_days"])
	}
	if code, _ := f.get(m, path+"?mode=nope"); code != http.StatusBadRequest {
		t.Errorf("bad mode: %d, want 400", code)
	}
	for _, bad := range []map[string]any{{"critical_path_mode": "strict"}, {"near_critical_threshold_days": -1}} {
		if code, _ := f.do(m, http.MethodPut, "project/"+p.String(), bad); code != http.StatusUnprocessableEntity {
			t.Errorf("PUT %v: %d, want 422", bad, code)
		}
	}
	for _, bad := range []any{-2, "x"} {
		if code, _ := f.do(m, http.MethodPut, "project_task/"+first.String(), map[string]any{"duration_days": bad}); code != http.StatusUnprocessableEntity {
			t.Errorf("duration_days %v: %d, want 422", bad, code)
		}
	}
	// duration_days beats planned hours: first now lasts 3 days.
	if code, b := f.do(m, http.MethodPut, "project_task/"+first.String(), map[string]any{"duration_days": 3}); code != http.StatusOK {
		t.Fatalf("duration_days: %d %v", code, b)
	}
	if _, body = f.get(m, path); byID(body)[second.String()]["early_start"] != float64(3) {
		t.Errorf("second starts %v, want 3", byID(body)[second.String()]["early_start"])
	}
}
