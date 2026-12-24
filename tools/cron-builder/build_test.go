package main

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"
)

const validSource = `package main

import "eerp"

func Run(ctx *eerp.Context) error {
	page, err := ctx.List("crm", eerp.Query{"page_size": "10"})
	if err != nil {
		return err
	}
	ctx.Log("%d leads", page.Total)
	return nil
}
`

func newTestBuilder(t *testing.T) *Builder {
	t.Helper()
	b, err := NewBuilder("sdk/eerp", 120*time.Second, 2)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestBuilder(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles Go to WASM")
	}
	b := newTestBuilder(t)
	ctx := context.Background()
	cases := []struct {
		name       string
		req        Request
		ok         bool
		wantOutput string
		wantWasm   bool
	}{
		{"valid build", Request{Op: "build", Source: validSource}, true, "", true},
		{"lint never returns wasm", Request{Op: "lint", Source: validSource}, true, "", false},
		{"syntax error points at cron.go line", Request{Op: "build", Source: "package main\n\nimport \"eerp\"\n\nfunc Run(ctx *eerp.Context) error {\n\treturn nil +\n}\n"}, false, "cron.go:7", false},
		{"forbidden import", Request{Op: "build", Source: "package main\n\nimport (\n\t\"eerp\"\n\t\"os/exec\"\n)\n\nvar _ = exec.Command\n\nfunc Run(ctx *eerp.Context) error { return nil }\n"}, false, `"os/exec"`, false},
		{"third-party import", Request{Op: "lint", Source: "package main\n\nimport (\n\t\"eerp\"\n\t\"github.com/x/y\"\n)\n\nvar _ = y.Z\n\nfunc Run(ctx *eerp.Context) error { return nil }\n"}, false, `"github.com/x/y"`, false},
		{"not gofmt-formatted", Request{Op: "lint", Source: "package main\nimport \"eerp\"\nfunc Run(ctx *eerp.Context) error {return nil}\n"}, false, "gofmt", false},
		{"vet finding", Request{Op: "lint", Source: "package main\n\nimport (\n\t\"eerp\"\n\t\"fmt\"\n)\n\nfunc Run(ctx *eerp.Context) error {\n\tfmt.Printf(\"%d\\n\", \"x\")\n\treturn nil\n}\n"}, false, "cron.go:9", false},
		{"missing Run", Request{Op: "build", Source: "package main\n"}, false, "Run", false},
		{"infinite loop still compiles", Request{Op: "build", Source: "package main\n\nimport \"eerp\"\n\nfunc Run(ctx *eerp.Context) error {\n\tfor {\n\t}\n}\n"}, true, "", true},
		{"unknown op", Request{Op: "deploy", Source: validSource}, false, "unknown op", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := b.Run(ctx, c.req)
			if r.OK != c.ok {
				t.Fatalf("ok = %v, want %v; output:\n%s", r.OK, c.ok, r.Output)
			}
			if c.wantOutput != "" && !strings.Contains(r.Output, c.wantOutput) {
				t.Errorf("output %q does not contain %q", r.Output, c.wantOutput)
			}
			if strings.Contains(r.Output, b.tmpRoot) {
				t.Errorf("output leaks the temp dir: %s", r.Output)
			}
			if c.wantWasm != (len(r.Wasm) > 0) {
				t.Errorf("wasm returned = %v, want %v", len(r.Wasm) > 0, c.wantWasm)
			}
			if c.wantWasm && !bytes.HasPrefix(r.Wasm, []byte("\x00asm")) {
				t.Error("wasm does not start with the WASM magic")
			}
		})
	}
}

func TestBuilder_Timeout(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles Go to WASM")
	}
	b, err := NewBuilder("sdk/eerp", time.Millisecond, 1)
	if err != nil {
		t.Fatal(err)
	}
	r := b.Run(context.Background(), Request{Op: "build", Source: validSource})
	if r.OK || !strings.Contains(r.Output, "timed out") {
		t.Errorf("got ok=%v output=%q, want a timeout", r.OK, r.Output)
	}
}
