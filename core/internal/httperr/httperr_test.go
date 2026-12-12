package httperr_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"core/internal/httperr"

	"github.com/labstack/echo/v5"
)

func call(t *testing.T, write func(c *echo.Context) error) (int, map[string]any) {
	t.Helper()
	e := echo.New()
	rec := httptest.NewRecorder()
	c := e.NewContext(httptest.NewRequest(http.MethodGet, "/", nil), rec)
	c.Response().Header().Set(echo.HeaderXRequestID, "req-1")
	if err := write(c); err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return rec.Code, body["error"].(map[string]any)
}

func TestWrite(t *testing.T) {
	code, e := call(t, func(c *echo.Context) error {
		return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such thing.")
	})
	if code != 404 || e["code"] != "NOT_FOUND" || e["message"] != "No such thing." || e["request_id"] != "req-1" || len(e) != 3 {
		t.Fatalf("got %d %v", code, e)
	}
}

func TestWriteFields(t *testing.T) {
	code, e := call(t, func(c *echo.Context) error {
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Bad.", nil)
	})
	f, ok := e["fields"].([]any)
	if code != 422 || e["code"] != "VALIDATION_ERROR" || !ok || len(f) != 0 {
		t.Fatalf("nil fields must answer [], got %d %v", code, e)
	}
	_, e = call(t, func(c *echo.Context) error {
		return httperr.WriteFields(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Bad.", []string{"email"})
	})
	if f := e["fields"].([]any); len(f) != 1 || f[0] != "email" {
		t.Fatalf("fields = %v", e["fields"])
	}
}
