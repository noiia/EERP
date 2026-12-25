package project

import (
	"math"
	"math/rand"
	"testing"
	"time"

	"github.com/google/uuid"
)

// randomPlan is a small random project: a few summaries over leaf tasks,
// links of every type (from an earlier to a later top-level block, so mostly
// acyclic), some start dates and sometimes an end point. Short whole-day
// durations make zero-slack ties common.
func randomPlan(r *rand.Rand) (tasks []calcTask, links []calcLink, origin *time.Time, end map[uuid.UUID]bool) {
	day0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	origin = &day0
	var blocks [][]uuid.UUID // a block's linkable ids: a lone task, or a summary and its subtasks
	for i := 0; i < 3+r.Intn(8); i++ {
		id := uuid.New()
		block := []uuid.UUID{id}
		tasks = append(tasks, calcTask{ID: id, PlannedHours: float64(8 * (1 + r.Intn(3)))})
		if r.Intn(3) == 0 {
			for j := 0; j < 1+r.Intn(4); j++ {
				kid := calcTask{ID: uuid.New(), PlannedHours: float64(8 * (1 + r.Intn(3))), ParentID: &id}
				if r.Intn(5) == 0 {
					at := day0.AddDate(0, 0, r.Intn(6))
					kid.DateStart = &at
				}
				tasks = append(tasks, kid)
				block = append(block, kid.ID)
			}
		}
		blocks = append(blocks, block)
	}
	types := []string{"", "fs", "fs", "ss", "ff", "sf"}
	pick := func(b []uuid.UUID) uuid.UUID { return b[max(0, r.Intn(2*len(b))-len(b))] } // the summary half the time
	for i := 0; i < r.Intn(2*len(blocks)); i++ {
		a := r.Intn(len(blocks) - 1)
		b := a + 1 + r.Intn(len(blocks)-a-1)
		links = append(links, calcLink{From: pick(blocks[a]), To: pick(blocks[b]), Type: types[r.Intn(len(types))], Lag: float64(r.Intn(5) - 1)})
	}
	if r.Intn(8) == 0 { // a link inside a block, maybe to a task's own summary: often a cycle
		b := blocks[r.Intn(len(blocks))]
		links = append(links, calcLink{From: pick(b), To: pick(b)})
	}
	if r.Intn(3) == 0 {
		end = map[uuid.UUID]bool{pick(blocks[r.Intn(len(blocks))]): true, pick(blocks[r.Intn(len(blocks))]): true}
	}
	return tasks, links, origin, end
}

// leafPairs spells every link out between leaf tasks.
func leafPairs(tasks []calcTask, links []calcLink) (out []calcLink) {
	_, _, leaves := leafIndex(tasks)
	for _, l := range links {
		for _, a := range leaves(l.From, 0) {
			for _, b := range leaves(l.To, 0) {
				if a != b {
					out = append(out, calcLink{From: a, To: b, Type: l.Type, Lag: l.Lag})
				}
			}
		}
	}
	return out
}

// The drag schedule() sweeps for equals its definition: the task's duration
// capped by the least slack among the leaves neither upstream nor downstream.
func TestSchedule_DragMatchesDefinition(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	checked := 0
	for i := 0; i < 5000; i++ {
		tasks, links, origin, end := randomPlan(r)
		rows, _, ok := schedule(tasks, links, origin, end)
		if !ok {
			continue
		}
		reach := map[[2]uuid.UUID]bool{}
		for _, l := range leafPairs(tasks, links) {
			reach[[2]uuid.UUID{l.From, l.To}] = true
		}
		for _, k := range rows {
			for _, a := range rows {
				for _, b := range rows {
					if reach[[2]uuid.UUID{a.ID, k.ID}] && reach[[2]uuid.UUID{k.ID, b.ID}] {
						reach[[2]uuid.UUID{a.ID, b.ID}] = true
					}
				}
			}
		}
		for _, x := range rows {
			if x.Summary || !x.Critical || x.Slack >= cpmEps {
				if x.Drag != nil {
					t.Fatalf("plan %d: drag %v on a task that has none", i, *x.Drag)
				}
				continue
			}
			want := x.EarlyFinish - x.EarlyStart
			for _, o := range rows {
				if !o.Summary && o.ID != x.ID && !reach[[2]uuid.UUID{x.ID, o.ID}] && !reach[[2]uuid.UUID{o.ID, x.ID}] {
					want = math.Min(want, math.Max(0, o.Slack))
				}
			}
			if x.Drag == nil || math.Abs(*x.Drag-want) > cpmEps {
				t.Fatalf("plan %d: drag %v, want %v", i, deref(x.Drag), want)
			}
			checked++
		}
	}
	if checked < 5000 {
		t.Fatalf("only %d drags checked", checked)
	}
}

// A link to or from a summary schedules like the links between its leaves
// spelled out one by one, and its own figures are their least slack and worst class.
func TestSchedule_SummaryLinkIsItsLeafLinks(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	wide, cycles := 0, 0
	same := func(a, b float64) bool { return math.Abs(a-b) < cpmEps }
	for i := 0; i < 10000; i++ {
		tasks, links, origin, end := randomPlan(r)
		threshold := float64(r.Intn(4))
		set := scheduleConfig{mode: modeConstrained, threshold: &threshold}
		got := buildSchedule(tasks, links, *origin, end, set)
		want := buildSchedule(tasks, leafPairs(tasks, links), *origin, end, set)
		if got.Cycle != want.Cycle || !same(got.FinishDays, want.FinishDays) {
			t.Fatalf("plan %d: cycle %v finish %v, want %v %v", i, got.Cycle, got.FinishDays, want.Cycle, want.FinishDays)
		}
		if got.Cycle {
			cycles++
			continue
		}
		for j, w := range want.Tasks {
			g := got.Tasks[j]
			drag := (g.Drag == nil) == (w.Drag == nil) && (g.Drag == nil || same(*g.Drag, *w.Drag))
			if g.ID != w.ID || g.Criticality != w.Criticality || g.Critical != w.Critical || !drag ||
				!same(g.EarlyStart, w.EarlyStart) || !same(g.EarlyFinish, w.EarlyFinish) || !same(g.LateStart, w.LateStart) ||
				!same(g.LateFinish, w.LateFinish) || !same(g.Slack, w.Slack) || !same(g.FreeSlack, w.FreeSlack) {
				t.Fatalf("plan %d task %d:\ngot  %+v drag %v\nwant %+v drag %v", i, j, g, deref(g.Drag), w, deref(w.Drag))
			}
		}
		// The links: each input link against its own pairs, in order.
		gotLinks, pairs := got.Links, want.Links
		for _, l := range links {
			n := len(leafPairs(tasks, []calcLink{l}))
			if n == 0 {
				continue
			}
			if n > 3 {
				wide++
			}
			slack, class := math.Inf(1), classNormal
			for _, p := range pairs[:n] {
				slack = math.Min(slack, p.Slack)
				if classRank[p.Criticality] > classRank[class] {
					class = p.Criticality
				}
			}
			if g := gotLinks[0]; g.From != l.From || g.To != l.To || !same(g.Slack, slack) || g.Criticality != class {
				t.Fatalf("plan %d: link %+v, want slack %v class %s", i, g, slack, class)
			}
			gotLinks, pairs = gotLinks[1:], pairs[n:]
		}
		if len(gotLinks) != 0 {
			t.Fatalf("plan %d: %d links too many", i, len(gotLinks))
		}
	}
	if wide < 500 || cycles < 50 {
		t.Fatalf("only %d wide links and %d cycles tried", wide, cycles)
	}
}
