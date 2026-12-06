package cron

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bytecodealliance/wasmtime-go/v50"
	"github.com/google/uuid"
)

// wat builds a module with WASI fd_write/proc_exit, the eerp host imports,
// one exported memory, the given data segments and _start body.
func wat(t *testing.T, data, body string) []byte {
	t.Helper()
	bin, err := wasmtime.Wat2Wasm(`(module
	  (import "wasi_snapshot_preview1" "fd_write" (func $fd_write (param i32 i32 i32 i32) (result i32)))
	  (import "wasi_snapshot_preview1" "proc_exit" (func $proc_exit (param i32)))
	  (import "eerp" "call" (func $call (param i32 i32) (result i32)))
	  (import "eerp" "result" (func $result (param i32)))
	  (memory (export "memory") 1)
	  ` + data + `
	  (func (export "_start") ` + body + `))`)
	if err != nil {
		t.Fatal(err)
	}
	return bin
}

// print writes len bytes at ptr to stdout (iovec at 0, nwritten at 8).
const printFn = `(i32.store (i32.const 0) (local.get 0)) (i32.store (i32.const 4) (local.get 1))
	(drop (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))`

type fakeAPI struct {
	mu    sync.Mutex
	calls []APIRequest
	who   [2]uuid.UUID
}

func (f *fakeAPI) Call(_ context.Context, tenant, user uuid.UUID, req APIRequest) (APIResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, req)
	f.who = [2]uuid.UUID{tenant, user}
	return APIResponse{Status: 200, Data: map[string]any{"ok": true}}, nil
}

func runWasm(t *testing.T, r *Runner, bin []byte, hash string, lim Limits) (string, error) {
	t.Helper()
	user := uuid.New()
	c := Cron{Name: "t", RunAsUserID: &user}
	c.TenantID = uuid.New()
	var log strings.Builder
	err := r.Run(context.Background(), c, bin, hash, lim, func(f string, a ...any) { fmt.Fprintf(&log, f+"\n", a...) })
	return log.String(), err
}

func TestRunner_Stdout(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	bin := wat(t, `(data (i32.const 100) "hello cron\n")`, `(local i32 i32) (local.set 0 (i32.const 100)) (local.set 1 (i32.const 11)) `+printFn)
	log, err := runWasm(t, r, bin, "h-stdout", DefaultLimits())
	if err != nil || !strings.Contains(log, "hello cron") {
		t.Errorf("log %q, err %v", log, err)
	}
}

func TestRunner_ExitStatus(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	bin := wat(t, "", `(call $proc_exit (i32.const 1))`)
	if _, err := runWasm(t, r, bin, "h-exit", DefaultLimits()); err == nil || !strings.Contains(err.Error(), "status 1") {
		t.Errorf("err = %v, want exit status 1", err)
	}
	bin = wat(t, "", `(call $proc_exit (i32.const 0))`)
	if _, err := runWasm(t, r, bin, "h-exit0", DefaultLimits()); err != nil {
		t.Errorf("exit 0 = %v", err)
	}
}

