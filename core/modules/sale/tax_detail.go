package sale

import (
	"context"
	"net/http"
	"sort"

	"core/internal/auth"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// GET /api/v1/{quote|invoice}/:id/taxes: the document's taxes, rank by rank,
// with their exact bases and amounts — what the totals' hover shows under the
// rounded figures (ADR-052 cascade). Each line's taxes are recomputed forward
// from its stored, exact tax-excluded subtotal, so they add up to its stored
// total in either tax price mode.

// TaxDetail is one tax summed over the document's lines.
type TaxDetail struct {
	ID     uuid.UUID `json:"id"`
	Rank   int       `json:"rank"`
	Name   string    `json:"name"`
	Kind   string    `json:"kind"`
	Rate   float64   `json:"rate"`
	Amount float64   `json:"amount"` // a fixed tax's amount per line
	Lines  int       `json:"lines"`  // lines it applies to
	Base   float64   `json:"base"`   // the bases it was computed on, summed
	Tax    float64   `json:"tax"`    // what it adds, summed
}

// lineTaxDetails is what one line's taxes add, rank by rank: each rank on the
// subtotal plus the previous ranks' taxes, a rank's taxes sharing their base.
func lineTaxDetails(subtotal float64, taxes []SaleTax) []TaxDetail {
	sorted := append([]SaleTax(nil), taxes...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Rank < sorted[j].Rank })
	out := make([]TaxDetail, 0, len(sorted))
	acc := subtotal
	for i := 0; i < len(sorted); {
		base, added := acc, 0.0
		j := i
		for ; j < len(sorted) && sorted[j].Rank == sorted[i].Rank; j++ {
			t := sorted[j]
			tax := t.Amount
			if t.Kind != "fixed" {
				tax = base * t.Rate
			}
			added += tax
			out = append(out, TaxDetail{ID: t.ID, Rank: t.Rank, Name: t.Name, Kind: t.Kind, Rate: t.Rate, Amount: t.Amount, Lines: 1, Base: base, Tax: tax})
		}
		acc += added
		i = j
	}
	return out
}

// sumTaxDetails merges lines' details by tax, ordered by rank then name.
func sumTaxDetails(lines [][]TaxDetail) []TaxDetail {
	byID := map[uuid.UUID]*TaxDetail{}
	out := []*TaxDetail{}
	for _, details := range lines {
		for _, d := range details {
			if got, ok := byID[d.ID]; ok {
				got.Lines++
				got.Base += d.Base
				got.Tax += d.Tax
				continue
			}
			d := d
			byID[d.ID] = &d
			out = append(out, &d)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Rank != out[j].Rank {
			return out[i].Rank < out[j].Rank
		}
		return out[i].Name < out[j].Name
	})
	res := make([]TaxDetail, len(out))
	for i, d := range out {
		res[i] = *d
	}
	return res
}

// saleLineTaxes resolves an invoice line's own tax links.
func saleLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID) ([]SaleTax, error) {
	links, err := orm.MustRepo[SaleLineTax](ex).FindAll(ctx, orm.Cond("sale_line_id = $1 AND tenant_id = $2", lineID, tenant))
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, len(links))
	for i, l := range links {
		ids[i] = l.SaleTaxID
	}
	return ResolveTaxes(ctx, orm.MustRepo[SaleTax](ex), tenant, ids)
}

// TaxesQuote handles GET /api/v1/quote/:id/taxes.
func (h *WorkflowHandler) TaxesQuote(c *echo.Context) error { return h.taxes(c, quoteKind) }

// TaxesInvoice handles GET /api/v1/invoice/:id/taxes.
func (h *WorkflowHandler) TaxesInvoice(c *echo.Context) error { return h.taxes(c, invoiceKind) }

func (h *WorkflowHandler) taxes(c *echo.Context, k docKind) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	if _, err := status(ctx, h.db, k, identity.TenantID, id); err != nil {
		return reply(c, err)
	}
	type line struct {
		id              uuid.UUID
		subtotal, total float64
	}
	var lines []line
	resolve := saleLineTaxes
	if k.table == "quote" {
		resolve = quoteLineTaxes
		found, err := orm.MustRepo[QuoteLine](h.db).FindAll(ctx, orm.Cond("quote_id = $1 AND tenant_id = $2", id, identity.TenantID))
		if err != nil {
			return reply(c, err)
		}
		for _, l := range found {
			lines = append(lines, line{l.ID, l.Subtotal, l.Total})
		}
	} else {
		found, err := orm.MustRepo[SaleLine](h.db).FindAll(ctx, orm.Cond("invoice_id = $1 AND tenant_id = $2", id, identity.TenantID))
		if err != nil {
			return reply(c, err)
		}
		for _, l := range found {
			lines = append(lines, line{l.ID, l.Subtotal, l.Total})
		}
	}
	var subtotal, total float64
	details := make([][]TaxDetail, 0, len(lines))
	for _, l := range lines {
		taxes, err := resolve(ctx, h.db, identity.TenantID, l.id)
		if err != nil {
			return reply(c, err)
		}
		subtotal += l.subtotal
		total += l.total
		details = append(details, lineTaxDetails(l.subtotal, taxes))
	}
	return c.JSON(http.StatusOK, map[string]any{"subtotal": subtotal, "total": total, "taxes": sumTaxDetails(details)})
}
