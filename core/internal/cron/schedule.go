package cron

import (
	"fmt"
	"time"

	robfig "github.com/robfig/cron/v3"
)

// scheduleParser accepts the standard 5 fields plus @daily-style descriptors
// (no seconds field: the scheduler polls once a minute).
var scheduleParser = robfig.NewParser(robfig.Minute | robfig.Hour | robfig.Dom | robfig.Month | robfig.Dow | robfig.Descriptor)

func location(timezone string) (*time.Location, error) {
	if timezone == "" {
		return time.UTC, nil
	}
	loc, err := time.LoadLocation(timezone)
	if err != nil {
		return nil, fmt.Errorf("unknown timezone %q", timezone)
	}
	return loc, nil
}

// ValidateSchedule checks a schedule and its timezone. An empty schedule is
// valid: the cron runs once, at its execution date.
func ValidateSchedule(schedule, timezone string) error {
	if _, err := location(timezone); err != nil {
		return err
	}
	if schedule == "" {
		return nil
	}
	if _, err := scheduleParser.Parse(schedule); err != nil {
		return fmt.Errorf("invalid schedule %q: %w", schedule, err)
	}
	return nil
}

// NextRun is the first occurrence of schedule strictly after `after`, read
// in timezone (empty = UTC).
func NextRun(schedule, timezone string, after time.Time) (time.Time, error) {
	loc, err := location(timezone)
	if err != nil {
		return time.Time{}, err
	}
	s, err := scheduleParser.Parse(schedule)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid schedule %q: %w", schedule, err)
	}
	return s.Next(after.In(loc)), nil
}
