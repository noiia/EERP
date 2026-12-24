package cron

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"core/internal/auth"
	"core/internal/chatter"
	"core/internal/common"
	"core/internal/notify"
	"core/orm"

	"github.com/google/uuid"
	"go.uber.org/zap"
)

// pollInterval is how often the scheduler checks for due crons — a minute,
// cron's traditional granularity (docs/adr/ADR-016-cron-scheduler.md); a
// one-shot ExecutionDate a minute early or late is not meaningfully
// different from crontab's own minute resolution.
const pollInterval = time.Minute

// Scheduler polls for due Cron rows, runs each one's registered Action as
// its configured RunAsUserID (permission-checked first), and records one
// CronHistory row + log file per attempt. One Scheduler runs process-wide,
// across every tenant — unlike an HTTP request, a background loop has no
// caller identity to scope a query to, so it queries every tenant's due
// rows in one pass and carries each row's own TenantID through to its
// history/log/chatter writes.
type Scheduler struct {
	db        *orm.DB
	crons     *orm.Repository[Cron]
	histories *orm.Repository[CronHistory]
	users     *auth.UserRepository
	perms     *auth.PermissionRepository
	chatter   *chatter.Repository
	logDir    string
	notifier  Notifier
	runner    *Runner       // nil: code crons fail (no runner wired)
	settings  SettingsStore // the cron.limits setting; nil = defaults
	sem       chan struct{} // bounds concurrent runs (cron_max_concurrent)

	mu      sync.Mutex
	running map[uuid.UUID]bool // crons running in this process
	wg      sync.WaitGroup
}

// ErrRunning: the cron is already running in this process (Execute now → 409).
var ErrRunning = errors.New("cron: already running")

// UseCode wires the WASM runner and the limits setting for code crons.
func (s *Scheduler) UseCode(r *Runner, settings SettingsStore) { s.runner, s.settings = r, settings }

// SetMaxConcurrent bounds how many crons run at once (≤ 0 → 4). Call before Run.
func (s *Scheduler) SetMaxConcurrent(n int) {
	if n <= 0 {
		n = 4
	}
	s.sem = make(chan struct{}, n)
}

// Notifier is what the scheduler needs from internal/notify.
type Notifier interface {
	Start(ctx context.Context, tenant uuid.UUID, a notify.Activity) (*notify.Run, error)
	Personal(ctx context.Context, tenant, user uuid.UUID, m notify.Message) (notify.Notification, error)
}

// SetNotifier makes every run a "cron" activity (nil = none, the default).
func (s *Scheduler) SetNotifier(n Notifier) { s.notifier = n }

// NewScheduler builds a Scheduler bound to db. logDir is Config.CronLogDir,
// already resolved to an absolute path by main.go.
func NewScheduler(db *orm.DB, users *auth.UserRepository, perms *auth.PermissionRepository, chatterRepo *chatter.Repository, logDir string) *Scheduler {
	return &Scheduler{
		db:        db,
		crons:     orm.MustRepo[Cron](db),
		histories: orm.MustRepo[CronHistory](db),
		users:     users,
		perms:     perms,
		chatter:   chatterRepo,
		logDir:    logDir,
		sem:       make(chan struct{}, 4),
		running:   map[uuid.UUID]bool{},
	}
}

// Run polls until ctx is canceled — call it in its own goroutine at
// startup (main.go). Each tick both runs due crons and sweeps expired
// history; the sweep is cheap (a handful of indexed rows in the expected
// deployment size) and idempotent, so piggybacking it on the same tick
// avoids a second ticker/goroutine for what is otherwise "one more thing to
// check every so often" (ponytail: a dedicated daily timer would be more
// precise about WHEN retention runs, but nothing here depends on that
// precision — add one if the sweep ever needs to avoid a specific busy
// window).
func (s *Scheduler) Run(ctx context.Context) {
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.tick(ctx)
		}
	}
}

