package ocr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v5"
)

type stubClient struct {
	gotReq ExtractRequest
	result ExtractResult
	err    error
	called bool
}

func (s *stubClient) Extract(_ context.Context, req ExtractRequest) (ExtractResult, error) {
	s.called = true
	s.gotReq = req
	return s.result, s.err
}

func serveExtract(h echo.HandlerFunc, body string) *httptest.ResponseRecorder {
	e := echo.New()
	req := httptest.NewRequest("POST", "/api/v1/ocr/extract", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

func TestHandler_ReturnsTheExtractedText(t *testing.T) {
	client := &stubClient{result: ExtractResult{Text: "bonjour", Language: "fra", Pages: 2}}
	rec := serveExtract(NewHandler(client).Extract, `{"object_key":"docs/a.pdf","language":"fra"}`)

	if rec.Code != 200 {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var got ExtractResult
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if got != client.result {
		t.Errorf("response = %+v, want %+v", got, client.result)
	}
	if client.gotReq.ObjectKey != "docs/a.pdf" || client.gotReq.Language != "fra" {
		t.Errorf("client received %+v", client.gotReq)
	}
}

func TestHandler_RejectsAMissingObjectKey(t *testing.T) {
	client := &stubClient{}
	rec := serveExtract(NewHandler(client).Extract, `{"language":"fra"}`)

	if rec.Code != 400 {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if client.called {
		t.Error("client must not be called without an object_key")
	}
}

func TestHandler_RejectsAMalformedBody(t *testing.T) {
	client := &stubClient{}
	rec := serveExtract(NewHandler(client).Extract, `{not json`)

	if rec.Code != 400 {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if client.called {
		t.Error("client must not be called on a malformed body")
	}
}

func TestHandler_SurfacesAClientErrorAs502(t *testing.T) {
	client := &stubClient{err: errors.New("worker down")}
	rec := serveExtract(NewHandler(client).Extract, `{"object_key":"docs/a.pdf"}`)

	if rec.Code != 502 {
		t.Fatalf("expected 502, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestHandler_SurfacesADeadlineAs504(t *testing.T) {
	client := &stubClient{err: fmt.Errorf("ocr: nats extract request: %w", context.DeadlineExceeded)}
	rec := serveExtract(NewHandler(client).Extract, `{"object_key":"docs/a.pdf"}`)

	if rec.Code != 504 {
		t.Fatalf("expected 504, got %d: %s", rec.Code, rec.Body.String())
	}
}
