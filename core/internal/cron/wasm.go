package cron

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/bytecodealliance/wasmtime-go/v50"
	"github.com/google/uuid"
)

// APIRequest is one call a code cron makes through its SDK (tools/cron-
// builder/sdk/eerp): an EERP API operation, never a URL elsewhere.
type APIRequest struct {
	Method string            `json:"method"`
	Path   string            `json:"path"`
	Query  map[string]string `json:"query,omitempty"`
	Body   json.RawMessage   `json:"body,omitempty"`
}

// APIResponse goes back to the cron code: the API's status and JSON, or an
// error the call never reached the API for.
type APIResponse struct {
	Status int    `json:"status"`
	Data   any    `json:"data,omitempty"`
	Error  string `json:"error,omitempty"`
}

// APICaller runs a cron's API call as its run-as user, through the API
// router (internal/app wires it to the MCP bridge's CallAs).
type APICaller interface {
	Call(ctx context.Context, tenant, user uuid.UUID, req APIRequest) (APIResponse, error)
}

const (
	epochTick     = 100 * time.Millisecond
	moduleCacheN  = 32
	maxRequestLen = 1 << 20
)

// Runner runs code crons' WASM in Wasmtime: a fresh store per run with no
// files, env or args, a memory cap (store limiter) and a time cap (epoch
// interruption), and the two host functions of the eerp SDK.
type Runner struct {
	engine *wasmtime.Engine
	api    APICaller

	mu       sync.Mutex
	modules  map[string]*wasmtime.Module // compiled, by source hash
	order    []string                    // oldest first, for eviction
	compiles int
	ticker   sync.Once
}

// NewRunner builds the runner's own engine (epoch interruption on).
func NewRunner(api APICaller) *Runner {
	cfg := wasmtime.NewConfig()
	cfg.SetEpochInterruption(true)
	return &Runner{engine: wasmtime.NewEngineWithConfig(cfg), api: api, modules: map[string]*wasmtime.Module{}}
}

// API is the caller the runner's host functions use.
func (r *Runner) API() APICaller { return r.api }

func (r *Runner) module(wasm []byte, hash string) (*wasmtime.Module, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if m, ok := r.modules[hash]; ok {
		return m, nil
	}
	m, err := wasmtime.NewModule(r.engine, wasm)
	if err != nil {
		return nil, fmt.Errorf("invalid wasm: %w", err)
	}
	r.compiles++
	r.modules[hash] = m
	r.order = append(r.order, hash)
	if len(r.order) > moduleCacheN {
		delete(r.modules, r.order[0])
		r.order = r.order[1:]
	}
	return m, nil
}

// run is one execution's state, shared with its host functions.
type run struct {
	ctx      context.Context
	r        *Runner
	tenant   uuid.UUID
	user     uuid.UUID
	maxCalls int
	calls    int
	limitHit bool
	pending  []byte
}

