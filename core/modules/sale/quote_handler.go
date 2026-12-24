package sale

import (
	"context"
	"core/internal/httperr"
	"errors"
	"fmt"
	"net/http"
	"time"

	"core/internal/auth"
	"core/modules/warehouse"
	"core/orm"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/labstack/echo/v5"
)

// QuoteHandler mirrors Handler exactly (sale_line's Create/Update/Delete
// overrides), scoped to quote_line/Quote instead of sale_line/Invoice — see
// Handler's doc comment for why every mutation needs interception. Kept as a
// separate type rather than a generic over both document kinds: the two
// pairs are small, boring, and not sharing this indirection keeps each
// readable on its own.
type QuoteHandler struct {
	db       orm.Executor
	lines    *orm.Repository[QuoteLine]
	quotes   *orm.Repository[Quote]
	variants *orm.Repository[warehouse.ProductVariant]
	products *orm.Repository[warehouse.Product]
	uoms     *orm.Repository[warehouse.ProductUoms]
	// productTaxes/taxes resolve a product's taxes (product_tax.go).
	productTaxes *orm.Repository[ProductTax]
	taxes        *orm.Repository[SaleTax]
	// pricing: see Handler.pricing.
	pricing orm.Executor
}

// WithPriceLists makes the handler price lines from the price lists.
func (h *QuoteHandler) WithPriceLists(ex orm.Executor) *QuoteHandler {
	h.pricing = ex
	return h
}

func NewQuoteHandler(
	db orm.Executor,
	lines *orm.Repository[QuoteLine],
	quotes *orm.Repository[Quote],
	variants *orm.Repository[warehouse.ProductVariant],
	products *orm.Repository[warehouse.Product],
	productTaxes *orm.Repository[ProductTax],
	taxes *orm.Repository[SaleTax],
	uoms *orm.Repository[warehouse.ProductUoms],
) *QuoteHandler {
	return &QuoteHandler{
		db: db, lines: lines, quotes: quotes, variants: variants, products: products,
		productTaxes: productTaxes, taxes: taxes, uoms: uoms,
	}
}

// Create handles POST /api/v1/quote_line.
func (h *QuoteHandler) Create(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())
	ctx := c.Request().Context()

	var body QuoteLine
	chosen, err := bindLine(c, &body)
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	body.TenantID = identity.TenantID
	quote, err := findOwned(ctx, h.quotes, body.QuoteID, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Quote not found.")
	}

	productID, err := h.snapshotFromVariant(ctx, identity.TenantID, &body)
	if err != nil {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
	}
	doc := docPricingOf(quote.CustomerID, quote.PricingDate, quote.DeliveryDate, time.Now())
	if err := priceLine(ctx, h.pricing, identity.TenantID, doc, productID, body.VariantID, body.Quantity, &body.UnitPrice, &body.PriceListID); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the price lists.")
	}

	taxes, err := lineStartTaxes(ctx, h.db, identity.TenantID, chosen, productID, body.VariantID)
	if errors.Is(err, errUnknownTax) {
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), []string{"taxes"})
	}
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the variant's taxes.")
	}
	included, err := workspaceTaxIncluded(ctx, h.db, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not resolve the tax price mode.")
	}
	body.Subtotal, body.Total = ComputeLineTotal(body.Quantity*body.UnitPrice, taxes, included)

	created, err := h.lines.Create(ctx, body)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not create the line.")
	}
	if err := linkQuoteLineTaxes(ctx, h.db, identity.TenantID, created.ID, taxes); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not link the line's taxes.")
	}
	if err := h.recomputeTotals(ctx, identity.TenantID, created.QuoteID); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update quote totals.")
	}

	return c.JSON(http.StatusCreated, toColumnMap(h.lines, created))
}

// Update handles PUT /api/v1/quote_line/:id.
func (h *QuoteHandler) Update(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())
	ctx := c.Request().Context()

	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}

	existing, err := findOwned(ctx, h.lines, id, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
	}

	var body QuoteLine
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}

	// Partial-update semantics, same as sale_line: a zero-value in the body
	// means "unchanged", not "clear it".
	merged := existing
	merged.TenantID = identity.TenantID
	if body.VariantID != uuid.Nil {
		merged.VariantID = body.VariantID
	}
	if body.Quantity != 0 {
		merged.Quantity = body.Quantity
	}

	productID, err := h.snapshotFromVariant(ctx, identity.TenantID, &merged)
	if err != nil {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
	}
	quote, err := findOwned(ctx, h.quotes, existing.QuoteID, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Quote not found.")
	}
	// Same rule as Handler.Update: re-priced on a variant change, or a
	// quantity change on a draft; otherwise the line keeps its price.
	if merged.VariantID != existing.VariantID || (merged.Quantity != existing.Quantity && quote.Status == "draft") {
		doc := docPricingOf(quote.CustomerID, quote.PricingDate, quote.DeliveryDate, time.Now())
		if err := priceLine(ctx, h.pricing, identity.TenantID, doc, productID, merged.VariantID, merged.Quantity, &merged.UnitPrice, &merged.PriceListID); err != nil {
			return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the price lists.")
		}
	} else {
		merged.UnitPrice, merged.PriceListID = existing.UnitPrice, existing.PriceListID
	}
	// Same tax rule as an invoice line: another variant brings its taxes.
	var taxes []SaleTax
	if merged.VariantID != existing.VariantID {
		taxes, err = relinkQuoteLineTaxes(ctx, h.db, identity.TenantID, id, productID, merged.VariantID)
	} else {
		taxes, err = quoteLineTaxes(ctx, h.db, identity.TenantID, id)
	}
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the line's taxes.")
	}
	included, err := workspaceTaxIncluded(ctx, h.db, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not resolve the tax price mode.")
	}
	merged.Subtotal, merged.Total = ComputeLineTotal(merged.Quantity*merged.UnitPrice, taxes, included)

	updated, err := h.lines.Update(ctx, merged, id)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update the line.")
	}
	if err := h.recomputeTotals(ctx, identity.TenantID, updated.QuoteID); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update quote totals.")
	}

	return c.JSON(http.StatusOK, toColumnMap(h.lines, updated))
}

