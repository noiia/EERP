// Package steps is the registry of data fixes the boot migration cannot derive.
// Every schema change that renames, drops or retypes, reshapes data, adds a
// constraint old rows may violate, or removes a one-time backfill adds one here.
package steps

import (
	"core/modules/accounting"
	"core/tools/eerp-upgrade/internal/domain"
)

var All = []domain.Step{{Release: "0.254.0", Name: "accounting: move sale invoices", Run: accounting.MigrateLegacySale}}
