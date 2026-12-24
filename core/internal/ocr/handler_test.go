package ocr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/office"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

const attachmentBody = `{"attachment_id":"0193f1a0-0000-7000-8000-000000000001"}`

// visible resolves any id to one stored PDF, as for an authorized caller.
func visible(_ *echo.Context, id uuid.UUID) (office.Document, bool, error) {
	return office.Document{ID: id, Mime: "application/pdf", ObjectKey: "docs/a.pdf"}, true, nil
}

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
	rec := serveExtract(NewHandler(client, visible).Extract, `{"attachment_id":"0193f1a0-0000-7000-8000-000000000001","language":"fra","object_key":"other/secret","bucket":"other"}`)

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
	// The key is the attachment's own; a key or bucket in the body is ignored.
	if want := (ExtractRequest{ObjectKey: "docs/a.pdf", Language: "fra", Mime: "application/pdf"}); client.gotReq != want {
		t.Errorf("client received %+v, want %+v", client.gotReq, want)
	}
}

func TestHandler_RejectsAMissingOrInvalidAttachmentID(t *testing.T) {
	for _, body := range []string{`{"object_key":"docs/a.pdf"}`, `{"attachment_id":"nope"}`} {
		client := &stubClient{}
		rec := serveExtract(NewHandler(client, visible).Extract, body)
		if rec.Code != 400 || client.called {
			t.Errorf("%s: status %d, client called %v; want 400 and no call", body, rec.Code, client.called)
		}
	}
}

func TestHandler_NeverExtractsAnUnauthorizedAttachment(t *testing.T) {
	for name, tc := range map[string]struct {
		resolve Resolver
		status  int
	}{
		"refused": {func(c *echo.Context, _ uuid.UUID) (office.Document, bool, error) {
			return office.Document{}, false, c.NoContent(404)
		}, 404},
		"check failed": {func(*echo.Context, uuid.UUID) (office.Document, bool, error) {
			return office.Document{}, false, errors.New("scope unavailable")
		}, 500},
	} {
		t.Run(name, func(t *testing.T) {
			client := &stubClient{}
			rec := serveExtract(NewHandler(client, tc.resolve).Extract, attachmentBody)
			if rec.Code != tc.status || client.called {
				t.Errorf("status %d, client called %v; want %d and no call", rec.Code, client.called, tc.status)
			}
		})
	}
}

func TestHandler_RejectsAMalformedBody(t *testing.T) {
	client := &stubClient{}
	rec := serveExtract(NewHandler(client, visible).Extract, `{not json`)

	if rec.Code != 400 {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if client.called {
		t.Error("client must not be called on a malformed body")
	}
}

func TestHandler_SurfacesAClientErrorAs502(t *testing.T) {
	client := &stubClient{err: errors.New("worker down")}
	rec := serveExtract(NewHandler(client, visible).Extract, attachmentBody)

	if rec.Code != 502 {
		t.Fatalf("expected 502, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestHandler_SurfacesADeadlineAs504(t *testing.T) {
	client := &stubClient{err: fmt.Errorf("ocr: nats extract request: %w", context.DeadlineExceeded)}
	rec := serveExtract(NewHandler(client, visible).Extract, attachmentBody)

	if rec.Code != 504 {
		t.Fatalf("expected 504, got %d: %s", rec.Code, rec.Body.String())
	}
}
