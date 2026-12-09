package module_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"core/internal/module"
	"core/orm"

	"github.com/google/uuid"
)

// purgeFixture is a booted, inactive app module (app_mode) plus a service.
type purgeFixture struct {
	*bootFixture
	reg *module.Registry
	svc *module.PurgeService
}

func newPurgeFixture(t *testing.T, withDependent bool) *purgeFixture {
	t.Helper()
	f := newBootFixture(t)
	ctx := context.Background()
	body := fmt.Sprintf(`{"name": %q, "type": "go", "active": true, "app_mode": true}`, f.name)
	if err := os.WriteFile(f.file, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if withDependent {
		dep := f.name + "_dep"
		dir := filepath.Join(f.root, dep)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		b := fmt.Sprintf(`{"name": %q, "type": "go", "active": true, "depends": [%q]}`, dep, f.name)
		if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(b), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _, _ = f.app.DB.Exec(ctx, `DELETE FROM module_state WHERE name = $1`, dep) })
	}
	t.Cleanup(func() { _, _ = f.app.DB.Exec(ctx, `DELETE FROM module_purge WHERE module_name = $1`, f.name) })
	r := f.boot(t)
	return &purgeFixture{bootFixture: f, reg: r, svc: module.NewPurgeService(f.app.DB, r, nil, nil)}
}

func (p *purgeFixture) deactivate(t *testing.T) {
	t.Helper()
	if _, err := p.reg.SetActive(context.Background(), p.name, false); err != nil {
		t.Fatal(err)
	}
}

// useDelay sets the workspace delay for a test and restores what was there.
func useDelay(t *testing.T, p *purgeFixture, days int) {
	t.Helper()
	ctx := context.Background()
	var existed bool
	_ = p.app.DB.QueryRow(ctx, `SELECT true FROM module_purge_setting LIMIT 1`).Scan(&existed)
	prev, err := p.svc.DelayDays(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if existed {
			_ = p.svc.SetDelayDays(ctx, prev)
		} else {
			_, _ = p.app.DB.Exec(ctx, `DELETE FROM module_purge_setting WHERE id = $1`, "00000000-0000-0000-0000-000000000001")
		}
	})
	if err := p.svc.SetDelayDays(ctx, days); err != nil {
		t.Fatal(err)
	}
}

func TestSchedule(t *testing.T) {
	ctx := context.Background()
	tenant, user := uuid.New(), uuid.New()

	t.Run("active module", func(t *testing.T) {
		p := newPurgeFixture(t, false)
		if _, err := p.svc.Schedule(ctx, p.name, tenant, user); !errors.Is(err, module.ErrModuleActive) {
			t.Fatalf("got %v, want ErrModuleActive", err)
		}
	})
	t.Run("unknown module", func(t *testing.T) {
		p := newPurgeFixture(t, false)
		if _, err := p.svc.Schedule(ctx, "nope_"+p.name, tenant, user); !errors.Is(err, module.ErrModuleNotFound) {
			t.Fatalf("got %v, want ErrModuleNotFound", err)
		}
	})
	t.Run("active dependent", func(t *testing.T) {
		p := newPurgeFixture(t, true)
		p.deactivate(t)
		// Deactivating p turned its dependent off too; a boot from files can still leave it on.
		module.SetGate(p.reg, p.name+"_dep", true)
		if _, err := p.svc.Schedule(ctx, p.name, tenant, user); !errors.Is(err, module.ErrDependentActive) {
			t.Fatalf("got %v, want ErrDependentActive", err)
		}
	})
	t.Run("not purgeable", func(t *testing.T) {
		f := newBootFixture(t) // no app_mode
		r := f.boot(t)
		svc := module.NewPurgeService(f.app.DB, r, nil, nil)
		if _, err := r.SetActive(ctx, f.name, false); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Schedule(ctx, f.name, tenant, user); !errors.Is(err, module.ErrNotPurgeable) {
			t.Fatalf("got %v, want ErrNotPurgeable", err)
		}
	})
	t.Run("ok then pending", func(t *testing.T) {
		p := newPurgeFixture(t, false)
		p.deactivate(t)
		useDelay(t, p, 30)
		got, err := p.svc.Schedule(ctx, p.name, tenant, user)
		if err != nil {
			t.Fatal(err)
		}
		if d := time.Until(got.PurgeAt) - 30*24*time.Hour; d > time.Second || d < -time.Second {
			t.Fatalf("purge_at off by %v", d)
		}
		var tables []string
		if err := json.Unmarshal([]byte(got.Tables), &tables); err != nil || !slices.Equal(tables, p.reg.OwnedTables(p.name)) {
			t.Fatalf("tables %q (%v), want %v", got.Tables, err, p.reg.OwnedTables(p.name))
		}
		if got.Status != "pending" {
			t.Fatalf("status %q", got.Status)
		}
		if got.RequestedBy != user || got.RequestedTenant != tenant {
			t.Fatalf("identity not stored: %+v", got)
		}
		if _, err := p.svc.Schedule(ctx, p.name, tenant, user); !errors.Is(err, module.ErrPurgePending) {
			t.Fatalf("second schedule: got %v, want ErrPurgePending", err)
		}
		views, err := p.svc.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, v := range views {
			found = found || (v.ID == got.ID && v.TableList != nil)
		}
		if !found {
			t.Fatal("scheduled purge missing from List")
		}
	})
}

