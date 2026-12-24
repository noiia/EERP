package migrator

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"core/tools/eerp-upgrade/internal/domain"
)

// Old releases may run long backfills on a large database before they listen.
const healthTimeout = 30 * time.Minute

// Release boots a past EERP release against a database so that release's own
// migrations bring it to its schema. The release is built from a git worktree;
// Close removes it.
type Release struct {
	tag, version string
	repoRoot     string // the EERP checkout the worktree hangs off
	worktree     string
	bin          string
	cfgDir       string         // the user config's directory, for its relative paths
	cfg          map[string]any // the user config, raw: old releases know other keys
}

// PrepareRelease checks out tag in a temporary git worktree and builds its core.
func PrepareRelease(ctx context.Context, cfgPath, tag string) (*Release, error) {
	ver := domain.Normalize(tag)
	// A tag that doesn't parse falls through to git's "unknown tag".
	if c, err := domain.Compare(ver, domain.Floor); err == nil && c < 0 {
		return nil, fmt.Errorf("-to %s is older than the oldest supported release %s", tag, domain.Floor)
	}
	root, err := gitOut(ctx, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, fmt.Errorf("-to needs an EERP git checkout as working directory: %s", root)
	}
	if _, err := gitOut(ctx, "-C", root, "rev-parse", "--verify", "--quiet", "refs/tags/"+tag); err != nil {
		return nil, fmt.Errorf("unknown release tag %s (is it fetched? git fetch --tags)", tag)
	}
	cfg, cfgDir, err := readRawConfig(cfgPath)
	if err != nil {
		return nil, err
	}
	wt, err := os.MkdirTemp("", "eerp-release-")
	if err != nil {
		return nil, err
	}
	r := &Release{tag: tag, version: ver, repoRoot: root, worktree: wt, bin: filepath.Join(wt, "eerp"), cfgDir: cfgDir, cfg: cfg}
	// worktree add needs a missing or empty dir; MkdirTemp's empty dir is accepted.
	if out, err := gitOut(ctx, "-C", root, "worktree", "add", "--detach", wt, tag); err != nil {
		os.RemoveAll(wt)
		return nil, fmt.Errorf("git worktree add: %s", out)
	}
	build := exec.CommandContext(ctx, "go", "build", "-C", filepath.Join(wt, "core"),
		"-ldflags", "-X core/internal/version.Version="+ver, "-o", r.bin, "./cmd/app")
	if out, err := build.CombinedOutput(); err != nil {
		_ = r.Close()
		return nil, fmt.Errorf("build %s: %w\n%s", tag, err, out)
	}
	return r, nil
}

func readRawConfig(path string) (map[string]any, string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, "", err
	}
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, "", fmt.Errorf("read %s: %w", path, err)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, "", err
	}
	return cfg, filepath.Dir(abs), nil
}

