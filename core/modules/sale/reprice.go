package sale

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"core/internal/auth"
	"core/internal/settings"
	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
)

// repriceDocument re-prices every unlocked line of a DRAFT quote or invoice
// from today's price lists (as of its pricing day) and rolls its totals up
// again. A document that is no longer a draft is left alone: its prices are
// a commitment.
func repriceDocument(ctx context.Context, tx *orm.Tx, k docKind, tenant, id uuid.UUID, now time.Time, taxIncluded bool) error {
	if k.table == quoteKind.table {
		return repriceQuote(ctx, tx, tenant, id, now, taxIncluded)
	}
	return repriceInvoice(ctx, tx, tenant, id, now, taxIncluded)
}

func repriceQuote(ctx context.Context, tx *orm.Tx, tenant, id uuid.UUID, now time.Time, taxIncluded bool) error {
	quotes := orm.MustRepo[Quote](tx)
	q, err := findOwned(ctx, quotes, id, tenant)
	if err != nil || q.Status != "draft" {
		return err
	}
	doc := docPricingOf(q.CustomerID, q.PricingDate, q.DeliveryDate, now)
	repo := orm.MustRepo[QuoteLine](tx)
	lines, err := repo.FindAll(ctx, orm.Cond("quote_id = $1 AND tenant_id = $2", id, tenant))
	if err != nil {
		return err
	}
	for i, l := range lines {
		productID, base, ok, err := basePrice(ctx, tx, tenant, l.VariantID)
		if err != nil {
			return err
		}
		if !ok {
			continue // product gone: the line keeps its price
		}
		l.UnitPrice = base
		if err := priceLine(ctx, tx, tenant, doc, productID, l.VariantID, l.Quantity, &l.UnitPrice, &l.PriceListID); err != nil {
			return err
		}
		taxes, err := quoteLineTaxes(ctx, tx, tenant, l.ID)
		if err != nil {
			return err
		}
		l.Subtotal, l.Total = ComputeLineTotal(l.Quantity*l.UnitPrice, taxes, taxIncluded)
		if _, err := repo.Update(ctx, l, l.ID); err != nil {
			return err
		}
		lines[i] = l
	}
	subtotal, taxAmount, total := sumQuoteLines(lines)
	q.Subtotal, q.TaxAmount, q.Total = &subtotal, &taxAmount, &total
	_, err = quotes.Update(ctx, q, id)
	return err
}

func repriceInvoice(ctx context.Context, tx *orm.Tx, tenant, id uuid.UUID, now time.Time, taxIncluded bool) error {
	invoices := orm.MustRepo[Invoice](tx)
	inv, err := findOwned(ctx, invoices, id, tenant)
	if err != nil || inv.Status != "draft" {
		return err
	}
	doc := docPricingOf(inv.CustomerID, inv.PricingDate, inv.DeliveryDate, now)
	repo := orm.MustRepo[SaleLine](tx)
	links := orm.MustRepo[SaleLineTax](tx)
	taxRepo := orm.MustRepo[SaleTax](tx)
	lines, err := repo.FindAll(ctx, orm.Cond("invoice_id = $1 AND tenant_id = $2", id, tenant))
	if err != nil {
		return err
	}
	for i, l := range lines {
		if l.PriceLocked != nil && *l.PriceLocked {
			continue
		}
		productID, base, ok, err := basePrice(ctx, tx, tenant, l.VariantID)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		l.UnitPrice = base
		if err := priceLine(ctx, tx, tenant, doc, productID, l.VariantID, l.Quantity, &l.UnitPrice, &l.PriceListID); err != nil {
			return err
		}
		linked, err := links.FindAll(ctx, orm.Cond("sale_line_id = $1 AND tenant_id = $2", l.ID, tenant))
		if err != nil {
			return err
		}
		ids := make([]uuid.UUID, len(linked))
		for j, link := range linked {
			ids[j] = link.SaleTaxID
		}
		taxes, err := ResolveTaxes(ctx, taxRepo, tenant, ids)
		if err != nil {
			return err
		}
		l.Subtotal, l.Total = ComputeLineTotal(l.Quantity*l.UnitPrice, taxes, taxIncluded)
		if _, err := repo.Update(ctx, l, l.ID); err != nil {
			return err
		}
		lines[i] = l
	}
	subtotal, taxAmount, total := sumLines(lines)
	inv.Subtotal, inv.TaxAmount, inv.Total = &subtotal, &taxAmount, &total
	_, err = invoices.Update(ctx, inv, id)
	return err
}

// basePrice is a variant's catalog price and its product; ok is false when
// the variant or its product no longer exists.
func basePrice(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID) (uuid.UUID, float64, bool, error) {
	variant, err := findOwned(ctx, orm.MustRepo[warehouse.ProductVariant](ex), variantID, tenant)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, 0, false, nil
	}
	if err != nil {
		return uuid.Nil, 0, false, err
	}
	product, err := findOwned(ctx, orm.MustRepo[warehouse.Product](ex), variant.ProductID, tenant)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, 0, false, nil
	}
	if err != nil {
		return uuid.Nil, 0, false, err
	}
	return product.ID, resolveUnitPrice(product, variant), true, nil
}

func (h *WorkflowHandler) taxIncluded(ctx context.Context, identity auth.Identity) (bool, error) {
	included, err := settings.ResolveTaxIncluded(ctx, h.settingsStore, h.companies, identity.TenantID, identity.UserID)
	if err != nil {
		return false, fmt.Errorf("sale: resolve tax mode: %w", err)
	}
	return included, nil
}

