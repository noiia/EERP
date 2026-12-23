package sale

import (
	"context"
	"errors"
	"net/http"
	"time"

	"core/internal/auth"
	"core/internal/httperr"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// The line forms' on_change preview: POST /api/v1/{sale_line|quote_line}/:id/onchange
// (:id a line, or "new" before its first save) answers what the line would hold
// for the draft's variant, quantity and unit — its name, unit, price (price
// lists), price list and totals with its taxes — and writes nothing. The same
// rules as a save: a new line takes its variant's taxes and price; an existing
// line keeps its own taxes until its variant changes and its price unless its
// variant changes or, on a draft, its quantity (never a locked price).

// linePreview is the preview's answer, the line's own column names.
type linePreview struct {
	VariantName string     `json:"variant_name"`
	UomID       *uuid.UUID `json:"uom_id"`
	Unit        string     `json:"unit"`
	UnitPrice   float64    `json:"unit_price"`
	PriceListID *uuid.UUID `json:"price_list_id"`
	Subtotal    float64    `json:"subtotal"`
	Total       float64    `json:"total"`
	// TaxIDs: a new line's taxes (its chosen ones, else its variant's), for
	// its form's Taxes field; an existing line's are its own links.
	TaxIDs []taxOption `json:"tax_ids,omitempty"`
}

// previewID reads :id: (nil, true) for "new", (id, true) for a uuid.
func previewID(c *echo.Context) (*uuid.UUID, bool) {
	raw := c.Param("id")
	if raw == "new" {
		return nil, true
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return nil, false
	}
	return &id, true
}

// OnChange handles POST /api/v1/sale_line/:id/onchange.
func (h *Handler) OnChange(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, ok := previewID(c)
	if !ok {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	var body SaleLine
	chosen, err := bindLine(c, &body)
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if body.VariantID == uuid.Nil {
		return c.JSON(http.StatusOK, map[string]any{}) // nothing to preview yet
	}
	var existing *SaleLine
	if id != nil {
		line, err := findOwned(ctx, h.lines, *id, identity.TenantID)
		if err != nil {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
		}
		existing, body.InvoiceID = &line, line.InvoiceID
	}
	invoice, err := findOwned(ctx, h.invoices, body.InvoiceID, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Invoice not found.")
	}
	productID, err := h.snapshotFromVariant(ctx, identity.TenantID, &body)
	if err != nil {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
	}
	sameVariant := existing != nil && existing.VariantID == body.VariantID
	if sameVariant && !repricesOnQuantity(existing.Quantity != body.Quantity, invoice.Status, existing.PriceLocked) {
		body.UnitPrice, body.PriceListID = existing.UnitPrice, existing.PriceListID
	} else {
		doc := docPricingOf(invoice.CustomerID, invoice.PricingDate, invoice.DeliveryDate, time.Now())
		if err := priceLine(ctx, h.pricing, identity.TenantID, doc, productID, body.VariantID, body.Quantity, &body.UnitPrice, &body.PriceListID); err != nil {
			return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the price lists.")
		}
	}
	var taxes []SaleTax
	if sameVariant {
		taxes, err = h.linkedTaxes(ctx, identity.TenantID, existing.ID)
	} else {
		taxes, err = lineStartTaxes(ctx, h.db, identity.TenantID, newLineChoice(existing, chosen), productID, body.VariantID)
	}
	if errors.Is(err, errUnknownTax) {
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), []string{"taxes"})
	}
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the line's taxes.")
	}
	included, err := h.taxIncluded(ctx, identity)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not resolve the tax price mode.")
	}
	subtotal, total := ComputeLineTotal(body.Quantity*body.UnitPrice, taxes, included)
	return c.JSON(http.StatusOK, linePreview{body.VariantName, body.UomID, body.Unit, body.UnitPrice, body.PriceListID, subtotal, total, newLineTaxes(existing, taxes)})
}

// OnChange handles POST /api/v1/quote_line/:id/onchange.
func (h *QuoteHandler) OnChange(c *echo.Context) error {
	ctx := c.Request().Context()
	identity := auth.MustIdentity(ctx)
	id, ok := previewID(c)
	if !ok {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "invalid id format")
	}
	var body QuoteLine
	chosen, err := bindLine(c, &body)
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if body.VariantID == uuid.Nil {
		return c.JSON(http.StatusOK, map[string]any{})
	}
	var existing *QuoteLine
	if id != nil {
		line, err := findOwned(ctx, h.lines, *id, identity.TenantID)
		if err != nil {
			return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Line not found.")
		}
		existing, body.QuoteID = &line, line.QuoteID
	}
	quote, err := findOwned(ctx, h.quotes, body.QuoteID, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Quote not found.")
	}
	productID, err := h.snapshotFromVariant(ctx, identity.TenantID, &body)
	if err != nil {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error())
	}
	sameVariant := existing != nil && existing.VariantID == body.VariantID
	if sameVariant && !repricesOnQuantity(existing.Quantity != body.Quantity, quote.Status, nil) {
		body.UnitPrice, body.PriceListID = existing.UnitPrice, existing.PriceListID
	} else {
		doc := docPricingOf(quote.CustomerID, quote.PricingDate, quote.DeliveryDate, time.Now())
		if err := priceLine(ctx, h.pricing, identity.TenantID, doc, productID, body.VariantID, body.Quantity, &body.UnitPrice, &body.PriceListID); err != nil {
			return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the price lists.")
		}
	}
	taxes, err := previewQuoteTaxes(ctx, h, identity.TenantID, existing, sameVariant, newLineChoice(existing, chosen), productID, body.VariantID)
	if errors.Is(err, errUnknownTax) {
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), []string{"taxes"})
	}
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the line's taxes.")
	}
	included, err := workspaceTaxIncluded(ctx, h.db, identity.TenantID)
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not resolve the tax price mode.")
	}
	subtotal, total := ComputeLineTotal(body.Quantity*body.UnitPrice, taxes, included)
	return c.JSON(http.StatusOK, linePreview{body.VariantName, body.UomID, body.Unit, body.UnitPrice, body.PriceListID, subtotal, total, newLineTaxes(existing, taxes)})
}

func previewQuoteTaxes(ctx context.Context, h *QuoteHandler, tenant uuid.UUID, existing *QuoteLine, sameVariant bool, chosen *[]taxRef, productID, variantID uuid.UUID) ([]SaleTax, error) {
	if sameVariant {
		return quoteLineTaxes(ctx, h.db, tenant, existing.ID)
	}
	return lineStartTaxes(ctx, h.db, tenant, chosen, productID, variantID)
}

// newLineChoice is tax_ids only for a line not saved yet (an update ignores it).
func newLineChoice[T any](existing *T, chosen *[]taxRef) *[]taxRef {
	if existing != nil {
		return nil
	}
	return chosen
}

// newLineTaxes is the preview's tax_ids: set only for a new line.
func newLineTaxes[T any](existing *T, taxes []SaleTax) []taxOption {
	if existing != nil {
		return nil
	}
	return taxOptions(taxes)
}

// repricesOnQuantity: an unchanged variant is re-priced only when its quantity
// changed on a draft, and never when its price is locked.
func repricesOnQuantity(quantityChanged bool, status string, locked *bool) bool {
	return quantityChanged && status == "draft" && (locked == nil || !*locked)
}
