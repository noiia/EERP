package ocr

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"core/internal/httperr"

	"github.com/labstack/echo/v5"
)

// Handler exposes POST /api/v1/ocr/extract: extract text from one S3 object
// via ocr-service. Mounted behind jwtMw + permMw, so the permission is
// derived from the route as ocr:extract:write.
type Handler struct {
	client Client
}

// NewHandler constructs the ocr Handler.
func NewHandler(client Client) *Handler {
	return &Handler{client: client}
}

// extractRequestBody is the request JSON, same shape as the wire contract
// with tools/ocr-service.
type extractRequestBody struct {
	ObjectKey string `json:"object_key"`
	Bucket    string `json:"bucket,omitempty"`
	Language  string `json:"language,omitempty"`
	Mime      string `json:"mime,omitempty"`
}

// Extract handles POST /api/v1/ocr/extract. A missing object_key or a
// malformed body is a 400; an extraction deadline is a 504; any other
// client failure is a 502.
func (h *Handler) Extract(c *echo.Context) error {
	var body extractRequestBody
	if err := c.Bind(&body); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	if strings.TrimSpace(body.ObjectKey) == "" {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "object_key is required.")
	}

	result, err := h.client.Extract(c.Request().Context(), ExtractRequest{
		ObjectKey: body.ObjectKey,
		Bucket:    body.Bucket,
		Language:  body.Language,
		Mime:      body.Mime,
	})
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return httperr.Write(c, http.StatusGatewayTimeout, "EXTRACTION_TIMEOUT", "Extraction timed out.")
		}
		return httperr.Write(c, http.StatusBadGateway, "EXTRACTION_FAILED", "Could not extract text.")
	}
	return c.JSON(http.StatusOK, result)
}
