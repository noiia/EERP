package domain

import (
	"fmt"
	"sort"
	"strings"
)

// Schema is a normalized catalog snapshot: object key -> definition. Keys look
// like "column:users.email"; a "notvalid:<table>.<constraint>" key marks a
// constraint left NOT VALID. Definitions carry no ordinal positions, so two
// databases compare order-insensitively.
type Schema map[string]string

const notValidPrefix = "notvalid:"

// Diff is one-directional: Extra objects in the upgraded schema are tolerated.
// NotValid lists constraints left NOT VALID (a module validates its checks
// best-effort, so an old violating row keeps one unvalidated): a warning only.
type Diff struct{ Missing, Changed, Extra, NotValid []string }

// Failed reports drift that matters: something absent or different. Extras are fine
// (an old database may carry search indexes or columns a fresh one lacks).
func (d Diff) Failed() bool { return len(d.Missing)+len(d.Changed) > 0 }

// DiffSchemas compares an upgraded schema (got) with a fresh reference (ref).
func DiffSchemas(ref, got Schema) Diff {
	var d Diff
	for k, g := range got {
		if c, ok := strings.CutPrefix(k, notValidPrefix); ok {
			d.NotValid = append(d.NotValid, "constraint:"+c)
			continue
		}
		if _, ok := ref[k]; !ok {
			d.Extra = append(d.Extra, k)
		} else if want := ref[k]; g != want {
			d.Changed = append(d.Changed, fmt.Sprintf("%s: want %s got %s", k, want, g))
		}
	}
	for k := range ref {
		if _, ok := got[k]; !ok && !strings.HasPrefix(k, notValidPrefix) {
			d.Missing = append(d.Missing, k)
		}
	}
	for _, s := range [][]string{d.Missing, d.Changed, d.Extra, d.NotValid} {
		sort.Strings(s)
	}
	return d
}
