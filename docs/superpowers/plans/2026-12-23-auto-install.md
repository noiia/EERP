# auto_install on First Boot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Honor `module.json`'s `auto_install` flag at first boot so a module shipped with `active: false, auto_install: true` seeds active, without ever resurrecting a module deactivated afterwards.

**Architecture:** One rule inside `reconcile`'s `stored == nil` branch in `core/internal/module/state.go`: `auto_install: true` forces the seeded `Active: true`. `syncState` already rewrites the file, upserts the row, and opens the gate; no other code changes.

**Tech Stack:** Go 1.27.5 (`export PATH=/home/diskmth/.local/go-1.27.5/bin:$PATH` in every shell), Postgres via `core/internal/testdb` (`TEST_DSN`).

**Spec:** `docs/superpowers/specs/2026-12-23-auto-install-design.md`

## Global Constraints

- First boot only: only when `stored == nil`. A stored row (any later boot) must never be flipped by `auto_install`.
- Pending-purge guard in `syncState` still outranks activation; do not touch it.
- Dependencies are not pulled in; do not touch `SetActive` or `bootLocked`.
- Existing tests must keep passing unchanged except where this plan says to extend them.
- Commit on branch `feat/auto-install` only. One commit per task, conventional subject, English.

## Review Focus

- A file with `active: true, auto_install: true` on first boot (no regression: already active).
- A file whose `auto_install` is a non-bool JSON value (e.g. `"yes"`): must not panic and must not activate; treat only literal `true` as set.
- Reboot after auto-install: the rewritten stamped file must not deactivate the module on the next boot (covered by the stored-row rule, asserted in Task 2).

---

### Task 1: `reconcile` seeds active from `auto_install`

**Files:**
- Modify: `core/internal/module/state.go` (`reconcile`, `stored == nil` branch only)
- Test: `core/internal/module/state_test.go` (`TestReconcile`)

**Interfaces:**
- Consumes: `reconcile(stored *ModuleState, fileBytes []byte) (ModuleState, error)` — unchanged signature.
- Produces: seeded `ModuleState.Active == true` when the file decodes `auto_install` to bool `true`, regardless of file `active`.

- [ ] **Step 1: Write the failing tests**

Add three subtests to `TestReconcile` in `state_test.go`:

```go
t.Run("new module with auto_install seeds active", func(t *testing.T) {
    f := `{"name":"crm","active":false,"auto_install":true}`
    n, err := reconcile(nil, []byte(f))
    if err != nil || !n.Active || n.ManifestHash != h(f) || n.Name != "crm" {
        t.Fatalf("got %+v %v", n, err)
    }
})
t.Run("new module with auto_install false keeps file active", func(t *testing.T) {
    f := `{"name":"crm","active":false,"auto_install":false}`
    n, err := reconcile(nil, []byte(f))
    if err != nil || n.Active {
        t.Fatalf("got %+v %v", n, err)
    }
})
t.Run("stored inactive row is not resurrected by auto_install", func(t *testing.T) {
    f := `{"name":"crm","active":false,"auto_install":true}`
    s := &ModuleState{Name: "crm", Active: false, Manifest: f, ManifestHash: h(f)}
    n, err := reconcile(s, []byte(f))
    if err != nil || n.Active {
        t.Fatalf("got %+v %v", n, err)
    }
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core && go test ./internal/module/ -run TestReconcile -v`
Expected: FAIL on "new module with auto_install seeds active" (`Active` false).

- [ ] **Step 3: Implement**

In the `stored == nil` branch of `reconcile`, after computing `fileActive`:

```go
if autoInstall, _ := file["auto_install"].(bool); autoInstall {
    fileActive = true
}
```

