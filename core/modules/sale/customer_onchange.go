package sale

import (
	"errors"
	"net/http"

	"core/internal/auth"
	"core/internal/httperr"
	"core/orm"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// customerPreview is what choosing a Customer copies onto the document, under
// the document's own column names.
type customerPreview struct {
	AddressNumber     *int   `json:"customer_address_number"`
	AddressComplement string `json:"customer_address_complement"`
	AddressStreet     string `json:"customer_address_street"`
	AddressZipCode    string `json:"customer_address_zip_code"`
	AddressCity       string `json:"customer_address_city"`
	AddressState      string `json:"customer_address_state"`
	AddressCountry    string `json:"customer_address_country"`
	// PaymentMethod is absent when the contact has no default one.
	PaymentMethod string `json:"payment_method,omitempty"`
}

// OnChangeCustomer handles POST /api/v1/{quote|invoice}/:id/onchange
// {customer_id}, the forms' Customer on_change: what to copy from the contact,
// writing nothing. The address is answered whole, blanks included, so one
// customer's address never mixes with the previous one's. :id is unused — the
// answer depends on the contact alone.
func (h *WorkflowHandler) OnChangeCustomer(c *echo.Context) error {
	ctx := c.Request().Context()
	var body struct {
		CustomerID uuid.UUID `json:"customer_id"`
	}
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	// The route only checks the document's own permission.
	if !access.CanRead(ctx, "contact") {
		return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "You cannot read contacts.")
	}
	var p customerPreview
	err := h.db.QueryRow(ctx, `
		SELECT address_number, COALESCE(address_complement, ''), COALESCE(address_street, ''),
		       COALESCE(address_zip_code, ''), COALESCE(address_city, ''), COALESCE(address_state, ''),
		       COALESCE(address_country, ''), COALESCE(payment_method, '')
		  FROM contact WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
		body.CustomerID, auth.MustIdentity(ctx).TenantID).Scan(
		&p.AddressNumber, &p.AddressComplement, &p.AddressStreet, &p.AddressZipCode,
		&p.AddressCity, &p.AddressState, &p.AddressCountry, &p.PaymentMethod)
	if errors.Is(err, orm.ErrNotFound) {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "Customer not found.")
	}
	if err != nil {
		return httperr.Write(c, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not read the customer.")
	}
	return c.JSON(http.StatusOK, p)
}
