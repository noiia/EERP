// Package httperr writes the API's one error envelope, so every handler answers
// a failure the same way and the frontend reads a single shape:
//
//	{"error": {"code": "NOT_FOUND", "message": "…", "request_id": "…"}}
//
// code is a stable machine value (VALIDATION_ERROR, NOT_FOUND, FORBIDDEN,
// CONFLICT…), message is for people, and request_id ties the answer to the
// server's log line. A validation failure that names fields uses WriteFields.
package httperr

import "github.com/labstack/echo/v5"

// Write answers status with the error envelope.
func Write(c *echo.Context, status int, code, msg string) error {
	return c.JSON(status, map[string]any{"error": body(c, code, msg)})
}

// WriteFields answers the envelope plus "fields", the offending field names
// (always an array, [] when none).
func WriteFields(c *echo.Context, status int, code, msg string, fields []string) error {
	if fields == nil {
		fields = []string{}
	}
	b := body(c, code, msg)
	b["fields"] = fields
	return c.JSON(status, map[string]any{"error": b})
}

func body(c *echo.Context, code, msg string) map[string]any {
	return map[string]any{
		"code":       code,
		"message":    msg,
		"request_id": c.Response().Header().Get(echo.HeaderXRequestID),
	}
}
