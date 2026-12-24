// Package steps is the registry of data fixes the boot migration cannot derive.
// Every schema change that renames, drops or retypes, reshapes data, adds a
// constraint old rows may violate, or removes a one-time backfill adds one here.
package steps

import "core/tools/eerp-upgrade/internal/domain"

// All is empty so far. Example:
//
//	var All = []domain.Step{{Release: "0.180.0", Pre: true, Name: "rename x to y", Run: renameXToY}}
var All []domain.Step