func gitOut(ctx context.Context, args ...string) (string, error) {
	out, err := exec.CommandContext(ctx, "git", args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// Close removes the worktree, including its config file with secrets.
func (r *Release) Close() error {
	ctx := context.Background()
	out, err := gitOut(ctx, "-C", r.repoRoot, "worktree", "remove", "--force", r.worktree)
	if err == nil {
		return nil
	}
	// The dir holds upgrade-config.json with secrets: never leave it behind.
	_ = os.RemoveAll(r.worktree)
	_, _ = gitOut(ctx, "-C", r.repoRoot, "worktree", "prune")
	return fmt.Errorf("git worktree remove: %s", out)
}

func (r *Release) Version() string { return r.version }

// Migrate boots the release on dbName until /health answers, which happens
// after its boot migration, then stops it.
func (r *Release) Migrate(ctx context.Context, dbName string) error {
	port, err := freePort()
	if err != nil {
		return err
	}
	cfgFile, err := r.writeConfig(dbName, port)
	if err != nil {
		return err
	}
	logFile := filepath.Join(r.worktree, "release.log")
	proc, err := r.start(cfgFile, logFile)
	if err != nil {
		return err
	}
	logTail := func() string { b, _ := os.ReadFile(logFile); return tail(bytes.TrimSpace(b), 50) }
	return proc.waitHealthy(ctx, "http://127.0.0.1:"+strconv.Itoa(port)+"/health", func(err error) error {
		return fmt.Errorf("release %s %v:\n%s", r.tag, err, logTail())
	})
}

func (r *Release) writeConfig(dbName string, port int) (string, error) {
	raw, err := json.Marshal(releaseConfig(r.cfg, r.cfgDir, r.worktree, dbName, port))
	if err != nil {
		return "", err
	}
	path := filepath.Join(r.worktree, "upgrade-config.json")
	return path, os.WriteFile(path, raw, 0o600)
}

// releaseConfig derives the old release's config: this database, a private
// listener, and every external service off. Unknown keys are ignored by old cores.
func releaseConfig(user map[string]any, cfgDir, worktree, dbName string, port int) map[string]any {
	c := make(map[string]any, len(user)+16)
	for k, v := range user {
		c[k] = v
	}
	for _, k := range []string{"s3_endpoint", "s3_bucket", "s3_access_key", "s3_secret_key", "nats_url", "redis_url",
		"smtp_host", "pdf_service_url", "frontend_base_url", "backup_dir", "mcp_oauth_issuer"} {
		c[k] = ""
	}
	// Relative paths resolve against the config file's directory, which is now the worktree.
	if p, ok := c["api_config_path"].(string); ok && p != "" && !filepath.IsAbs(p) {
		c["api_config_path"] = filepath.Join(cfgDir, p)
	}
	c["mcp_enabled"] = false
	c["cron_log_dir"] = filepath.Join(worktree, "cron-logs")
	c["db_name"] = dbName
	c["environment"] = "production"
	c["backend_port"] = port
	c["backend_host"] = "127.0.0.1"
	c["module_root"] = []string{filepath.Join(worktree, "core", "modules")}
	return c
}

// process is a started release server.
type process struct {
	cmd    *exec.Cmd
	exited chan error
	log    *os.File
}

func (r *Release) start(cfgFile, logFile string) (*process, error) {
	lf, err := os.Create(logFile)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(r.bin, "-config", cfgFile) // not CommandContext: stop() stops it gracefully
	cmd.Dir = filepath.Join(r.worktree, "core")
	cmd.Stdout, cmd.Stderr = lf, lf
	// shortcut: Linux-only (the tool targets Linux); the release dies with the tool.
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGTERM}
	if err := cmd.Start(); err != nil {
		lf.Close()
		return nil, err
	}
	p := &process{cmd: cmd, exited: make(chan error, 1), log: lf}
	go func() { p.exited <- cmd.Wait() }()
	return p, nil
}

// stop sends SIGTERM, then SIGKILL after 10 s.
func (p *process) stop() {
	defer p.log.Close()
	_ = p.cmd.Process.Signal(syscall.SIGTERM)
	select {
	case <-p.exited:
	case <-time.After(10 * time.Second):
		_ = p.cmd.Process.Kill()
		<-p.exited
	}
}

// waitHealthy polls url until it answers 200, then stops the process. fail
// decorates a failure with the release's log.
func (p *process) waitHealthy(ctx context.Context, url string, fail func(error) error) error {
	client := &http.Client{Timeout: 2 * time.Second}
	deadline := time.NewTimer(healthTimeout)
	defer deadline.Stop()
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			p.stop()
			return ctx.Err()
		case err := <-p.exited:
			p.log.Close()
			return fail(fmt.Errorf("exited before becoming healthy (%v)", err))
		case <-deadline.C:
			p.stop()
			return fail(fmt.Errorf("not healthy after %s", healthTimeout))
		case <-tick.C:
			if healthy(ctx, client, url) {
				p.stop()
				return nil
			}
		}
	}
}

func healthy(ctx context.Context, client *http.Client, url string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func tail(b []byte, n int) string {
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}