func (s *Scheduler) tick(ctx context.Context) {
	due, err := s.claimDue(ctx)
	if err != nil {
		common.Logger.Error("cron: scheduler: claim due crons", zap.Error(err))
		return
	}
	for _, c := range due {
		if hist, err := s.begin(ctx, c); err == nil {
			s.launch(ctx, c, hist)
		}
	}
	if err := SweepHistory(ctx, s.db, s.logDir); err != nil {
		common.Logger.Error("cron: scheduler: retention sweep", zap.Error(err))
	}
}

// claimDue locks every due active cron not already running here (FOR UPDATE
// SKIP LOCKED, so two core processes never claim the same occurrence) and
// advances its execution_date — to the schedule's next occurrence after now
// (missed ones collapse into this run), or nil for a one-shot — before
// committing. The runs happen after the commit.
func (s *Scheduler) claimDue(ctx context.Context) ([]Cron, error) {
	var due []Cron
	err := orm.Transact(ctx, s.db, func(tx *orm.Tx) error {
		q := s.crons.SelectForUpdate().SkipLocked().
			Where(orm.Cond("status = $1", StatusActive)).
			Where(orm.Cond("execution_date IS NOT NULL")).
			Where(orm.Cond("execution_date <= $1", time.Now()))
		if ids := s.runningIDs(); len(ids) > 0 {
			q = q.Where(orm.Cond("NOT (id = ANY($1))", ids))
		}
		rows, err := q.All(ctx, tx)
		if err != nil {
			return err
		}
		for i := range rows {
			next := nextExecution(rows[i], time.Now())
			if _, err := s.crons.UpdateQuery().Set("execution_date", next).
				Where(orm.Cond("id = $1", rows[i].ID)).Exec(ctx, tx); err != nil {
				return err
			}
			rows[i].ExecutionDate = next
		}
		due = rows
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("cron: claim due crons: %w", err)
	}
	return due, nil
}

// nextExecution is a recurring cron's next occurrence after now, or nil
// (one-shot, or a schedule that no longer parses).
func nextExecution(c Cron, now time.Time) *time.Time {
	if c.Schedule == nil || *c.Schedule == "" {
		return nil
	}
	tz := ""
	if c.Timezone != nil {
		tz = *c.Timezone
	}
	next, err := NextRun(*c.Schedule, tz, now)
	if err != nil {
		return nil
	}
	return &next
}

func (s *Scheduler) runningIDs() []uuid.UUID {
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := make([]uuid.UUID, 0, len(s.running))
	for id := range s.running {
		ids = append(ids, id)
	}
	return ids
}

// RunNow runs c at once, asynchronously ("Execute now"): its history row
// is created first and its id returned; the run itself waits for a slot
// like any scheduled one. ErrRunning when c is already running here.
func (s *Scheduler) RunNow(ctx context.Context, c Cron) (uuid.UUID, error) {
	ctx = context.WithoutCancel(ctx) // the request ends before the run
	hist, err := s.begin(ctx, c)
	if err != nil {
		return uuid.Nil, err
	}
	s.launch(ctx, c, hist)
	return hist.ID, nil
}

// begin marks c running and records its history row (not failed; execute
// flips it on failure).
func (s *Scheduler) begin(ctx context.Context, c Cron) (CronHistory, error) {
	s.mu.Lock()
	if s.running[c.ID] {
		s.mu.Unlock()
		return CronHistory{}, ErrRunning
	}
	s.running[c.ID] = true
	s.mu.Unlock()
	h := CronHistory{TenantID: c.TenantID, CronID: c.ID}
	h.ID = uuid.Must(uuid.NewV7())
	h.LogsFilepath = LogPath(s.logDir, c.TenantID, c.ID, h.ID)
	created, err := s.histories.Create(ctx, h)
	if err != nil {
		s.release(c.ID)
		common.Logger.Error("cron: could not record run history", zap.String("cron_id", c.ID.String()), zap.Error(err))
		return CronHistory{}, err
	}
	return created, nil
}

func (s *Scheduler) release(id uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.running, id)
}