func TestRunner_Timeout(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	bin := wat(t, "", `(loop $l (br $l))`)
	start := time.Now()
	_, err := runWasm(t, r, bin, "h-loop", Limits{MemoryMB: 64, TimeoutSeconds: 1, MaxAPICalls: 10})
	if err == nil || !strings.Contains(err.Error(), "timeout") {
		t.Errorf("err = %v, want timeout", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Errorf("timeout took %s", time.Since(start))
	}
}

func TestRunner_Memory(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	// 300 pages = ~19 MB > 16 MB: grow fails (-1); like Go's runtime, the
	// module then prints "out of memory" on stderr and traps.
	bin := wat(t, `(data (i32.const 100) "fatal error: out of memory\n")`,
		`(if (i32.eq (memory.grow (i32.const 300)) (i32.const -1)) (then
		  (i32.store (i32.const 0) (i32.const 100)) (i32.store (i32.const 4) (i32.const 27))
		  (drop (call $fd_write (i32.const 2) (i32.const 0) (i32.const 1) (i32.const 8)))
		  unreachable))`)
	if _, err := runWasm(t, r, bin, "h-mem", Limits{MemoryMB: 16, TimeoutSeconds: 10, MaxAPICalls: 10}); err == nil || !strings.Contains(err.Error(), "memory limit") {
		t.Errorf("err = %v, want memory limit", err)
	}
}

const callModuleData = `(data (i32.const 100) "{\"method\":\"GET\",\"path\":\"/api/v1/crm\",\"query\":{\"page\":\"1\"}}")`

// callBody calls the API once and prints the response.
const callBody = `(local i32 i32) (local.set 1 (call $call (i32.const 100) (i32.const 58)))
	(call $result (i32.const 1000)) (local.set 0 (i32.const 1000)) ` + printFn

func TestRunner_APICall(t *testing.T) {
	api := &fakeAPI{}
	r := NewRunner(api)
	bin := wat(t, callModuleData, callBody)
	user := uuid.New()
	c := Cron{Name: "t", RunAsUserID: &user}
	c.TenantID = uuid.New()
	var log strings.Builder
	err := r.Run(context.Background(), c, bin, "h-call", DefaultLimits(), func(f string, a ...any) { fmt.Fprintf(&log, f+"\n", a...) })
	if err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 1 || api.calls[0].Path != "/api/v1/crm" || api.calls[0].Query["page"] != "1" || api.who != [2]uuid.UUID{c.TenantID, user} {
		t.Fatalf("calls %+v as %v", api.calls, api.who)
	}
	var resp APIResponse
	line := log.String()[strings.Index(log.String(), "{"):]
	if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &resp); err != nil || resp.Status != 200 {
		t.Errorf("module saw %q (%v)", line, err)
	}
}

func TestRunner_CallLimit(t *testing.T) {
	api := &fakeAPI{}
	r := NewRunner(api)
	bin := wat(t, callModuleData, `(drop (call $call (i32.const 100) (i32.const 58))) (drop (call $call (i32.const 100) (i32.const 58)))`)
	_, err := runWasm(t, r, bin, "h-limit", Limits{MemoryMB: 64, TimeoutSeconds: 10, MaxAPICalls: 1})
	if err == nil || !strings.Contains(err.Error(), "API call limit") {
		t.Errorf("err = %v, want API call limit", err)
	}
	if len(api.calls) != 1 {
		t.Errorf("%d calls reached the API, want 1", len(api.calls))
	}
}

func TestRunner_BadPointer(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	bin := wat(t, "", `(drop (call $call (i32.const 65000) (i32.const 10000)))`)
	if _, err := runWasm(t, r, bin, "h-ptr", DefaultLimits()); err == nil {
		t.Error("an out-of-bounds request pointer did not fail the run")
	}
}

func TestRunner_MemoryWithinLimit(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	// 200 pages = 12.5 MB < 16 MB: the grow succeeds.
	bin := wat(t, "", `(if (i32.eq (memory.grow (i32.const 200)) (i32.const -1)) (then unreachable))`)
	if _, err := runWasm(t, r, bin, "h-mem-ok", Limits{MemoryMB: 16, TimeoutSeconds: 10, MaxAPICalls: 10}); err != nil {
		t.Errorf("grow within the limit failed: %v", err)
	}
}

func TestRunner_CompileCache(t *testing.T) {
	r := NewRunner(&fakeAPI{})
	bin := wat(t, "", `(nop)`)
	for range 2 {
		if _, err := runWasm(t, r, bin, "h-cache", DefaultLimits()); err != nil {
			t.Fatal(err)
		}
	}
	if r.compiles != 1 {
		t.Errorf("compiled %d times, want 1", r.compiles)
	}
}
