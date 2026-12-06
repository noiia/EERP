// Package domain holds the upgrade's rules, free of any I/O: which releases can be
// upgraded to which, how two schemas compare, which steps a target needs.
package domain

import (
	"fmt"
	"strconv"
	"strings"
)

// Floor is the oldest EERP release this tool knows how to upgrade from.
const Floor = "0.108.0"

// Normalize drops the tag's leading "v": "v0.170.0" and "0.170.0" are one release.
func Normalize(v string) string { return strings.TrimPrefix(v, "v") }

// release is X.Y.Z, plus whether it is a -pr.N build (ranks just below X.Y.Z)
// or an untagged dev build (newer than every release).
type release struct {
	n   [3]int
	pr  bool
	dev bool
}

func parse(s string) (release, error) {
	s = Normalize(s)
	if s == "dev" {
		return release{dev: true}, nil
	}
	bad := fmt.Errorf("unrecognised version %q", s)
	var r release
	core, suffix, hasSuffix := strings.Cut(s, "-")
	if hasSuffix {
		if !strings.HasPrefix(suffix, "pr.") {
			return r, bad
		}
		r.pr = true
	}
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return r, bad
	}
	for i, x := range parts {
		v, err := strconv.Atoi(x)
		if err != nil || v < 0 {
			return r, bad
		}
		r.n[i] = v
	}
	return r, nil
}

// Compare orders two releases (-1, 0, 1); "dev" is newer than any release.
func Compare(a, b string) (int, error) {
	ra, err := parse(a)
	if err != nil {
		return 0, err
	}
	rb, err := parse(b)
	if err != nil {
		return 0, err
	}
	switch {
	case ra.dev && rb.dev:
		return 0, nil
	case ra.dev:
		return 1, nil
	case rb.dev:
		return -1, nil
	}
	for i := range ra.n {
		if ra.n[i] != rb.n[i] {
			if ra.n[i] < rb.n[i] {
				return -1, nil
			}
			return 1, nil
		}
	}
	switch {
	case ra.pr == rb.pr:
		return 0, nil
	case ra.pr:
		return -1, nil
	}
	return 1, nil
}

// CheckTarget refuses a target older than Floor.
func CheckTarget(target string) error {
	c, err := Compare(target, Floor)
	if err != nil {
		return err
	}
	if c < 0 {
		return fmt.Errorf("target version %s is older than the oldest supported release %s", target, Floor)
	}
	return nil
}

// CheckRange refuses a target or input outside Floor..target. An empty input
// (a zip with no version.json) passes: its release is unknown.
func CheckRange(input, target string) error {
	if err := CheckTarget(target); err != nil {
		return err
	}
	if input == "" {
		return nil
	}
	if c, err := Compare(input, Floor); err != nil {
		return err
	} else if c < 0 {
		return fmt.Errorf("input version %s is older than the oldest supported release %s", input, Floor)
	}
	if c, err := Compare(input, target); err != nil {
		return err
	} else if c > 0 {
		return fmt.Errorf("input version %s is newer than target version %s", input, target)
	}
	return nil
}