// launch runs c in its own goroutine once a concurrency slot is free.
func (s *Scheduler) launch(ctx context.Context, c Cron, hist CronHistory) {
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer s.release(c.ID)
		s.sem <- struct{}{}
		defer func() { <-s.sem }()
		s.execute(ctx, c, hist)
	}()
}

// execute runs one cron and completes its history row, log file, activity
// and — on failure — the run-as user's notification and a chatter "log"
// message on the cron with the reason.
func (s *Scheduler) execute(ctx context.Context, c Cron, hist CronHistory) {
	start := time.Now()
	var logLines []string
	logf := func(format string, args ...any) {
		logLines = append(logLines, fmt.Sprintf("[%s] ", time.Now().Format(time.RFC3339))+fmt.Sprintf(format, args...))
	}

	var run *notify.Run
	if s.notifier != nil {
		var err error
		run, err = s.notifier.Start(ctx, c.TenantID, notify.Activity{
			Category: "cron", Title: c.Name, Link: "/cron/" + c.ID.String(), Indeterminate: true,
		})
		if err != nil {
			common.Logger.Warn("cron: start activity", zap.Error(err))
		}
	}

	runErr := s.attempt(ctx, c, logf)
	failed := runErr != nil
	if failed {
		s.postChatterError(ctx, c, runErr.Error())
	}

	if run != nil {
		var activityErr error
		if failed {
			activityErr = fmt.Errorf("the run failed — see its log")
		}
		run.Finish(activityErr, "", nil)
		if failed && c.RunAsUserID != nil {
			_, _ = s.notifier.Personal(ctx, c.TenantID, *c.RunAsUserID, notify.Message{
				Category: "cron", Title: "Scheduled action failed: " + c.Name, Link: "/cron/" + c.ID.String(),
			})
		}
	}

	var content strings.Builder
	what := "action: " + c.ActionID
	if c.Kind == KindCode {
		what = "kind: code"
	}
	_, _ = fmt.Fprintf(&content, "cron: %s (%s)\n%s\nstarted: %s\n\n", c.Name, c.ID, what, start.Format(time.RFC3339))
	for _, line := range logLines {
		content.WriteString(line + "\n")
	}
	if err := WriteLog(hist.LogsFilepath, content.String()); err != nil {
		common.Logger.Error("cron: could not write run log", zap.String("cron_id", c.ID.String()), zap.Error(err))
	}
	if failed {
		if _, err := s.histories.UpdateQuery().Set("failed", true).Where(orm.Cond("id = $1", hist.ID)).Exec(ctx, s.db); err != nil {
			common.Logger.Error("cron: could not record run failure", zap.String("cron_id", c.ID.String()), zap.Error(err))
		}
	}
}

// stop sets an active cron to stopped: it can't run as it is (its action
// vanished, or its code has no build).
func (s *Scheduler) stop(ctx context.Context, c Cron) {
	if s.crons == nil {
		return
	}
	if _, err := s.crons.UpdateQuery().Set("status", StatusStopped).
		Where(orm.Cond("id = $1", c.ID)).Where(orm.Cond("status = $1", StatusActive)).Exec(ctx, s.db); err != nil {
		common.Logger.Error("cron: could not stop cron", zap.String("cron_id", c.ID.String()), zap.Error(err))
	}
}

