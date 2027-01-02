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

// legacyRenames are the tables accounting.MigrateLegacySale renames on an
// upgrade: an upgraded database carries them as legacy_*, a fresh reference
// database still carries the original names. The rename is intentional, so
// the diff compares under the original names instead of reporting every
// column as missing.
var legacyRenames = map[string]string{
	"legacy_invoice":           "invoice",
	"legacy_sale_line":         "sale_line",
	"legacy_sale_line_tax":     "sale_line_tax",
	"legacy_invoice_recipient": "invoice_recipient",
	"legacy_sale_tax":          "sale_tax",
	"legacy_product_tax":       "product_tax",
}

// normalizeLegacy maps an upgraded schema's legacy_* tables back to their
// original names, in keys (column:/constraint:/trigger:) and in index
// definitions, so it can be compared with a fresh reference schema.
func normalizeLegacy(got Schema) Schema {
	out := make(Schema, len(got))
	for k, v := range got {
		for legacy, orig := range legacyRenames {
			for _, prefix := range []string{"column:", "constraint:", "trigger:"} {
				if rest, ok := strings.CutPrefix(k, prefix); ok {
					if name, _, cut := strings.Cut(rest, "."); cut && name == legacy {
						k = prefix + orig + rest[len(name):]
					}
				}
			}
			v = strings.ReplaceAll(v, "ON "+legacy, "ON "+orig)
			v = strings.ReplaceAll(v, "ON ONLY "+legacy, "ON ONLY "+orig)
			v = strings.ReplaceAll(v, "ON public."+legacy, "ON public."+orig)
			v = strings.ReplaceAll(v, "ON ONLY public."+legacy, "ON ONLY public."+orig)
		}
		out[k] = v
	}
	return out
}

// DiffSchemas compares an upgraded schema (got) with a fresh reference (ref).
func DiffSchemas(ref, got Schema) Diff {
	got = normalizeLegacy(got)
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