// Run executes c's compiled module once under lim. Everything the module
// prints (stdout/stderr) goes to logf; an error means the run failed and
// says why (timeout, memory limit, call limit, exit status, trap).
func (r *Runner) Run(ctx context.Context, c Cron, wasm []byte, sourceHash string, lim Limits, logf func(string, ...any)) error {
	if c.RunAsUserID == nil {
		return errors.New("no run_as_user configured")
	}
	r.ticker.Do(func() {
		go func() {
			for range time.Tick(epochTick) {
				r.engine.IncrementEpoch()
			}
		}()
	})
	mod, err := r.module(wasm, sourceHash)
	if err != nil {
		return err
	}

	dir, err := os.MkdirTemp("", "cron-run-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	stdout, stderr := filepath.Join(dir, "stdout"), filepath.Join(dir, "stderr")
	wasi := wasmtime.NewWasiConfig()
	if err := wasi.SetStdoutFile(stdout); err != nil {
		return err
	}
	if err := wasi.SetStderrFile(stderr); err != nil {
		return err
	}

	store := wasmtime.NewStore(r.engine)
	store.SetWasi(wasi)
	memLimit := int64(lim.MemoryMB) << 20
	store.Limiter(memLimit, -1, -1, -1, -1)
	store.SetEpochDeadline(uint64(time.Duration(lim.TimeoutSeconds) * time.Second / epochTick))

	st := &run{ctx: ctx, r: r, tenant: c.TenantID, user: *c.RunAsUserID, maxCalls: lim.MaxAPICalls}
	linker := wasmtime.NewLinker(r.engine)
	if err := linker.DefineWasi(); err != nil {
		return err
	}
	if err := linker.FuncWrap("eerp", "call", st.call); err != nil {
		return err
	}
	if err := linker.FuncWrap("eerp", "result", st.result); err != nil {
		return err
	}

	inst, err := linker.Instantiate(store, mod)
	if err == nil {
		start := inst.GetExport(store, "_start")
		if start == nil || start.Func() == nil {
			err = errors.New("the module has no _start")
		} else {
			_, err = start.Func().Call(store)
		}
	}
	var errText string
	for _, f := range []string{stdout, stderr} {
		if out, rerr := os.ReadFile(f); rerr == nil && len(out) > 0 {
			if f == stderr {
				errText = string(out)
			}
			for line := range strings.SplitSeq(strings.TrimRight(string(out), "\n"), "\n") {
				logf("%s", line)
			}
		}
	}
	if st.limitHit {
		return fmt.Errorf("API call limit (%d) reached", lim.MaxAPICalls)
	}
	return classify(err, errText, lim)
}

// classify turns Wasmtime's outcome into the reason a user can act on.
func classify(err error, stderr string, lim Limits) error {
	if err == nil {
		return nil
	}
	// Past the store limiter memory.grow fails; Go's runtime then prints
	// "out of memory" and aborts. Name the cap rather than the abort.
	if strings.Contains(stderr, "out of memory") {
		return fmt.Errorf("memory limit (%d MB) reached", lim.MemoryMB)
	}
	var werr *wasmtime.Error
	if errors.As(err, &werr) {
		if status, ok := werr.ExitStatus(); ok {
			if status == 0 {
				return nil
			}
			return fmt.Errorf("exited with status %d", status)
		}
	}
	var trap *wasmtime.Trap
	if errors.As(err, &trap) {
		if code := trap.Code(); code != nil && *code == wasmtime.Interrupt {
			return fmt.Errorf("timeout (%d s) reached", lim.TimeoutSeconds)
		}
	}
	return err
}

func (st *run) memory(caller *wasmtime.Caller) ([]byte, error) {
	ext := caller.GetExport("memory")
	if ext == nil || ext.Memory() == nil {
		return nil, errors.New("the module exports no memory")
	}
	return ext.Memory().UnsafeData(caller), nil
}

// call is the eerp.call host function: read the JSON request at ptr, run
// it, keep the JSON response for eerp.result and return its length.
func (st *run) call(caller *wasmtime.Caller, ptr, n int32) (int32, *wasmtime.Trap) {
	mem, err := st.memory(caller)
	if err != nil {
		return 0, wasmtime.NewTrap(err.Error())
	}
	if ptr < 0 || n < 0 || n > maxRequestLen || int(ptr)+int(n) > len(mem) {
		return 0, wasmtime.NewTrap("eerp.call: request out of bounds")
	}
	var resp APIResponse
	var req APIRequest
	switch {
	case st.calls >= st.maxCalls:
		st.limitHit = true
		resp.Error = fmt.Sprintf("API call limit (%d) reached", st.maxCalls)
	case json.Unmarshal(mem[ptr:ptr+n], &req) != nil:
		resp.Error = "malformed request"
	default:
		st.calls++
		if r, err := st.r.api.Call(st.ctx, st.tenant, st.user, req); err != nil {
			resp.Error = err.Error()
		} else {
			resp = r
		}
	}
	st.pending, _ = json.Marshal(resp)
	return int32(len(st.pending)), nil
}

// result is the eerp.result host function: copy the pending response to ptr.
func (st *run) result(caller *wasmtime.Caller, ptr int32) *wasmtime.Trap {
	mem, err := st.memory(caller)
	if err != nil {
		return wasmtime.NewTrap(err.Error())
	}
	if ptr < 0 || int(ptr)+len(st.pending) > len(mem) {
		return wasmtime.NewTrap("eerp.result: buffer out of bounds")
	}
	copy(mem[ptr:], st.pending)
	st.pending = nil
	return nil
}
