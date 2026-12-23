package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ocr-service/extractor"
	"ocr-service/store"
)

// fakeExtractor stands in for TesseractExtractor so these tests exercise
// the HTTP layer (routing, request decoding, status codes) without
// needing the tesseract/pdftoppm binaries — the real extractor is
// covered in extractor/extractor_test.go.
type fakeExtractor struct {
	result extractor.ExtractResult
	err    error
	calls  int
	last   extractor.ExtractRequest
}

func (f *fakeExtractor) Extract(_ context.Context, req extractor.ExtractRequest) (extractor.ExtractResult, error) {
	f.calls++
	f.last = req
	if f.err != nil {
		return extractor.ExtractResult{}, f.err
	}
	return f.result, nil
}

// fakeStore stands in for the S3 store: it returns fixed bytes (or an
// error) and records how it was called.
type fakeStore struct {
	data        []byte
	contentType string
	err         error
	calls       int
	lastBucket  string
	lastKey     string
}

func (f *fakeStore) Get(_ context.Context, bucket, key string) ([]byte, string, error) {
	f.calls++
	f.lastBucket = bucket
	f.lastKey = key
	if f.err != nil {
		return nil, "", f.err
	}
	return f.data, f.contentType, nil
}

var _ store.Store = (*fakeStore)(nil)

func testExtractConfig() extractConfig {
	return extractConfig{
		Languages:     "fra+eng",
		MaxPages:      20,
		MaxInputBytes: 33554432,
		DPI:           300,
		DefaultBucket: "default-bucket",
	}
}

func TestEnvInt(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value string
		want  int
	}{
		{"valid", "42", 42},
		{"valid one", "1", 1},
		{"zero falls back", "0", 99},
		{"negative falls back", "-5", 99},
		{"non-numeric falls back", "abc", 99},
		{"empty falls back", "", 99},
		{"float falls back", "4.2", 99},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := envInt(env(map[string]string{"MAX_PAGES": tc.value}), "MAX_PAGES", 99); got != tc.want {
				t.Errorf("envInt(%q) = %d, want %d", tc.value, got, tc.want)
			}
		})
	}
}

func TestEnvInt64(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value string
		want  int64
	}{
		{"valid", "33554432", 33554432},
		{"valid one", "1", 1},
		{"zero falls back", "0", 99},
		{"negative falls back", "-5", 99},
		{"non-numeric falls back", "abc", 99},
		{"empty falls back", "", 99},
		{"float falls back", "4.2", 99},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := envInt64(env(map[string]string{"MAX_INPUT_BYTES": tc.value}), "MAX_INPUT_BYTES", 99); got != tc.want {
				t.Errorf("envInt64(%q) = %d, want %d", tc.value, got, tc.want)
			}
		})
	}
}

func TestHealthcheck(t *testing.T) {
	ok := httptest.NewServer(newMux(&fakeExtractor{}, &fakeStore{}, testExtractConfig()))
	defer ok.Close()
	broken := httptest.NewServer(http.NotFoundHandler())
	defer broken.Close()

	for _, tc := range []struct {
		name    string
		addr    string
		wantErr bool
	}{
		{"healthy", strings.TrimPrefix(ok.URL, "http://"), false},
		{"healthy, port-only addr", ":" + ok.URL[strings.LastIndex(ok.URL, ":")+1:], false},
		{"non-200", strings.TrimPrefix(broken.URL, "http://"), true},
		{"nothing listening", "127.0.0.1:1", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := healthcheck(tc.addr); (err != nil) != tc.wantErr {
				t.Fatalf("healthcheck(%q) err = %v, wantErr %v", tc.addr, err, tc.wantErr)
			}
		})
	}
}

