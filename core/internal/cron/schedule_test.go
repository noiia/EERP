package cron

import (
	"testing"
	"time"
)

func TestNextRun(t *testing.T) {
	paris, _ := time.LoadLocation("Europe/Paris")
	cases := []struct {
		name, schedule, tz string
		after, want        time.Time
	}{
		{"weekday morning, Paris", "0 6 * * 1-5", "Europe/Paris",
			time.Date(2026, 12, 4, 7, 0, 0, 0, paris), time.Date(2026, 12, 7, 6, 0, 0, 0, paris)},
		{"descriptor, empty timezone is UTC", "@daily", "",
			time.Date(2026, 12, 4, 7, 0, 0, 0, time.UTC), time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := NextRun(c.schedule, c.tz, c.after)
			if err != nil {
				t.Fatal(err)
			}
			if !got.Equal(c.want) {
				t.Errorf("NextRun = %s, want %s", got, c.want)
			}
		})
	}
}

func TestValidateSchedule(t *testing.T) {
	cases := []struct {
		name, schedule, tz string
		ok                 bool
	}{
		{"valid", "0 6 * * 1-5", "Europe/Paris", true},
		{"descriptor", "@hourly", "", true},
		{"empty schedule is one-shot", "", "", true},
		{"minute out of range", "61 * * * *", "", false},
		{"unknown timezone", "@daily", "Mars/Olympus", false},
		{"seconds field refused", "0 0 6 * * *", "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if err := ValidateSchedule(c.schedule, c.tz); (err == nil) != c.ok {
				t.Errorf("ValidateSchedule(%q, %q) = %v, want ok=%v", c.schedule, c.tz, err, c.ok)
			}
		})
	}
}