// attempt runs the cron's action end to end, writing each step's outcome
// through logf, and reports whether the run failed. Split out from runOne
// so every failure path (unknown action, no run-as user, missing
// permission, the action's own error) funnels through ONE place that both
// logs and — for the permission case specifically — tells the user which
// action they lack rights for (the request's own wording), via a chatter
// "log" entry on the cron record: the scheduler has no live HTTP caller to
// return an error to, so the record's own activity feed (already the
// engine's channel for "system told me something about this record," see
// core-front/CLAUDE.md's Form chatter panel row) is the natural place a
// user actually looking at this cron will see it.
func (s *Scheduler) attempt(ctx context.Context, c Cron, logf func(string, ...any)) error {
	fail := func(format string, args ...any) error {
		err := fmt.Errorf(format, args...)
		logf("ERROR: %v", err)
		return err
	}
	var action Action
	if c.Kind != KindCode {
		var ok bool
		if action, ok = Get(c.ActionID); !ok {
			s.stop(ctx, c)
			return fail("unknown action_id %q", c.ActionID)
		}
	}
	if c.RunAsUserID == nil {
		return fail("no run_as_user configured")
	}
	user, err := s.users.FindByID(ctx, *c.RunAsUserID)
	if err != nil {
		return fail("run_as_user %s not found: %v", *c.RunAsUserID, err)
	}

	if c.Kind == KindCode {
		return s.attemptCode(ctx, c, user, logf, fail)
	}

	if action.RequiredPermission != "" {
		roles, err := s.users.FindRoleNames(ctx, user.ID)
		if err != nil {
			return fail("could not resolve roles for %s: %v", user.Email, err)
		}
		ok, err := s.perms.Has(ctx, roles, action.RequiredPermission)
		if err != nil {
			return fail("permission check failed: %v", err)
		}
		if !ok {
			return fail("%s does not have the rights to run action %q (%s) — missing permission %q",
				user.Email, action.Label, action.ID, action.RequiredPermission)
		}
	}

	logf("running action %q as %s", action.ID, user.Email)
	if err := action.Run(ctx); err != nil {
		return fail("%v", err)
	}
	logf("ok")
	return nil
}

// SourceHash is the sha256 hex a build records of the code it compiled.
func SourceHash(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

// attemptCode runs a code cron's last successful build in the WASM runner,
// under the workspace's limits; its API calls run as user.
func (s *Scheduler) attemptCode(ctx context.Context, c Cron, user auth.Users, logf func(string, ...any), fail func(string, ...any) error) error {
	if s.runner == nil {
		return fail("code crons are not available on this server")
	}
	build, err := orm.MustRepo[CronBuild](s.db).FindOne(ctx,
		orm.Cond("tenant_id = $1", c.TenantID), orm.Cond("cron_id = $1", c.ID))
	if err != nil {
		s.stop(ctx, c)
		return fail("no successful build: build the code first")
	}
	if build.SourceHash != SourceHash(c.Code) {
		s.stop(ctx, c)
		return fail("the code changed since its last build: build it again")
	}
	lim := DefaultLimits()
	if s.settings != nil {
		if lim, err = LoadLimits(ctx, s.settings, c.TenantID); err != nil {
			return fail("could not read the cron limits: %v", err)
		}
	}
	logf("running code as %s (%d MB, %d s, %d API calls)", user.Email, lim.MemoryMB, lim.TimeoutSeconds, lim.MaxAPICalls)
	if err := s.runner.Run(ctx, c, build.Wasm, build.SourceHash, lim, logf); err != nil {
		return fail("%v", err)
	}
	logf("ok")
	return nil
}

// postChatterError posts a "system told the user about this cron" entry on
// the cron's own activity feed. Best-effort: a chatter write failing must
// never mask the run's own recorded outcome (the CronHistory row/log
// already carry it regardless).
func (s *Scheduler) postChatterError(ctx context.Context, c Cron, message string) {
	if s.chatter == nil || c.RunAsUserID == nil {
		return
	}
	user, err := s.users.FindByID(ctx, *c.RunAsUserID)
	if err != nil {
		return
	}
	_, err = s.chatter.Create(ctx, chatter.ChatterMessage{
		TenantID: c.TenantID, TableName: "cron", RecordID: c.ID,
		AuthorID: user.ID, AuthorEmail: user.Email,
		Kind: "log", Body: message,
	})
	if err != nil {
		common.Logger.Warn("cron: could not post run-error chatter message", zap.Error(err))
	}
}
