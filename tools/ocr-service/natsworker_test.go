package main

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/test"
	"github.com/nats-io/nats.go"

	"ocr-service/extractor"
)

// startEmbeddedNATS runs an in-process NATS server on a random port — no
// Docker/external infra needed for these tests (github.com/nats-io/
// nats-server/v2/test, the same package the nats.go project's own tests use).
func startEmbeddedNATS(t *testing.T) string {
	t.Helper()
	srv := test.RunRandClientPortServer()
	t.Cleanup(srv.Shutdown)
	return srv.ClientURL()
}

func connect(t *testing.T, url string) *nats.Conn {
	t.Helper()
	nc, err := nats.Connect(url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(nc.Close)
	return nc
}

func request(t *testing.T, nc *nats.Conn, subject string, payload []byte) *nats.Msg {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	reply, err := nc.RequestWithContext(ctx, subject, payload)
	if err != nil {
		t.Fatalf("request %s: %v", subject, err)
	}
	return reply
}

func TestNATSWorker_ExtractsAndRepliesJSON(t *testing.T) {
	url := startEmbeddedNATS(t)
	workerConn := connect(t, url)
	ext := &fakeExtractor{result: extractor.ExtractResult{Text: "hello", Language: "eng", Pages: 2}}
	st := &fakeStore{data: []byte("fake-bytes"), contentType: "application/pdf"}
	sub, err := runNATSWorker(workerConn, ext, st, testExtractConfig())
	if err != nil {
		t.Fatalf("runNATSWorker: %v", err)
	}
	defer func() { _ = sub.Unsubscribe() }()

	reply := request(t, connect(t, url), extractSubject,
		[]byte(`{"object_key":"docs/a.pdf","mime":"application/pdf","language":"eng"}`))

	if reply.Header.Get(errorHeader) != "" {
		t.Fatalf("unexpected error header on success: %q", reply.Header.Get(errorHeader))
	}
	var got extractor.ExtractResult
	if err := json.Unmarshal(reply.Data, &got); err != nil {
		t.Fatalf("decode reply: %v (body %q)", err, reply.Data)
	}
	if got != (extractor.ExtractResult{Text: "hello", Language: "eng", Pages: 2}) {
		t.Errorf("reply = %+v", got)
	}
	if ext.last.Mime != "application/pdf" || string(ext.last.Data) != "fake-bytes" {
		t.Errorf("extractor received %+v", ext.last)
	}
}

func TestNATSWorker_RespondsWithAnErrorHeaderOnFailure(t *testing.T) {
	url := startEmbeddedNATS(t)
	workerConn := connect(t, url)
	sub, err := runNATSWorker(workerConn,
		&fakeExtractor{err: errors.New("tesseract exploded")},
		&fakeStore{data: []byte("bytes"), contentType: "image/png"},
		testExtractConfig())
	if err != nil {
		t.Fatalf("runNATSWorker: %v", err)
	}
	defer func() { _ = sub.Unsubscribe() }()

	reply := request(t, connect(t, url), extractSubject, []byte(`{"object_key":"a.png"}`))
	if reply.Header.Get(errorHeader) == "" {
		t.Error("expected an error header on extraction failure, got none")
	}
	if len(reply.Data) != 0 {
		t.Errorf("error reply should have an empty body, got %q", reply.Data)
	}
}

func TestNATSWorker_RespondsWithAnErrorHeaderOnFetchFailure(t *testing.T) {
	url := startEmbeddedNATS(t)
	workerConn := connect(t, url)
	ext := &fakeExtractor{}
	sub, err := runNATSWorker(workerConn, ext,
		&fakeStore{err: errors.New("s3 unreachable")}, testExtractConfig())
	if err != nil {
		t.Fatalf("runNATSWorker: %v", err)
	}
	defer func() { _ = sub.Unsubscribe() }()

	reply := request(t, connect(t, url), extractSubject, []byte(`{"object_key":"missing.pdf"}`))
	if reply.Header.Get(errorHeader) == "" {
		t.Error("expected an error header on fetch failure, got none (worker must answer exactly once)")
	}
	if ext.calls != 0 {
		t.Errorf("extractor called %d times after a fetch failure, want 0", ext.calls)
	}
}

func TestNATSWorker_RejectsAMissingObjectKey(t *testing.T) {
	url := startEmbeddedNATS(t)
	workerConn := connect(t, url)
	ext := &fakeExtractor{}
	st := &fakeStore{}
	sub, err := runNATSWorker(workerConn, ext, st, testExtractConfig())
	if err != nil {
		t.Fatalf("runNATSWorker: %v", err)
	}
	defer func() { _ = sub.Unsubscribe() }()

	reply := request(t, connect(t, url), extractSubject, []byte(`{"object_key":""}`))
	if reply.Header.Get(errorHeader) == "" {
		t.Error("expected an error header for a missing object_key, got none")
	}
	if st.calls != 0 || ext.calls != 0 {
		t.Errorf("missing object_key must be rejected before fetch/extract: store %d, extractor %d", st.calls, ext.calls)
	}
}

func TestNATSWorker_RejectsMalformedAndOversized(t *testing.T) {
	url := startEmbeddedNATS(t)
	workerConn := connect(t, url)

	cfg := testExtractConfig()
	cfg.MaxInputBytes = 4
	sub, err := runNATSWorker(workerConn, &fakeExtractor{},
		&fakeStore{data: []byte("0123456789"), contentType: "image/png"}, cfg)
	if err != nil {
		t.Fatalf("runNATSWorker: %v", err)
	}
	defer func() { _ = sub.Unsubscribe() }()

	client := connect(t, url)
	if reply := request(t, client, extractSubject, []byte("not json")); reply.Header.Get(errorHeader) == "" {
		t.Error("expected an error header for malformed JSON, got none")
	}
	if reply := request(t, client, extractSubject, []byte(`{"object_key":"big.png"}`)); reply.Header.Get(errorHeader) == "" {
		t.Error("expected an error header for oversized input, got none")
	}
}

// TestNATSWorker_QueueGroupLoadBalances proves the same competing-consumer
// promise as pdf-service: two replicas subscribed to the SAME queue group
// split the work — each request is handled by exactly one worker (never
// both, never zero).
func TestNATSWorker_QueueGroupLoadBalances(t *testing.T) {
	url := startEmbeddedNATS(t)

	var worker1Count, worker2Count atomic.Int64
	conn1 := connect(t, url)
	sub1, err := runNATSWorker(conn1, &countingExtractor{count: &worker1Count},
		&fakeStore{data: []byte("x"), contentType: "image/png"}, testExtractConfig())
	if err != nil {
		t.Fatalf("runNATSWorker (1): %v", err)
	}
	defer func() { _ = sub1.Unsubscribe() }()

	conn2 := connect(t, url)
	sub2, err := runNATSWorker(conn2, &countingExtractor{count: &worker2Count},
		&fakeStore{data: []byte("x"), contentType: "image/png"}, testExtractConfig())
	if err != nil {
		t.Fatalf("runNATSWorker (2): %v", err)
	}
	defer func() { _ = sub2.Unsubscribe() }()

	client := connect(t, url)
	const requests = 20
	for i := range requests {
		reply := request(t, client, extractSubject, []byte(`{"object_key":"a.png"}`))
		if reply.Header.Get(errorHeader) != "" {
			t.Fatalf("request %d: unexpected error header %q", i, reply.Header.Get(errorHeader))
		}
	}

	if got := worker1Count.Load() + worker2Count.Load(); got != requests {
		t.Fatalf("total handled = %d, want exactly %d (no duplication, no drops)", got, requests)
	}
	if worker1Count.Load() == 0 || worker2Count.Load() == 0 {
		t.Errorf("expected BOTH workers to receive at least one request (load balanced), got worker1=%d worker2=%d",
			worker1Count.Load(), worker2Count.Load())
	}
}

type countingExtractor struct {
	count *atomic.Int64
}

func (c *countingExtractor) Extract(_ context.Context, _ extractor.ExtractRequest) (extractor.ExtractResult, error) {
	c.count.Add(1)
	return extractor.ExtractResult{Text: "ok", Language: "eng", Pages: 1}, nil
}

func TestAnswerVersion_RepliesWithTheBuildVersion(t *testing.T) {
	url := startEmbeddedNATS(t)
	sub, err := answerVersion(connect(t, url))
	if err != nil {
		t.Fatalf("answerVersion: %v", err)
	}
	defer func() { _ = sub.Unsubscribe() }()

	msg, err := connect(t, url).Request(versionSubject, nil, 2*time.Second)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	if string(msg.Data) != version {
		t.Errorf("reply = %q, want %q", msg.Data, version)
	}
}
