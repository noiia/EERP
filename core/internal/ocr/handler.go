package ocr

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"core/internal/httperr"
	"core/internal/office"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// Resolver turns an attachment id into its stored document after authorizing
// the caller (attachments.Handler.OfficeSource's Resolve). ok=false with a nil
// error means it already answered the request (403 or 404).
type Resolver func(c *echo.Context, id uuid.UUID) (doc office.Document, ok bool, err error)

// Handler exposes POST /api/v1/ocr/extract: extract text from one attachment
// via ocr-service. Mounted behind jwtMw + permMw, so the permission is
// derived from the route as ocr:extract:write; resolve then checks the caller
// may read that attachment.
type Handler struct {
	client  Client
	resolve Resolver
}

// NewHandler constructs the ocr Handler.
func NewHandler(client Client, resolve Resolver) *Handler {
	return &Handler{client: client, resolve: resolve}
}

// extractRequestBody names an attachment, never an S3 key or bucket: the
// worker reads any object it is asked for, so the key must come from a row
// the caller was authorized on.
type extractRequestBody struct {
	AttachmentID string `json:"attachment_id"`
	Language     string `json:"language,omitempty"`
	Mime         string `json:"mime,omitempty"`
}

// Extract handles POST /api/v1/ocr/extract. A malformed body or a missing or
// invalid attachment_id is a 400; an attachment the caller can't see is a 404;
// an extraction deadline is a 504; any other client failure is a 502.
func (h *Handler) Extract(c *echo.Context) error {
	var body extractRequestBody
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	id, err := uuid.Parse(body.AttachmentID)
	if err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "attachment_id must be a UUID.")
	}
	doc, ok, err := h.resolve(c, id)
	if err != nil {
		return fmt.Errorf("ocr: resolve attachment: %w", err)
	}
	if !ok {
		return nil
	}
	mime := body.Mime
	if mime == "" {
		mime = doc.Mime
	}

	result, err := h.client.Extract(c.Request().Context(), ExtractRequest{
		ObjectKey: doc.ObjectKey,
		Language:  body.Language,
		Mime:      mime,
	})
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return httperr.Write(c, http.StatusGatewayTimeout, "EXTRACTION_TIMEOUT", "Extraction timed out.")
		}
		return httperr.Write(c, http.StatusBadGateway, "EXTRACTION_FAILED", "Could not extract text.")
	}
	return c.JSON(http.StatusOK, result)
}