func TestRollback(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, false)
	p.deactivate(t)
	sched, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New())
	if err != nil {
		t.Fatal(err)
	}
	got, err := p.svc.Rollback(ctx, sched.ID)
	if err != nil || got.Status != "rolled_back" {
		t.Fatalf("rollback: %v %+v", err, got)
	}
	if _, err := p.svc.Rollback(ctx, sched.ID); !errors.Is(err, module.ErrPurgeNotPending) {
		t.Fatalf("second rollback: got %v", err)
	}
	if _, err := p.svc.Rollback(ctx, uuid.New()); !errors.Is(err, module.ErrPurgeNotFound) {
		t.Fatalf("unknown id: got %v", err)
	}
	if _, err := p.reg.SetActive(ctx, p.name, true); err != nil {
		t.Fatalf("activate after rollback: %v", err)
	}
}

func TestSetActive_RefusedWhilePurgePending(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, false)
	p.deactivate(t)
	if _, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := p.reg.SetActive(ctx, p.name, true); !errors.Is(err, module.ErrPurgePending) {
		t.Fatalf("got %v, want ErrPurgePending", err)
	}
}

func TestBoot_PendingPurgeKeepsRowInactive(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, false)
	p.deactivate(t)
	if _, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := p.app.DB.Exec(ctx, `UPDATE module_state SET active = true WHERE name = $1`, p.name); err != nil {
		t.Fatal(err)
	}
	r2 := p.boot(t)
	if active, _ := p.row(t); active || r2.IsActive(p.name) {
		t.Fatalf("row active=%v gate=%v, want both false", active, r2.IsActive(p.name))
	}
	logs, err := r2.Logs(ctx, p.name)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range logs {
		if l.Level == "warn" && strings.Contains(l.Message, "purge is pending") {
			return
		}
	}
	t.Fatal("no warn op-log entry")
}

func TestSetDelayDays(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, false)
	p.deactivate(t)
	for _, bad := range []int{0, 366} {
		if err := p.svc.SetDelayDays(ctx, bad); !errors.Is(err, module.ErrInvalidDelay) {
			t.Fatalf("%d: got %v", bad, err)
		}
	}
	useDelay(t, p, 7)
	got, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New())
	if err != nil {
		t.Fatal(err)
	}
	if d := time.Until(got.PurgeAt) - 7*24*time.Hour; d > time.Second || d < -time.Second {
		t.Fatalf("purge_at off by %v", d)
	}
}

func TestManagerOverlay_ShowsPendingPurge(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, false)
	p.deactivate(t)
	sched, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New())
	if err != nil {
		t.Fatal(err)
	}
	m := module.NewManager([]string{p.root}).WithStates(p.reg.States).WithPurges(p.reg.PendingPurges).
		WithTables(func(string) []string { return []string{"t1", "t2"} })
	got, err := m.Get(ctx, p.name)
	if err != nil {
		t.Fatal(err)
	}
	if tables, _ := got["tables"].([]string); !slices.Equal(tables, []string{"t1", "t2"}) {
		t.Fatalf("tables overlay = %v", got["tables"])
	}
	pur, _ := got["purge"].(map[string]any)
	if pur == nil || pur["id"] != sched.ID {
		t.Fatalf("purge overlay = %v", got["purge"])
	}
}

