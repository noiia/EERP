package jobs

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"core/internal/common"

	"go.uber.org/zap"
)

func TestMain(m *testing.M) {
	common.Logger = zap.NewNop()
	m.Run()
}

func TestStart_RunsAtStartThenEveryTick(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var n atomic.Int32
	done := make(chan struct{})
	Start(ctx, Job{Name: "t", Every: 10 * time.Millisecond, RunAtStart: true, Run: func(context.Context, time.Time) error {
		if n.Add(1) == 3 {
			close(done)
		}
		return nil
	}})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatalf("ran %d times", n.Load())
	}
}

func TestStart_NoRunAtStartWaitsForTheFirstTick(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var n atomic.Int32
	Start(ctx, Job{Name: "t", Every: time.Hour, Run: func(context.Context, time.Time) error { n.Add(1); return nil }})
	time.Sleep(30 * time.Millisecond)
	if n.Load() != 0 {
		t.Fatalf("ran before its first tick: %d", n.Load())
	}
}

// A panicking or failing run is logged and the job runs again at its next tick.
func TestStart_SurvivesPanicsAndErrors(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var n atomic.Int32
	done := make(chan struct{})
	Start(ctx, Job{Name: "t", Every: 10 * time.Millisecond, RunAtStart: true, Run: func(context.Context, time.Time) error {
		switch n.Add(1) {
		case 1:
			panic("boom")
		case 2:
			return errors.New("bad")
		case 3:
			close(done)
		}
		return nil
	}})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatalf("stopped after %d runs", n.Load())
	}
}

func TestStart_StopsWithTheContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var n atomic.Int32
	Start(ctx, Job{Name: "t", Every: 5 * time.Millisecond, Run: func(context.Context, time.Time) error { n.Add(1); return nil }})
	time.Sleep(30 * time.Millisecond)
	cancel()
	time.Sleep(20 * time.Millisecond)
	before := n.Load()
	time.Sleep(30 * time.Millisecond)
	if n.Load() != before {
		t.Fatalf("still running after cancel: %d -> %d", before, n.Load())
	}
}
