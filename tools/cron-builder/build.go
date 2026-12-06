package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"go/format"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Request/Reply are the wire contract with core/internal/cron/builder.go —
// two separate Go modules, so the shapes are duplicated by hand there; keep
// them in sync.
type Request struct {
	Op     string `json:"op"` // "lint" or "build"
	Source string `json:"source"`
}

type Reply struct {
	OK     bool   `json:"ok"`
	Output string `json:"output"`
	Wasm   []byte `json:"wasm,omitempty"` // base64 in JSON; only on a passing build
}

// forbidden are standard packages user cron code may not import: wasip1
// can't use most of them anyway, but a clear lint message beats a link error.
var forbidden = map[string]bool{
	"unsafe": true, "syscall": true, "os/exec": true, "plugin": true, "net": true, "runtime/cgo": true,
}

// mainWrapper is the generated entry point: the user writes Run, never main.
const mainWrapper = `package main

import (
	"eerp"
	"fmt"
	"os"
)

func main() {
	if err := Run(&eerp.Context{}); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
`

// Builder lints and compiles one cron's source at a time per slot, each in
// a fresh temp dir, with no network (GOPROXY=off; the SDK is a local
// replace).
type Builder struct {
	sdkDir  string
	timeout time.Duration
	slots   chan struct{}
	tmpRoot string
	cache   string
}

// NewBuilder resolves sdkDir (the eerp SDK module) and prepares a private
// temp root and Go build cache.
func NewBuilder(sdkDir string, timeout time.Duration, concurrency int) (*Builder, error) {
	abs, err := filepath.Abs(sdkDir)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(filepath.Join(abs, "go.mod")); err != nil {
		return nil, fmt.Errorf("cron-builder: SDK not found at %s: %w", abs, err)
	}
	tmp, err := os.MkdirTemp("", "cron-builder-")
	if err != nil {
		return nil, err
	}
	if concurrency <= 0 {
		concurrency = 2
	}
	return &Builder{sdkDir: abs, timeout: timeout, slots: make(chan struct{}, concurrency),
		tmpRoot: tmp, cache: filepath.Join(tmp, ".gocache")}, nil
}

// Run serves one request. Failures are replies, never errors: the output
// is what the cron form shows under the editor.
func (b *Builder) Run(ctx context.Context, req Request) Reply {
	if req.Op != "lint" && req.Op != "build" {
		return Reply{Output: fmt.Sprintf("unknown op %q (want lint or build)", req.Op)}
	}
	select {
	case b.slots <- struct{}{}:
		defer func() { <-b.slots }()
	case <-ctx.Done():
		return Reply{Output: "cancelled while waiting for a build slot"}
	}
	ctx, cancel := context.WithTimeout(ctx, b.timeout)
	defer cancel()

	dir, err := os.MkdirTemp(b.tmpRoot, "job-")
	if err != nil {
		return Reply{Output: "cron-builder: " + err.Error()}
	}
	defer os.RemoveAll(dir)

	if msg := checkSource(req.Source); msg != "" {
		return Reply{Output: msg}
	}
	files := map[string]string{
		"go.mod":  "module croncode\n\ngo 1.24\n\nrequire eerp v0.0.0\n\nreplace eerp => " + b.sdkDir + "\n",
		"cron.go": req.Source,
		"main.go": mainWrapper,
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
			return Reply{Output: "cron-builder: " + err.Error()}
		}
	}

	if out, err := b.goCmd(ctx, dir, "vet", "."); err != nil {
		return b.fail(ctx, dir, out, err)
	}
	if req.Op == "lint" {
		return Reply{OK: true}
	}
	if out, err := b.goCmd(ctx, dir, "build", "-trimpath", "-o", "cron.wasm", "."); err != nil {
		return b.fail(ctx, dir, out, err)
	}
	wasm, err := os.ReadFile(filepath.Join(dir, "cron.wasm"))
	if err != nil {
		return Reply{Output: "cron-builder: " + err.Error()}
	}
	return Reply{OK: true, Wasm: wasm}
}

func (b *Builder) fail(ctx context.Context, dir string, out []byte, err error) Reply {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return Reply{Output: fmt.Sprintf("build timed out after %s", b.timeout)}
	}
	msg := strings.ReplaceAll(string(out), dir+string(filepath.Separator), "")
	msg = strings.ReplaceAll(msg, "./cron.go", "cron.go")
	if strings.TrimSpace(msg) == "" {
		msg = err.Error()
	}
	return Reply{Output: strings.TrimSpace(msg)}
}

func (b *Builder) goCmd(ctx context.Context, dir string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "go", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GOOS=wasip1", "GOARCH=wasm", "CGO_ENABLED=0", "GOPROXY=off", "GOFLAGS=-mod=mod",
		"GOTOOLCHAIN=local", "GOCACHE="+b.cache, "GOWORK=off")
	return cmd.CombinedOutput()
}

// checkSource is the lint step that needs no toolchain: imports against the
// allowlist (standard library + eerp) and gofmt formatting. The message
// names cron.go:line:col like the compiler's.
func checkSource(src string) string {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "cron.go", src, parser.ImportsOnly)
	if err != nil {
		return err.Error()
	}
	var msgs []string
	for _, imp := range f.Imports {
		path, _ := strconv.Unquote(imp.Path.Value)
		first, _, _ := strings.Cut(path, "/")
		switch {
		case path == "eerp":
		case forbidden[path] || strings.HasPrefix(path, "net/"):
			msgs = append(msgs, fmt.Sprintf("%s: import %q is not allowed in cron code", fset.Position(imp.Pos()), path))
		case strings.Contains(first, "."):
			msgs = append(msgs, fmt.Sprintf("%s: import %q: only the standard library and eerp can be imported", fset.Position(imp.Pos()), path))
		}
	}
	if formatted, err := format.Source([]byte(src)); err == nil && !bytes.Equal(formatted, []byte(src)) {
		msgs = append(msgs, "cron.go: the code is not gofmt-formatted (run gofmt)")
	}
	return strings.Join(msgs, "\n")
}