func TestSchedule_WaitsForModuleLock(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, false)
	p.deactivate(t)
	release := make(chan struct{})
	held := make(chan struct{})
	go func() {
		_ = module.WithModuleLock(ctx, p.app.DB, p.name, func(*orm.Tx) error {
			close(held)
			<-release
			return nil
		})
	}()
	<-held
	done := make(chan error, 1)
	go func() { _, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New()); done <- err }()
	select {
	case <-done:
		t.Fatal("Schedule ran while the module lock was held")
	case <-time.After(300 * time.Millisecond):
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestSchedule_TransitiveDependentActive(t *testing.T) {
	ctx := context.Background()
	f := newBootFixture(t)
	body := fmt.Sprintf(`{"name": %q, "type": "go", "active": true, "app_mode": true}`, f.name)
	if err := os.WriteFile(f.file, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	// top → mid → f.name, like event → sale → warehouse.
	mid, top := f.name+"_mid", f.name+"_top"
	f.addModule(t, mid, f.name)
	f.addModule(t, top, mid)
	t.Cleanup(func() { _, _ = f.app.DB.Exec(ctx, `DELETE FROM module_purge WHERE module_name = $1`, f.name) })
	r := f.boot(t)
	for _, n := range []string{mid, f.name} {
		if _, err := r.SetActive(ctx, n, false); err != nil {
			t.Fatal(err)
		}
	}
	// Deactivating mid turned top off too; a boot from files can still leave it on.
	module.SetGate(r, top, true)
	svc := module.NewPurgeService(f.app.DB, r, nil, nil)
	if _, err := svc.Schedule(ctx, f.name, uuid.New(), uuid.New()); !errors.Is(err, module.ErrDependentActive) {
		t.Fatalf("got %v, want ErrDependentActive (top is active through mid)", err)
	}
}

func TestSetActive_RefusedWhileDependencyPurgePending(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, true)
	dep := p.name + "_dep"
	if _, err := p.reg.SetActive(ctx, dep, false); err != nil {
		t.Fatal(err)
	}
	p.deactivate(t)
	if _, err := p.svc.Schedule(ctx, p.name, uuid.New(), uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := p.reg.SetActive(ctx, dep, true); !errors.Is(err, module.ErrPurgePending) {
		t.Fatalf("got %v, want ErrPurgePending", err)
	}
	if p.reg.IsActive(dep) {
		t.Fatal("dependent activated over its dependency's pending purge")
	}
}

func TestSetActive_WaitsForDependencyLock(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, true)
	dep := p.name + "_dep"
	if _, err := p.reg.SetActive(ctx, dep, false); err != nil {
		t.Fatal(err)
	}
	p.deactivate(t)
	release := make(chan struct{})
	held := make(chan struct{})
	go func() {
		_ = module.WithModuleLock(ctx, p.app.DB, p.name, func(*orm.Tx) error {
			close(held)
			<-release
			return nil
		})
	}()
	<-held
	done := make(chan error, 1)
	go func() { _, err := p.reg.SetActive(ctx, dep, true); done <- err }()
	select {
	case <-done:
		close(release)
		t.Fatal("SetActive ran while its dependency's module lock was held")
	case <-time.After(300 * time.Millisecond):
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestSetActive_DeactivationCascadesToDependents(t *testing.T) {
	ctx := context.Background()
	f := newBootFixture(t)
	f.write(t, true)
	// top → mid → f.name, plus other → f.name already inactive.
	mid, top, other := f.name+"_mid", f.name+"_top", f.name+"_other"
	f.addModule(t, mid, f.name)
	f.addModule(t, top, mid)
	f.addModule(t, other, f.name)
	r := f.boot(t)
	if _, err := r.SetActive(ctx, other, false); err != nil {
		t.Fatal(err)
	}

	got := r.Links(f.name)["active_dependents"]
	if len(got) != 2 || got[0].Name != mid || got[1].Name != top {
		t.Fatalf("active_dependents = %+v, want [%s %s]", got, mid, top)
	}
	out, err := r.SetActive(ctx, f.name, false)
	if err != nil {
		t.Fatal(err)
	}
	if d, _ := out["deactivated"].([]string); !slices.Equal(d, []string{mid, top}) {
		t.Fatalf("deactivated = %v, want [%s %s]", out["deactivated"], mid, top)
	}
	for _, n := range []string{f.name, mid, top, other} {
		if r.IsActive(n) || f.moduleFileActive(t, n) {
			t.Fatalf("%s still active (gate %v, module.json %v)", n, r.IsActive(n), f.moduleFileActive(t, n))
		}
	}
	if d, _ := out["active_dependents"].([]module.Dependent); len(d) != 0 {
		t.Fatalf("active_dependents after = %v, want none", d)
	}

	// Activating top brings its whole dependency chain back, not the sibling.
	if got := r.Links(top)["inactive_dependencies"]; len(got) != 2 || got[0].Name != f.name || got[1].Name != mid {
		t.Fatalf("inactive_dependencies = %+v, want [%s %s]", got, f.name, mid)
	}
	out, err = r.SetActive(ctx, top, true)
	if err != nil {
		t.Fatal(err)
	}
	if a, _ := out["activated"].([]string); !slices.Equal(a, []string{f.name, mid}) {
		t.Fatalf("activated = %v, want [%s %s]", out["activated"], f.name, mid)
	}
	for _, n := range []string{f.name, mid, top} {
		if !r.IsActive(n) || !f.moduleFileActive(t, n) {
			t.Fatalf("%s not active (gate %v, module.json %v)", n, r.IsActive(n), f.moduleFileActive(t, n))
		}
	}
	if r.IsActive(other) || f.moduleFileActive(t, other) {
		t.Fatal("a sibling was activated")
	}
}

func TestSetActive_DeactivatingALeafLeavesParents(t *testing.T) {
	ctx := context.Background()
	p := newPurgeFixture(t, true)
	dep := p.name + "_dep"
	out, err := p.reg.SetActive(ctx, dep, false)
	if err != nil {
		t.Fatal(err)
	}
	if d, _ := out["deactivated"].([]string); len(d) != 0 {
		t.Fatalf("deactivated = %v, want none", d)
	}
	if !p.reg.IsActive(p.name) {
		t.Fatal("parent deactivated with its dependent")
	}
}