// Delete handles DELETE /api/v1/quote_line/:id.
func (h *QuoteHandler) Delete(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)

	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}

	existing, err := findOwned(ctx, h.lines, id, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
	}

	if _, err := h.lines.Delete(ctx, id); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not delete the line.")
	}
	if err := h.recomputeTotals(ctx, identity.TenantID, existing.QuoteID); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update quote totals.")
	}

	return c.NoContent(http.StatusNoContent)
}

// snapshotFromVariant mirrors Handler.snapshotFromVariant for QuoteLine.
func (h *QuoteHandler) snapshotFromVariant(ctx context.Context, tenant uuid.UUID, line *QuoteLine) (uuid.UUID, error) {
	variant, err := findOwned(ctx, h.variants, line.VariantID, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, fmt.Errorf("variant_id must reference an existing product variant")
		}
		return uuid.Nil, err
	}
	product, err := findOwned(ctx, h.products, variant.ProductID, tenant)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, fmt.Errorf("the variant's product no longer exists")
		}
		return uuid.Nil, err
	}
	line.VariantName = variant.Name
	if line.UomID, line.Unit, err = resolveLineUnit(ctx, h.uoms, tenant, line.UomID, product.UomID); err != nil {
		return uuid.Nil, err
	}
	line.UnitPrice = resolveUnitPrice(product, variant)
	return product.ID, nil
}

// recomputeTotals mirrors Handler.recomputeTotals for Quote/QuoteLine.
func (h *QuoteHandler) recomputeTotals(ctx context.Context, tenant, quoteID uuid.UUID) error {
	lines, err := h.lines.FindAll(ctx, orm.Cond("quote_id = $1 AND tenant_id = $2", quoteID, tenant))
	if err != nil {
		return err
	}

	quote, err := findOwned(ctx, h.quotes, quoteID, tenant)
	if err != nil {
		return err
	}
	subtotal, taxAmount, total := sumQuoteLines(lines)

	quote.Subtotal = &subtotal
	quote.TaxAmount = &taxAmount
	quote.Total = &total

	_, err = h.quotes.Update(ctx, quote, quoteID)
	return err
}

// sumQuoteLines mirrors sumLines for QuoteLine.
func sumQuoteLines(lines []QuoteLine) (subtotal, taxAmount, total float64) {
	for _, l := range lines {
		subtotal += l.Subtotal
		total += l.Total
	}
	return subtotal, total - subtotal, total
}

// CreateLineTax handles POST /api/v1/quote_line_tax — Handler.CreateLineTax's
// twin: tags a tax onto a quote line, then recomputes the line and its quote.
func (h *QuoteHandler) CreateLineTax(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())
	ctx := c.Request().Context()

	var body QuoteLineTax
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	body.TenantID = identity.TenantID
	if _, err := findOwned(ctx, h.lines, body.QuoteLineID, identity.TenantID); err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
	}
	if _, err := findOwned(ctx, h.taxes, body.SaleTaxID, identity.TenantID); err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Tax not found.")
	}
	links := orm.MustRepo[QuoteLineTax](h.db)
	created, err := links.Create(ctx, body)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not link the tax.")
	}
	if err := h.recomputeLine(ctx, identity.TenantID, created.QuoteLineID); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update the line's total.")
	}
	return c.JSON(http.StatusCreated, toColumnMap(links, created))
}

// DeleteLineTax handles DELETE /api/v1/quote_line_tax/:id.
func (h *QuoteHandler) DeleteLineTax(c *echo.Context) error {
	identity := auth.MustIdentity(c.Request().Context())
	ctx := c.Request().Context()

	id, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	links := orm.MustRepo[QuoteLineTax](h.db)
	existing, err := findOwned(ctx, links, id, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Tax link not found.")
	}
	if _, err := links.Delete(ctx, id); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not unlink the tax.")
	}
	if err := h.recomputeLine(ctx, identity.TenantID, existing.QuoteLineID); err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not update the line's total.")
	}
	return c.NoContent(http.StatusNoContent)
}

// recomputeLine re-derives one quote line's totals from its tax links, then
// the quote's.
func (h *QuoteHandler) recomputeLine(ctx context.Context, tenant, lineID uuid.UUID) error {
	line, err := findOwned(ctx, h.lines, lineID, tenant)
	if err != nil {
		return err
	}
	taxes, err := quoteLineTaxes(ctx, h.db, tenant, lineID)
	if err != nil {
		return err
	}
	included, err := workspaceTaxIncluded(ctx, h.db, tenant)
	if err != nil {
		return err
	}
	line.Subtotal, line.Total = ComputeLineTotal(line.Quantity*line.UnitPrice, taxes, included)
	if _, err := h.lines.Update(ctx, line, lineID); err != nil {
		return err
	}
	return h.recomputeTotals(ctx, tenant, line.QuoteID)
}