// reprice serves POST /api/v1/{quote|invoice}/:id/reprice ("Update prices").
func (h *WorkflowHandler) reprice(c *echo.Context, k docKind) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		s, err := status(ctx, tx, k, identity.TenantID, id)
		if err != nil {
			return err
		}
		if s != "draft" {
			return refuse(http.StatusConflict, "NOT_DRAFT", fmt.Sprintf("Only a draft %s can have its prices updated.", k.label))
		}
		included, err := h.taxIncluded(ctx, identity)
		if err != nil {
			return err
		}
		return repriceDocument(ctx, tx, k, identity.TenantID, id, time.Now(), included)
	})
	if err != nil {
		return reply(c, err)
	}
	return h.answer(c, k, identity.TenantID, id, nil)
}

// RepriceQuote handles POST /api/v1/quote/:id/reprice.
func (h *WorkflowHandler) RepriceQuote(c *echo.Context) error { return h.reprice(c, quoteKind) }

// RepriceInvoice handles POST /api/v1/invoice/:id/reprice.
func (h *WorkflowHandler) RepriceInvoice(c *echo.Context) error { return h.reprice(c, invoiceKind) }

// pricingSnapshot is a document's pricing inputs as one comparable string
// ("" when it doesn't exist).
func pricingSnapshot(ctx context.Context, ex orm.Executor, k docKind, tenant, id uuid.UUID) (string, error) {
	var snap string
	// #nosec G201 — table names come from docKind constants.
	err := ex.QueryRow(ctx, fmt.Sprintf(`SELECT concat_ws('|', customer_id::text, delivery_date::text, COALESCE(pricing_date, 'now'))
		FROM %s WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, k.table), id, tenant).Scan(&snap)
	if errors.Is(err, orm.ErrNotFound) {
		return "", nil
	}
	return snap, err
}

// badPricingDate refuses a pricing_date other than now/delivery (or null).
func badPricingDate(body map[string]any) error {
	v, ok := body["pricing_date"]
	if !ok || v == nil || v == "now" || v == "delivery" {
		return nil
	}
	return refuse(http.StatusUnprocessableEntity, "VALIDATION_ERROR", "pricing_date must be now or delivery.")
}

// RecalculateQuote handles POST /api/v1/quote/:id/recalculate: every line
// takes its variant's current taxes and is recomputed, prices unchanged — for
// a quote already sent with taxes that have changed since (a draft is
// recomputed on its own). A line whose variant is gone keeps its taxes.
func (h *WorkflowHandler) RecalculateQuote(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	included, err := h.taxIncluded(ctx, identity)
	if err != nil {
		return reply(c, err)
	}
	err = orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		if _, err := status(ctx, tx, quoteKind, identity.TenantID, id); err != nil {
			return err
		}
		return retaxQuote(ctx, tx, identity.TenantID, id, included)
	})
	if err != nil {
		return reply(c, err)
	}
	return h.answer(c, quoteKind, identity.TenantID, id, nil)
}

func retaxQuote(ctx context.Context, tx *orm.Tx, tenant, id uuid.UUID, taxIncluded bool) error {
	repo := orm.MustRepo[QuoteLine](tx)
	lines, err := repo.FindAll(ctx, orm.Cond("quote_id = $1 AND tenant_id = $2", id, tenant))
	if err != nil {
		return err
	}
	for i, l := range lines {
		var taxes []SaleTax
		productID, _, ok, err := basePrice(ctx, tx, tenant, l.VariantID)
		if err != nil {
			return err
		}
		if ok {
			taxes, err = relinkQuoteLineTaxes(ctx, tx, tenant, l.ID, productID, l.VariantID)
		} else {
			taxes, err = quoteLineTaxes(ctx, tx, tenant, l.ID)
		}
		if err != nil {
			return err
		}
		l.Subtotal, l.Total = ComputeLineTotal(l.Quantity*l.UnitPrice, taxes, taxIncluded)
		if _, err := repo.Update(ctx, l, l.ID); err != nil {
			return err
		}
		lines[i] = l
	}
	quotes := orm.MustRepo[Quote](tx)
	q, err := findOwned(ctx, quotes, id, tenant)
	if err != nil {
		return err
	}
	subtotal, taxAmount, total := sumQuoteLines(lines)
	q.Subtotal, q.TaxAmount, q.Total = &subtotal, &taxAmount, &total
	_, err = quotes.Update(ctx, q, id)
	return err
}

// TaxCheckQuote handles POST /api/v1/quote/:id/tax_check: the lines (variant
// names) whose quoted taxes differ from their variant's current ones — what
// Accept will keep and log, asked first so the confirmation can say so.
func (h *WorkflowHandler) TaxCheckQuote(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, err := pathID(c)
	if err != nil {
		return reply(c, err)
	}
	if _, err := status(ctx, h.db, quoteKind, identity.TenantID, id); err != nil {
		return reply(c, err)
	}
	lines, err := orm.MustRepo[QuoteLine](h.db).FindAll(ctx, orm.Cond("quote_id = $1 AND tenant_id = $2", id, identity.TenantID))
	if err != nil {
		return reply(c, err)
	}
	changed := []string{}
	for _, l := range lines {
		taxes, err := quoteLineTaxes(ctx, h.db, identity.TenantID, l.ID)
		if err != nil {
			return reply(c, err)
		}
		differs, err := taxesChanged(ctx, h.db, identity.TenantID, l.VariantID, taxes)
		if err != nil {
			return reply(c, err)
		}
		if differs {
			changed = append(changed, l.VariantName)
		}
	}
	return h.answer(c, quoteKind, identity.TenantID, id, map[string]any{"changed": changed})
}
