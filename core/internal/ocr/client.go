// Package ocr triggers text extraction from S3-stored images/PDFs by
// asking the standalone tools/ocr-service over NATS request-reply or its
// HTTP fallback — mirroring internal/reports' renderer pair. No extracted
// text is persisted in v1: the handler returns the result to the caller.
package ocr

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/nats-io/nats.go"
)

// extractSubject/errorHeader form the wire contract with
// tools/ocr-service's NATS worker — two separate Go modules, so these
// constants are duplicated on both sides rather than shared; keep them in
// sync by hand if either changes. The worker fetches the object itself from
// its own S3 env: no credentials ever travel in a message.
const (
	extractSubject = "ocr.extract"
	errorHeader    = "X-Extract-Error"
)

// Client asks ocr-service to extract text from one S3 object.
type Client interface {
	Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error)
}

// ExtractRequest is the wire contract's request JSON.
type ExtractRequest struct {
	ObjectKey string `json:"object_key"`
	Bucket    string `json:"bucket,omitempty"`
	Language  string `json:"language,omitempty"`
	Mime      string `json:"mime,omitempty"`
}

// ExtractResult is the wire contract's success JSON.
type ExtractResult struct {
	Text     string `json:"text"`
	Language string `json:"language"`
	Pages    int    `json:"pages"`
}

// ── NATS ──────────────────────────────────────────────────────────────────────

type natsClient struct {
	nc      *nats.Conn
	timeout time.Duration
}

// NewNATSClient builds a Client that publishes an extraction job over NATS
// request-reply instead of calling ocr-service's HTTP API — the SAME Client
// interface the HTTP implementation satisfies, so the handler needs zero
// changes: only the mount chooses which implementation to construct.
func NewNATSClient(nc *nats.Conn, timeout time.Duration) Client {
	return &natsClient{nc: nc, timeout: timeout}
}

func (c *natsClient) Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: encode nats extract request: %w", err)
	}

	reqCtx := ctx
	if c.timeout > 0 {
		var cancel context.CancelFunc
		reqCtx, cancel = context.WithTimeout(ctx, c.timeout)
		defer cancel()
	}

	reply, err := c.nc.RequestWithContext(reqCtx, extractSubject, body)
	if err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: nats extract request: %w", err)
	}
	if msg := reply.Header.Get(errorHeader); msg != "" {
		return ExtractResult{}, fmt.Errorf("ocr: worker reported: %s", msg)
	}
	var result ExtractResult
	if err := json.Unmarshal(reply.Data, &result); err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: decode nats extract result: %w", err)
	}
	return result, nil
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

type httpClient struct {
	baseURL string
	client  *http.Client
}

// NewHTTPClient builds a Client that calls ocr-service's POST /extract.
func NewHTTPClient(baseURL string, client *http.Client) Client {
	if client == nil {
		client = &http.Client{}
	}
	return &httpClient{baseURL: strings.TrimSuffix(baseURL, "/"), client: client}
}

func (c *httpClient) Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: encode extract request: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/extract", bytes.NewReader(body))
	if err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: build extract request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(httpReq)
	if err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: call ocr-service: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: read ocr-service response: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return ExtractResult{}, fmt.Errorf("ocr: ocr-service returned %d: %s", resp.StatusCode, string(respBody))
	}
	var result ExtractResult
	if err := json.Unmarshal(respBody, &result); err != nil {
		return ExtractResult{}, fmt.Errorf("ocr: decode ocr-service response: %w", err)
	}
	return result, nil
}
