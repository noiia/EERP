package cron

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// ErrBuilderUnavailable means the cron builder could not be reached or
// answered with an error status: nothing was built, nothing is stored.
var ErrBuilderUnavailable = errors.New("cron builder unavailable")

// BuildResult is the builder's answer (tools/cron-builder's Reply — two Go
// modules, the shape is duplicated; keep them in sync). A failed lint or
// build is OK=false with Output, not an error.
type BuildResult struct {
	OK     bool   `json:"ok"`
	Output string `json:"output"`
	Wasm   []byte `json:"wasm,omitempty"`
}

// Builder lints ("lint") or compiles ("build") one cron's Go source.
type Builder interface {
	Run(ctx context.Context, op, source string) (BuildResult, error)
}

type httpBuilder struct {
	url    string
	client *http.Client
}

// NewHTTPBuilder reaches tools/cron-builder at baseURL (cron_builder_url).
func NewHTTPBuilder(baseURL string) Builder {
	// The builder caps a build at its own timeout (60 s by default); the
	// margin covers queueing behind its concurrency slots.
	return &httpBuilder{url: strings.TrimRight(baseURL, "/") + "/build", client: &http.Client{Timeout: 3 * time.Minute}}
}

func (b *httpBuilder) Run(ctx context.Context, op, source string) (BuildResult, error) {
	body, _ := json.Marshal(map[string]string{"op": op, "source": source})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, b.url, bytes.NewReader(body))
	if err != nil {
		return BuildResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.client.Do(req)
	if err != nil {
		return BuildResult{}, fmt.Errorf("%w: %v", ErrBuilderUnavailable, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return BuildResult{}, fmt.Errorf("%w: HTTP %d", ErrBuilderUnavailable, resp.StatusCode)
	}
	var r BuildResult
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return BuildResult{}, fmt.Errorf("%w: unreadable answer: %v", ErrBuilderUnavailable, err)
	}
	return r, nil
}
