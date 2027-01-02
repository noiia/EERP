package accounting

import (
	"context"
	"fmt"
	"time"

	"core/orm"

	"github.com/google/uuid"
)

// Move numbers are never typed: a posted move gets the next number of its
// kind's sequence — "INV-2026-0001", "BILL-2026-0001" — one sequence per
// tenant, company and year, restarting at 1 each January. Numbers are
// minted at post, not at create, so a draft carries no number.
//
// sequenceKinds maps a sequence kind to its number prefix. Other modules
// that want their own numbering register their kind here by adding an
// entry; NextNumber rejects any kind not in the map.
var sequenceKinds = map[string]string{
	"out_invoice": "INV",
	"out_refund":  "RINV",
	"in_invoice":  "BILL",
	"in_refund":   "RBILL",
}

// NextNumber takes the next number of kind's sequence for (tenant, company)
// in at's year. One atomic statement: concurrent calls never get the same
// number. The sequence starts at 1 — accounting numbers only ever come
// from this sequence, never from documents typed before it existed.
func NextNumber(ctx context.Context, ex orm.Executor, tenant, company uuid.UUID, kind string, at time.Time) (string, error) {
	prefix, ok := sequenceKinds[kind]
	if !ok {
		return "", fmt.Errorf("accounting: unknown sequence %q", kind)
	}
	year := at.Year()
	var n int
	err := ex.QueryRow(ctx, `
		INSERT INTO account_sequence (tenant_id, company_id, kind, year, last)
		VALUES ($1, $2, $3, $4, 1)
		ON CONFLICT (tenant_id, company_id, kind, year)
		DO UPDATE SET last = account_sequence.last + 1
		RETURNING last`, tenant, company, kind, year).Scan(&n)
	if err != nil {
		return "", fmt.Errorf("accounting: next %s number: %w", kind, err)
	}
	return formatNumber(prefix, year, n), nil
}

// formatNumber is "<prefix>-<year>-<n, 4 digits at least>".
func formatNumber(prefix string, year, n int) string {
	return fmt.Sprintf("%s-%d-%04d", prefix, year, n)
}
