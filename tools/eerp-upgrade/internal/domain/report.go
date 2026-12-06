package domain

import (
	"fmt"
	"strings"
	"time"
)

// Report is the outcome of an upgrade run.
type Report struct {
	In, Out, Target, Source string
	Diff                    Diff
	S3Objects               int
	Duration                time.Duration
}

func (r Report) String() string {
	src := r.Source
	if src == "" {
		src = "unknown (≥ " + Floor + ")"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Upgraded %s (%s) -> %s (%s) in %s, %d S3 objects copied\n",
		r.In, src, r.Out, r.Target, r.Duration.Round(time.Millisecond), r.S3Objects)
	for _, l := range []struct {
		prefix string
		items  []string
	}{
		{"ERROR missing: ", r.Diff.Missing},
		{"ERROR changed: ", r.Diff.Changed},
		{"warning extra: ", r.Diff.Extra},
		{"warning not validated (an existing row violates it): ", r.Diff.NotValid},
	} {
		for _, it := range l.items {
			b.WriteString(l.prefix + it + "\n")
		}
	}
	return b.String()
}
