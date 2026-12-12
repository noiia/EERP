// Package jobs runs EERP's fixed background loops (quote expiry, presence sweep,
// event reminders…) the same way: a ticker, an optional run at start, a uniform
// log line on failure, and panic recovery, so one bad run never kills the process
// and the job simply runs again at its next tick. Started from App.Run; a loop
// with its own timing rules (adaptive retry, shutdown handshake) keeps its own.
package jobs

import (
	"context"
	"runtime/debug"
	"time"

	"core/internal/common"

	"go.uber.org/zap"
)

type Job struct {
	Name       string
	Every      time.Duration
	RunAtStart bool
	// Run does one pass; an error is logged (unless ctx is done) and the job continues.
	Run func(ctx context.Context, now time.Time) error
}

// Start runs j in its own goroutine until ctx is done.
func Start(ctx context.Context, j Job) {
	go func() {
		if j.RunAtStart {
			once(ctx, j, time.Now())
		}
		t := time.NewTicker(j.Every)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-t.C:
				once(ctx, j, now)
			}
		}
	}()
}

func once(ctx context.Context, j Job, now time.Time) {
	defer func() {
		if r := recover(); r != nil {
			common.Logger.Error("job panicked", zap.String("job", j.Name), zap.Any("panic", r), zap.ByteString("stack", debug.Stack()))
		}
	}()
	if err := j.Run(ctx, now); err != nil && ctx.Err() == nil {
		common.Logger.Warn("job failed", zap.String("job", j.Name), zap.Error(err))
	}
}
