package accounting

import (
	"context"
	"fmt"
	"sort"

	"core/orm"

	"github.com/google/uuid"
)

// ResolveTaxes loads the AccountTax each id points at in ONE query,
// returned in ids order with duplicates kept. A dangling id (the tax was
// deleted) is silently skipped rather than failing the whole computation —
// "best effort over a stale reference", same posture as sale's ResolveTaxes
// — and so is a tax of another tenant (FindAll adds the soft-delete guard).
func ResolveTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, ids []uuid.UUID) ([]AccountTax, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	found, err := orm.MustRepo[AccountTax](ex).FindAll(ctx, orm.Cond("id = ANY($1) AND tenant_id = $2", ids, tenant))
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]AccountTax, len(found))
	for _, t := range found {
		byID[t.ID] = t
	}
	out := make([]AccountTax, 0, len(ids))
	for _, id := range ids {
		if t, ok := byID[id]; ok {
			out = append(out, t)
		}
	}
	return out, nil
}

type taxLevel struct {
	rank        int
	rate, fixed float64
}

// taxLevels groups the taxes by rank, ascending.
func taxLevels(taxes []AccountTax) []taxLevel {
	byRank := map[int]*taxLevel{}
	level := func(rank int) *taxLevel {
		l, ok := byRank[rank]
		if !ok {
			l = &taxLevel{rank: rank}
			byRank[rank] = l
		}
		return l
	}
	for _, t := range taxes {
		l := level(t.Rank)
		if t.Kind == "fixed" {
			l.fixed += t.Amount
		} else {
			l.rate += t.Rate
		}
	}
	out := make([]taxLevel, 0, len(byRank))
	for _, l := range byRank {
		out = append(out, *l)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].rank < out[j].rank })
	return out
}

// ComputeLineTotal is the pure money math behind a line's own Subtotal/Total
// — pulled out so it's testable without a DB (see taxes_test.go). base is
// quantity × unit_price; taxes are the line's tax links, each a percentage or
// a flat fixed amount. Taxes cascade by ascending rank: each rank is computed
// on the base plus the taxes of the previous ranks; taxes sharing a rank share
// the same base and are summed.
//
// included selects which of base's two possible meanings applies:
//   - false (tax excluded): base is tax-free — total is base plus every
//     rank's tax on top of it ("100 + 20% tax" -> 120).
//   - true (tax included): base is the final, tax-inclusive price — total is
//     base, and subtotal is solved for backwards, highest rank first ("120
//     including 20% tax" stays 120, of which 100 is the pre-tax subtotal).
func ComputeLineTotal(base float64, taxes []AccountTax, included bool) (subtotal, total float64) {
	levels := taxLevels(taxes)
	if included {
		sub := base
		for i := len(levels) - 1; i >= 0; i-- {
			sub = (sub - levels[i].fixed) / (1 + levels[i].rate)
		}
		return sub, base
	}
	acc := base
	for _, l := range levels {
		acc = acc + acc*l.rate + l.fixed
	}
	return base, acc
}

// expectedTaxUse maps a move type to the type_tax_use its line taxes must
// carry: customer ("sale") taxes on out_* moves, vendor ("purchase") taxes
// on in_* moves. The second return is false for an unknown move type.
func expectedTaxUse(moveType string) (string, bool) {
	switch moveType {
	case "out_invoice", "out_refund":
		return "sale", true
	case "in_invoice", "in_refund":
		return "purchase", true
	default:
		return "", false
	}
}

// taxUseMatches reports whether tax may be attached to a move expecting use
// want. An empty type_tax_use counts as "sale": the column's DB default,
// which a generic create omitting the field stores as "" instead of
// applying the default.
func taxUseMatches(tax AccountTax, want string) bool {
	if tax.TypeTaxUse == "" {
		return want == "sale"
	}
	return tax.TypeTaxUse == want
}

// ProductTaxes returns a product's taxes for a move type: customer taxes
// (account_product_tax) for out_* moves, vendor taxes
// (account_product_supplier_tax) for in_* moves, in junction-row order.
// Both the junction row and the tax must be live and belong to tenant.
// Accounting uses product taxes only — unlike sale, there is no
// variant-level tax table.
func ProductTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, productID uuid.UUID, moveType string) ([]AccountTax, error) {
	var junction string
	switch moveType {
	case "out_invoice", "out_refund":
		junction = "account_product_tax"
	case "in_invoice", "in_refund":
		junction = "account_product_supplier_tax"
	default:
		return nil, fmt.Errorf("accounting: unknown move type %q", moveType)
	}
	// #nosec G201 — junction is chosen from the fixed switch above, never
	// from caller input.
	rows, err := ex.Query(ctx, `
		SELECT t.id, t.created_at, t.updated_at, t.deleted_at, t.tenant_id,
		       t.name, t.kind, t.rate, t.amount, t.type_tax_use, t.rank
		FROM `+junction+` j
		JOIN account_tax t ON t.id = j.tax_id
		WHERE j.product_id = $1 AND j.tenant_id = $2 AND t.tenant_id = $2
		  AND j.deleted_at IS NULL AND t.deleted_at IS NULL
		ORDER BY j.created_at, j.id`, productID, tenant)
	if err != nil {
		return nil, fmt.Errorf("accounting: product taxes: %w", err)
	}
	defer rows.Close()
	var out []AccountTax
	for rows.Next() {
		var tax AccountTax
		if err := rows.Scan(&tax.ID, &tax.CreatedAt, &tax.UpdatedAt, &tax.DeletedAt, &tax.TenantID,
			&tax.Name, &tax.Kind, &tax.Rate, &tax.Amount, &tax.TypeTaxUse, &tax.Rank); err != nil {
			return nil, fmt.Errorf("accounting: product taxes: %w", err)
		}
		out = append(out, tax)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("accounting: product taxes: %w", err)
	}
	return out, nil
}