func TestHealthz(t *testing.T) {
	rec := httptest.NewRecorder()
	newMux(&fakeExtractor{}, &fakeStore{}, testExtractConfig()).ServeHTTP(
		rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestVersion(t *testing.T) {
	rec := httptest.NewRecorder()
	newMux(&fakeExtractor{}, &fakeStore{}, testExtractConfig()).ServeHTTP(
		rec, httptest.NewRequest(http.MethodGet, "/version", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"version":"`+version+`"`) {
		t.Fatalf("GET /version = %d %s", rec.Code, rec.Body.String())
	}
}

func TestExtract_Success(t *testing.T) {
	ext := &fakeExtractor{result: extractor.ExtractResult{Text: "hello", Language: "eng", Pages: 1}}
	st := &fakeStore{data: []byte("fake-png-bytes"), contentType: "image/png"}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{
		ObjectKey: "docs/a.png", Bucket: "pics", Language: "eng", Mime: "image/png",
	})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var got extractor.ExtractResult
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if got != (extractor.ExtractResult{Text: "hello", Language: "eng", Pages: 1}) {
		t.Errorf("response = %+v", got)
	}
	if st.lastBucket != "pics" || st.lastKey != "docs/a.png" {
		t.Errorf("store called with bucket=%q key=%q", st.lastBucket, st.lastKey)
	}
	if string(ext.last.Data) != "fake-png-bytes" || ext.last.Mime != "image/png" ||
		ext.last.Language != "eng" || ext.last.MaxPages != 20 || ext.last.DPI != 300 ||
		ext.last.MaxInputBytes != 33554432 {
		t.Errorf("extractor received %+v", ext.last)
	}
}

func TestExtract_EmptyBucketLanguageMimeFallBack(t *testing.T) {
	ext := &fakeExtractor{result: extractor.ExtractResult{Text: "hi", Language: "fra+eng", Pages: 1}}
	st := &fakeStore{data: []byte("bytes"), contentType: "application/pdf"}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "docs/a.pdf"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if st.lastBucket != "default-bucket" {
		t.Errorf("empty bucket did not fall back to config default, store got %q", st.lastBucket)
	}
	if ext.last.Language != "fra+eng" {
		t.Errorf("empty language did not fall back to configured languages, extractor got %q", ext.last.Language)
	}
	if ext.last.Mime != "application/pdf" {
		t.Errorf("empty mime did not fall back to the store content type, extractor got %q", ext.last.Mime)
	}
}

func TestExtract_NonImageMimeStillAttemptsOCR(t *testing.T) {
	ext := &fakeExtractor{result: extractor.ExtractResult{Text: "ocr-anyway", Language: "eng", Pages: 1}}
	st := &fakeStore{data: []byte("whatever"), contentType: "application/octet-stream"}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "x.bin", Mime: "application/octet-stream"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 (non-image MIME is not rejected up front), got %d: %s", rec.Code, rec.Body.String())
	}
	if ext.calls != 1 {
		t.Errorf("extractor calls = %d, want 1", ext.calls)
	}
}

func TestExtract_ZeroConfigUsesDefaults(t *testing.T) {
	ext := &fakeExtractor{result: extractor.ExtractResult{Text: "hi", Language: "fra+eng", Pages: 1}}
	st := &fakeStore{data: []byte("bytes"), contentType: "image/png"}
	mux := newMux(ext, st, extractConfig{})

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "a.png"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if ext.last.Language != "fra+eng" || ext.last.MaxPages != 20 || ext.last.DPI != 300 ||
		ext.last.MaxInputBytes != 33554432 {
		t.Errorf("zero config did not fall back to defaults, extractor got %+v", ext.last)
	}
}

func TestExtract_MissingObjectKey(t *testing.T) {
	ext := &fakeExtractor{}
	st := &fakeStore{}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
	if st.calls != 0 || ext.calls != 0 {
		t.Errorf("missing object_key must be rejected before fetch/extract: store calls %d, extractor calls %d", st.calls, ext.calls)
	}
}

func TestExtract_MalformedBody(t *testing.T) {
	rec := httptest.NewRecorder()
	newMux(&fakeExtractor{}, &fakeStore{}, testExtractConfig()).ServeHTTP(
		rec, httptest.NewRequest(http.MethodPost, "/extract", strings.NewReader("not json")))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestExtract_ExtractorError(t *testing.T) {
	ext := &fakeExtractor{err: errors.New("tesseract exploded")}
	st := &fakeStore{data: []byte("bytes"), contentType: "image/png"}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "a.png"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", rec.Code)
	}
}

func TestExtract_StoreError(t *testing.T) {
	st := &fakeStore{err: errors.New("s3 unreachable")}
	mux := newMux(&fakeExtractor{}, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "missing.pdf"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", rec.Code)
	}
}

func TestExtract_TooLarge(t *testing.T) {
	cfg := testExtractConfig()
	cfg.MaxInputBytes = 4
	ext := &fakeExtractor{}
	st := &fakeStore{data: []byte("0123456789"), contentType: "image/png"}
	mux := newMux(ext, st, cfg)

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "big.png"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d: %s", rec.Code, rec.Body.String())
	}
	if ext.calls != 0 {
		t.Errorf("extractor called %d times for oversized input, want 0", ext.calls)
	}
}

func TestExtract_ExtractorTooLarge(t *testing.T) {
	ext := &fakeExtractor{err: extractor.ErrTooLarge}
	st := &fakeStore{data: []byte("bytes"), contentType: "image/png"}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "a.png"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", rec.Code)
	}
}

func TestExtract_Deadline(t *testing.T) {
	ext := &fakeExtractor{err: context.DeadlineExceeded}
	st := &fakeStore{data: []byte("bytes"), contentType: "image/png"}
	mux := newMux(ext, st, testExtractConfig())

	body, _ := json.Marshal(extractRequestBody{ObjectKey: "a.png"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/extract", bytes.NewReader(body)))

	if rec.Code != http.StatusGatewayTimeout {
		t.Fatalf("expected 504, got %d", rec.Code)
	}
}
