package cron

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/chatter"
	"core/internal/testdb"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

type schedEnv struct {
	t      *testing.T
	db     *orm.DB
	tenant uuid.UUID
	user   uuid.UUID
	s      *Scheduler
	crons  *orm.Repository[Cron]
}

func newSchedEnv(t *testing.T) *schedEnv {
	t.Helper()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "chatter", "notify")
	for _, err := range []error{orm.Register[Cron](), orm.Register[CronHistory](), orm.Register[CronBuild]()} {
		if err != nil {
			t.Fatal(err)
		}
	}
	testdb.Migrate(t, app, "cron", "cron_history", "cron_build")
	ctx := context.Background()
	db := app.DB
	e := &schedEnv{t: t, db: db, tenant: uuid.New(), crons: orm.MustRepo[Cron](db)}
	if err := db.QueryRow(ctx, `INSERT INTO users (tenant_id, email, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
		e.tenant, "sched-"+uuid.NewString()[:8]+"@crontest.invalid").Scan(&e.user); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, q := range []string{"cron_build", "cron_history", "chatter_message", "notification", "cron", "users"} {
			_, _ = db.Exec(ctx, `DELETE FROM `+q+` WHERE tenant_id = $1`, e.tenant)
		}
	})
	e.s = NewScheduler(db, auth.NewUserRepository(db), auth.NewPermissionRepository(db), chatter.NewRepository(db), t.TempDir())
	clearForTest()
	t.Cleanup(clearForTest)
	return e
}

func (e *schedEnv) cron(c Cron) Cron {
	e.t.Helper()
	c.TenantID, c.RunAsUserID, c.HistoryRetentionYears = e.tenant, &e.user, 1
	if c.Name == "" {
		c.Name = "sched test"
	}
	if c.Status == "" {
		c.Status = StatusActive
	}
	if c.Kind == "" {
		c.Kind = KindAction
	}
	if c.ExecutionDate == nil {
		past := time.Now().Add(-time.Hour)
		c.ExecutionDate = &past
	}
	created, err := e.crons.Create(context.Background(), c)
	if err != nil {
		e.t.Fatal(err)
	}
	return created
}

func (e *schedEnv) reload(id uuid.UUID) Cron {
	e.t.Helper()
	c, err := e.crons.FindByID(context.Background(), id)
	if err != nil {
		e.t.Fatal(err)
	}
	return c
}

// history returns the cron's runs and how many failed.
func (e *schedEnv) history(id uuid.UUID) (runs, failed int, logPath string) {
	e.t.Helper()
	if err := e.db.QueryRow(context.Background(), `SELECT count(*), count(*) FILTER (WHERE failed), coalesce(max(logs_filepath), '')
		FROM cron_history WHERE cron_id = $1`, id).Scan(&runs, &failed, &logPath); err != nil {
		e.t.Fatal(err)
	}
	return
}

func (e *schedEnv) tick() {
	e.s.tick(context.Background())
	e.s.wg.Wait()
}

func TestClaimDue_ParallelClaimsOnce(t *testing.T) {
	e := newSchedEnv(t)
	c := e.cron(Cron{ActionID: "test.ok"})
	var wg sync.WaitGroup
	var got atomic.Int32
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			due, err := e.s.claimDue(context.Background())
			if err != nil {
				t.Error(err)
			}
			for _, d := range due {
				if d.ID == c.ID {
					got.Add(1)
				}
			}
		}()
	}
	wg.Wait()
	if got.Load() != 1 {
		t.Errorf("claimed %d times, want 1", got.Load())
	}
	if e.reload(c.ID).ExecutionDate != nil {
		t.Error("a one-shot's execution_date was not cleared at claim")
	}
}

func TestScheduler_Recurring(t *testing.T) {
	e := newSchedEnv(t)
	Register(Action{ID: "test.ok", Label: "ok", Run: func(context.Context) error { return nil }})
	Register(Action{ID: "test.fail", Label: "fail", Run: func(context.Context) error { return errors.New("boom") }})
	schedule, tz := "*/5 * * * *", "Europe/Paris"
	late := time.Now().Add(-3 * time.Hour) // dozens of occurrences missed
	ok := e.cron(Cron{ActionID: "test.ok", Schedule: &schedule, Timezone: &tz, ExecutionDate: &late})
	fail := e.cron(Cron{ActionID: "test.fail", Schedule: &schedule, Timezone: &tz, ExecutionDate: &late})
	before := time.Now()
	e.tick()
	for _, c := range []Cron{ok, fail} {
		if runs, _, _ := e.history(c.ID); runs != 1 {
			t.Errorf("%s: %d runs, want 1 (missed occurrences collapse)", c.ActionID, runs)
		}
		next := e.reload(c.ID).ExecutionDate
		want, _ := NextRun(schedule, tz, before)
		if next == nil || next.Before(before) || next.Sub(want).Abs() > 5*time.Minute {
			t.Errorf("%s: next execution %v, want about %v", c.ActionID, next, want)
		}
	}
}

func TestScheduler_VanishedActionStops(t *testing.T) {
	e := newSchedEnv(t)
	c := e.cron(Cron{ActionID: "test.gone"})
	e.tick()
	if _, failed, _ := e.history(c.ID); failed != 1 {
		t.Errorf("failed runs = %d, want 1", failed)
	}
	if got := e.reload(c.ID).Status; got != StatusStopped {
		t.Errorf("status = %s, want stopped", got)
	}
}

func TestScheduler_CodeCron(t *testing.T) {
	e := newSchedEnv(t)
	api := &fakeAPI{}
	e.s.UseCode(NewRunner(api), nil)
	bin := wat(t, `(data (i32.const 100) "hello from wasm\n")`,
		`(local i32 i32) (local.set 0 (i32.const 100)) (local.set 1 (i32.const 16)) `+printFn)
	built := e.cron(Cron{Kind: KindCode, Code: "package main", BuildStatus: BuildOK})
	if _, err := orm.MustRepo[CronBuild](e.db).Create(context.Background(),
		CronBuild{BaseModel: model.BaseModel{TenantID: e.tenant}, CronID: built.ID, SourceHash: SourceHash("package main"), Wasm: bin, Size: len(bin)}); err != nil {
		t.Fatal(err)
	}
	unbuilt := e.cron(Cron{Kind: KindCode, BuildStatus: BuildOK})
	e.tick()

	runs, failed, logPath := e.history(built.ID)
	out, _ := os.ReadFile(logPath)
	if runs != 1 || failed != 0 || !strings.Contains(string(out), "hello from wasm") {
		t.Errorf("built: runs %d failed %d, log %q", runs, failed, out)
	}
	if _, failed, _ := e.history(unbuilt.ID); failed != 1 {
		t.Errorf("unbuilt: failed runs = %d, want 1", failed)
	}
	if got := e.reload(unbuilt.ID).Status; got != StatusStopped {
		t.Errorf("unbuilt status = %s, want stopped", got)
	}
}

func TestScheduler_MaxConcurrent(t *testing.T) {
	e := newSchedEnv(t)
	e.s.SetMaxConcurrent(2)
	var now, peak atomic.Int32
	Register(Action{ID: "test.slow", Label: "slow", Run: func(context.Context) error {
		n := now.Add(1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		time.Sleep(300 * time.Millisecond)
		now.Add(-1)
		return nil
	}})
	for range 3 {
		e.cron(Cron{ActionID: "test.slow"})
	}
	e.tick()
	if peak.Load() != 2 {
		t.Errorf("peak concurrent runs = %d, want 2", peak.Load())
	}
}

func TestScheduler_RunNow(t *testing.T) {
	e := newSchedEnv(t)
	release := make(chan struct{})
	Register(Action{ID: "test.block", Label: "block", Run: func(context.Context) error { <-release; return nil }})
	c := e.cron(Cron{ActionID: "test.block", Status: StatusDeactivated})
	id, err := e.s.RunNow(context.Background(), c)
	if err != nil || id == uuid.Nil {
		t.Fatalf("RunNow = %v, %v", id, err)
	}
	if _, err := e.s.RunNow(context.Background(), c); !errors.Is(err, ErrRunning) {
		t.Errorf("second RunNow = %v, want ErrRunning", err)
	}
	close(release)
	e.s.wg.Wait()
	if runs, failed, _ := e.history(c.ID); runs != 1 || failed != 0 {
		t.Errorf("runs %d failed %d, want 1 ok", runs, failed)
	}
}

// A code cron whose code changed since its build must not run the old build,
// whatever its status (Execute now ignores status).
func TestScheduler_StaleBuildRefused(t *testing.T) {
	e := newSchedEnv(t)
	e.s.UseCode(NewRunner(&fakeAPI{}), nil)
	bin := wat(t, "", `(nop)`)
	c := e.cron(Cron{Kind: KindCode, Code: "package main // edited", BuildStatus: BuildStale, Status: StatusStopped})
	if _, err := orm.MustRepo[CronBuild](e.db).Create(context.Background(),
		CronBuild{BaseModel: model.BaseModel{TenantID: e.tenant}, CronID: c.ID, SourceHash: "hash-of-the-old-code", Wasm: bin, Size: len(bin)}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.RunNow(context.Background(), c); err != nil {
		t.Fatal(err)
	}
	e.s.wg.Wait()
	_, failed, logPath := e.history(c.ID)
	out, _ := os.ReadFile(logPath)
	if failed != 1 || !strings.Contains(string(out), "changed since its last build") {
		t.Errorf("stale build: failed %d, log %q", failed, out)
	}
}
