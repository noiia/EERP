package domain

import (
	"context"
	"sort"

	"core/orm"
)

// Step is a data fix a release needs that the boot migration cannot derive.
// Pre steps run on the restored database before the migration, post steps after.
// A step must be idempotent and detect from the schema whether it applies, since
// the input's own version may be unknown.
type Step struct {
	Release string // the release that introduced the need; the step runs for targets >= Release
	Pre     bool
	Name    string
	Run     func(ctx context.Context, db *orm.DB) error
}

// SelectSteps returns the pre or post steps of all with Release <= target, in Release order.
func SelectSteps(all []Step, target string, pre bool) []Step {
	var out []Step
	for _, s := range all {
		if s.Pre != pre {
			continue
		}
		if c, err := Compare(s.Release, target); err == nil && c <= 0 {
			out = append(out, s)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		c, _ := Compare(out[i].Release, out[j].Release)
		return c < 0
	})
	return out
}