Add a one-line comment above it: `// auto_install only acts at first boot: once a row exists, the database owns active.`

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core && go test ./internal/module/ -run TestReconcile -v`
Expected: PASS (all subtests).

- [ ] **Step 5: Commit**

```bash
git add core/internal/module/state.go core/internal/module/state_test.go
git commit -m "feat(module): honor auto_install when seeding a new module state"
```

---

### Task 2: Boot-level proof with a real database

**Files:**
- Modify: `core/internal/module/state_db_test.go` (fixture helper + two tests)

**Interfaces:**
- Consumes: `bootFixture` in `state_db_test.go` (`write(t, active bool)`, `boot(t)`, `row(t)`, `fileActive(t)`, `r.IsActive(name)`, `r.SetActive(ctx, name, want)`).
- Produces: `bootFixture.writeAutoInstall(t, active, autoInstall bool)` writing a `module.json` with both keys; the two tests below.

- [ ] **Step 1: Add the fixture helper and write the failing tests**

Add next to `write`:

```go
// writeAutoInstall writes module.json with explicit auto_install, for the
// first-boot auto_install tests.
func (f *bootFixture) writeAutoInstall(t *testing.T, active, autoInstall bool) {
    t.Helper()
    b := fmt.Sprintf("{\n    \"name\": %q,\n    \"type\": \"go\",\n    \"active\": %v,\n    \"auto_install\": %v\n}\n", f.name, active, autoInstall)
    if err := os.WriteFile(f.file, []byte(b), 0o644); err != nil {
        t.Fatal(err)
    }
}
```

Then:

```go
func TestBoot_AutoInstallActivatesOnFirstBoot(t *testing.T) {
    f := newBootFixture(t)
    f.writeAutoInstall(t, false, true)
    r := f.boot(t)
    if active, _ := f.row(t); !active || !r.IsActive(f.name) {
        t.Fatalf("row active=%v registry=%v, want true", active, r.IsActive(f.name))
    }
    if !f.fileActive(t) {
        t.Fatal("module.json should have been rewritten to active:true")
    }
}

func TestBoot_AutoInstallDoesNotResurrectDeactivated(t *testing.T) {
    f := newBootFixture(t)
    f.writeAutoInstall(t, false, true)
    r := f.boot(t)
    if _, err := r.SetActive(context.Background(), f.name, false); err != nil {
        t.Fatal(err)
    }
    r2 := f.boot(t)
    if r2.IsActive(f.name) {
        t.Fatal("auto_install resurrected a module deactivated after first boot")
    }
    if active, _ := f.row(t); active {
        t.Fatal("row should stay inactive")
    }
}
```

- [ ] **Step 2: Run tests to verify the behavior**

Run: `cd core && TEST_DSN=postgres://postgres:ci_test_password@localhost:5432/poc go test ./internal/module/ -run 'TestBoot_AutoInstall|TestBoot_KeepsDeactivated|TestBoot_SeedsStateFromFile' -v -count=1`
Expected: PASS once Task 1 is in. If no Postgres is reachable locally, run the same with `TEST_DSN` unset and confirm the tests skip (not fail) — record that in the report and rely on Task 1 plus CI's Postgres service for the DB proof. Do not fake a DSN.

- [ ] **Step 3: Run the full module package**

Run: `cd core && go test ./internal/module/... -count=1` (with `TEST_DSN` if a database is available).
Expected: PASS (or clean skips of DB tests only).

- [ ] **Step 4: Commit**

```bash
git add core/internal/module/state_db_test.go
git commit -m "test(module): prove auto_install activates once, never resurrects"
```

---

### Task 3: Package verification

**Files:** none (verification only)

- [ ] **Step 1: Verify**

Run: `cd core && go vet ./internal/module/... && go test ./internal/module/... -count=1`
Expected: clean. Run the `TEST_DSN` variant if Postgres is up; otherwise state explicitly in the report that DB tests were skipped locally and rely on the CI gate.

- [ ] **Step 2: Confirm scope**

Run: `git log --oneline origin/dev..HEAD && git diff --stat origin/dev...HEAD`
Expected: exactly the spec commit plus Tasks 1-2 commits, touching only `core/internal/module/state*.go` and the spec.
