# Documentation Website Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a validated merge to `dev` (Test & Build green on a push), open exactly one sync PR in `noiia/EERP-Documentation-Wiki` when the change is technical, and never for documentation-only merges.

**Architecture:** A `workflow_run` workflow gates on `Test & Build` success + push to `dev`, computes the diff since the wiki's `.docs-sync.json` checkpoint, classifies it with a pure Python classifier, and lets a stdlib-only Python script bump the checkpoint and open the wiki PR via `gh`. All logic that can be tested without GitHub runs as local unit tests.

**Tech Stack:** Python 3.11+ stdlib (`unittest`), GitHub Actions (`workflow_run`, `actions/checkout@v6`), `gh` CLI, `git`.

**Spec:** `docs/superpowers/specs/2026-12-23-docs-pipeline-design.md`

## Global Constraints

- Trigger only: `workflow_run` of "Test & Build", `conclusion == 'success'`, `github.event.workflow_run.event == 'push'`, `head_branch == 'dev'`. PR runs of Test & Build must never trigger it.
- Documentation-only = every path under `docs/`, ending `.md`, or the pipeline's own files (`tools/docs-pipeline/**`, `.github/workflows/docs-site.yml`). Anything else is technical.
- Never push directly to the wiki's `main`; never merge. One open sync PR per head commit; idempotent re-runs are no-ops.
- `DOCS_WIKI_TOKEN` missing = workflow fails loudly (a setup step errors), never a silent skip.
- Branch `feat/docs-pipeline` only. One commit per task, conventional subject, English.

## Review Focus

- A merge whose only change is a new `docs/adr/*.md` file must not open a PR (classifier, Task 1).
- A technical merge followed by a docs-only merge before the wiki PR merges: the diff is computed from the checkpoint, not from the last merge, so the technical change is not lost (workflow, Task 3).
- Re-running the workflow for an already-synced head is a no-op, not a second PR (sync script, Task 2).

---

### Task 1: Pure classifier for technical vs documentation-only changes

**Files:**
- Create: `tools/docs-pipeline/classify.py`
- Test: `tools/docs-pipeline/classify_test.py`

**Interfaces:**
- Produces: `is_documentation_only(paths: list[str]) -> bool` (True when the list is empty or every path is documentation/pipeline-owned) and `is_technical(paths: list[str]) -> bool` (its negation, except: empty list is neither — `is_technical([]) is False`).
- Constants: `DOCS_PREFIX = "docs/"`, `PIPELINE_PREFIXES = ("tools/docs-pipeline/",)`, `PIPELINE_WORKFLOW = ".github/workflows/docs-site.yml"`.

- [ ] **Step 1: Write the failing tests**

```python
import unittest
from classify import is_documentation_only, is_technical

class TestClassify(unittest.TestCase):
    def test_empty_is_documentation_only_and_not_technical(self):
        self.assertTrue(is_documentation_only([]))
        self.assertFalse(is_technical([]))

    def test_docs_and_markdown_only(self):
        self.assertTrue(is_documentation_only(["docs/adr/ADR-099-x.md", "README.md", "CLAUDE.md", "core/README.md"]))
        self.assertFalse(is_technical(["docs/adr/ADR-099-x.md"]))

    def test_pipeline_own_files_only(self):
        self.assertTrue(is_documentation_only(["tools/docs-pipeline/classify.py", ".github/workflows/docs-site.yml"]))

    def test_any_technical_path_wins(self):
        self.assertFalse(is_documentation_only(["docs/x.md", "core/internal/app/app.go"]))
        self.assertTrue(is_technical(["docs/x.md", "core/internal/app/app.go"]))
        self.assertTrue(is_technical(["compose.yml"]))
        self.assertTrue(is_technical([".github/services.json"]))
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd tools/docs-pipeline && python3 -m unittest classify_test -v`
Expected: FAIL, `ModuleNotFoundError: No module named 'classify'`.

- [ ] **Step 3: Implement `classify.py`**

```python
"""Classify a changed-file list for the documentation website pipeline.

Documentation-only changes (markdown, docs/, or the pipeline's own files)
must not trigger a wiki sync; any other path is a technical upgrade.
Pure functions only: the workflow and the tests import these directly.
"""

DOCS_PREFIX = "docs/"
PIPELINE_PREFIXES = ("tools/docs-pipeline/",)
PIPELINE_WORKFLOW = ".github/workflows/docs-site.yml"


def _is_documentation(path: str) -> bool:
    return (
        path.startswith(DOCS_PREFIX)
        or path.endswith(".md")
        or path == PIPELINE_WORKFLOW
        or any(path.startswith(prefix) for prefix in PIPELINE_PREFIXES)
    )


def is_documentation_only(paths: list[str]) -> bool:
    return all(_is_documentation(path) for path in paths)


def is_technical(paths: list[str]) -> bool:
    return bool(paths) and not is_documentation_only(paths)
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd tools/docs-pipeline && python3 -m unittest classify_test -v`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add tools/docs-pipeline/classify.py tools/docs-pipeline/classify_test.py
git commit -m "feat(docs-pipeline): classify technical vs documentation-only changes"
```

---

### Task 2: Checkpoint rewrite + sync PR script

**Files:**
- Create: `tools/docs-pipeline/sync.py`
- Test: `tools/docs-pipeline/sync_test.py`

**Interfaces:**
- Consumes: `classify.is_technical` (imported, same directory).
- Produces:
  - `build_checkpoint(previous: dict, *, commit: str, date: str, subject: str, synced_at: str) -> dict`: returns a copy of `previous` with `eerp_dev_commit`, `eerp_dev_commit_short` (first 7 chars), `eerp_dev_commit_date`, `eerp_dev_commit_subject`, `synced_at` updated; all other keys preserved verbatim.
  - `is_already_synced(previous: dict, head_sha: str) -> bool`: `previous.get("eerp_dev_commit") == head_sha`.
  - `main(argv) -> int` CLI: `--repo` (default `noiia/EERP-Documentation-Wiki`), `--head-sha`, `--head-date`, `--head-subject`, `--changed-files` (newline-separated file, `-` for stdin), `--base-sha` (previous checkpoint; used only for the PR body listing), `--token` (env `DOCS_WIKI_TOKEN`). Flow: fetch current `.docs-sync.json` via `gh api repos/<repo>/contents/.docs-sync.json` (decode base64); if `is_already_synced` or not `is_technical(changed)` print a skip line and exit 0; otherwise clone with `git clone --depth 1 https://x-access-token:<token>@github.com/<repo>.git`, write `.docs-sync.json` (JSON, 2-space indent, trailing newline), create branch `docs-sync/<short>`, commit `docs(sync): EERP dev <short>`, push, and `gh pr create --repo <repo> --title "docs(sync): EERP dev <short>" --body-file <body>` listing changed files and the instruction to update affected pages before merging. If `gh pr list --repo <repo> --head docs-sync/<short> --state open` returns a PR, exit 0 without creating another. Subprocess failures raise `SystemExit` with the command and stderr (no silent success).
  - `render_pr_body(previous_sha: str, head_sha: str, changed: list[str]) -> str`.

- [ ] **Step 1: Write the failing unit tests** (pure functions only; no `gh`/`git` invocation in tests)

```python
import unittest
from sync import build_checkpoint, is_already_synced, render_pr_body

class TestCheckpoint(unittest.TestCase):
    PREV = {
        "$comment": "keep me", "repository": "https://github.com/noiia/EERP.git",
        "branch": "dev", "eerp_dev_commit": "81b96d50130b846ab362c8f04029f7032b141798",
        "eerp_dev_commit_short": "81b96d5", "eerp_dev_commit_date": "2026-06-27T16:02:41+02:00",
        "eerp_dev_commit_subject": "old", "synced_at": "2026-06-28", "notes": "keep me too",
    }

    def test_rewrite_updates_only_sync_fields(self):
        out = build_checkpoint(self.PREV, commit="a" * 40, date="2026-12-23T10:00:00+01:00",
                               subject="Merge pull request #1", synced_at="2026-12-23")
        self.assertEqual(out["eerp_dev_commit"], "a" * 40)
        self.assertEqual(out["eerp_dev_commit_short"], "aaaaaaa")
        self.assertEqual(out["eerp_dev_commit_subject"], "Merge pull request #1")
        self.assertEqual(out["synced_at"], "2026-12-23")
        self.assertEqual(out["notes"], "keep me too")
        self.assertEqual(out["$comment"], "keep me")
        self.assertEqual(self.PREV["eerp_dev_commit"], "81b96d50130b846ab362c8f04029f7032b141798")

    def test_already_synced(self):
        self.assertTrue(is_already_synced(self.PREV, self.PREV["eerp_dev_commit"]))
        self.assertFalse(is_already_synced(self.PREV, "b" * 40))

    def test_pr_body_lists_files_and_instruction(self):
        body = render_pr_body("81b96d5", "a" * 40, ["core/internal/app/app.go"])
        self.assertIn("core/internal/app/app.go", body)
        self.assertIn("update affected pages", body.lower())
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd tools/docs-pipeline && python3 -m unittest sync_test -v`
Expected: FAIL, `ModuleNotFoundError: No module named 'sync'`.

- [ ] **Step 3: Implement `sync.py`** per the Interfaces above. Keep subprocess helpers small (`_run(argv, **kwargs)` raising `SystemExit(f"command failed: ...")` on non-zero). No third-party imports.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd tools/docs-pipeline && python3 -m unittest sync_test -v && python3 -m unittest discover -p '*_test.py' -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/docs-pipeline/sync.py tools/docs-pipeline/sync_test.py
git commit -m "feat(docs-pipeline): open a wiki sync PR for technical merges"
```

---

### Task 3: The `docs-site.yml` workflow

**Files:**
- Create: `.github/workflows/docs-site.yml`

**Interfaces:**
- Consumes: Task 1 classifier (not imported by the workflow; the workflow passes the changed-file list to `sync.py`, which classifies), Task 2 `sync.py` CLI, `workflow_run` payload `github.event.workflow_run.{id,event,head_branch,head_sha,conclusion}`.
- Produces: one job `sync-wiki` on `ubuntu-latest`, `permissions: contents: read`, `concurrency: docs-sync-${{ github.event.workflow_run.head_sha }}`, `cancel-in-progress: false`.

- [ ] **Step 1: Write the workflow**

Structure (fill with the exact `if:` guards below, no `paths:` on `on:`):

```yaml
name: Docs site sync

# Runs only after a validated merge: Test & Build must have succeeded on a
# push to dev (workflow_run, not a raw push, so PR runs never trigger it).
# A documentation-only merge since the wiki's last checkpoint is skipped
# by tools/docs-pipeline/sync.py; a technical one opens a sync PR in
# noiia/EERP-Documentation-Wiki (see docs/superpowers/specs/2026-12-23-docs-pipeline-design.md).
on:
  workflow_run:
    workflows: ["Test & Build"]
    types: [completed]
  workflow_dispatch:
    inputs:
      sha:
        description: "EERP dev commit to sync (defaults to the dev branch tip)"
        required: false
        type: string

permissions:
  contents: read

jobs:
  sync-wiki:
    if: >-
      github.event_name == 'workflow_dispatch' ||
      (github.event.workflow_run.conclusion == 'success' &&
       github.event.workflow_run.event == 'push' &&
       github.event.workflow_run.head_branch == 'dev')
    runs-on: ubuntu-latest
    concurrency:
      group: docs-sync-${{ github.event_name == 'workflow_dispatch' && (inputs.sha || 'dev') || github.event.workflow_run.head_sha }}
      cancel-in-progress: false
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event_name == 'workflow_dispatch' && (inputs.sha || 'dev') || github.event.workflow_run.head_sha }}
          fetch-depth: 0
      - name: require DOCS_WIKI_TOKEN
        env:
          DOCS_WIKI_TOKEN: ${{ secrets.DOCS_WIKI_TOKEN }}
        run: |
          if [ -z "$DOCS_WIKI_TOKEN" ]; then
            echo "::error::DOCS_WIKI_TOKEN secret is not set: the docs pipeline cannot open wiki sync PRs. Add a fine-grained PAT (Contents + Pull requests, write) scoped to noiia/EERP-Documentation-Wiki only."
            exit 1
          fi
      - name: read the wiki checkpoint
        id: checkpoint
        env:
          GH_TOKEN: ${{ secrets.DOCS_WIKI_TOKEN }}
        run: |
          previous="$(gh api repos/noiia/EERP-Documentation-Wiki/contents/.docs-sync.json --jq .content | base64 -d)"
          echo "previous_sha=$(printf '%s' "$previous" | python3 -c 'import json,sys; print(json.load(sys.stdin)["eerp_dev_commit"])')" >> "$GITHUB_OUTPUT"
      - name: changed files since the checkpoint
        id: changed
        run: |
          git diff --name-only "${{ steps.checkpoint.outputs.previous_sha }}..HEAD" > changed.txt
          echo "count=$(wc -l < changed.txt)" >> "$GITHUB_OUTPUT"
          cat changed.txt
      - name: open the wiki sync PR (skips docs-only and already-synced)
        env:
          DOCS_WIKI_TOKEN: ${{ secrets.DOCS_WIKI_TOKEN }}
        run: |
          python3 tools/docs-pipeline/sync.py \
            --repo noiia/EERP-Documentation-Wiki \
            --head-sha "$GITHUB_SHA" \
            --head-date "$(git log -1 --format=%cI HEAD)" \
            --head-subject "$(git log -1 --format=%s HEAD)" \
            --base-sha "${{ steps.checkpoint.outputs.previous_sha }}" \
            --changed-files changed.txt
```

Note: `sync.py`'s `main` must accept `--changed-files` as a path (not stdin) as written here. The `workflow_dispatch` ref falls back to `dev` tip via `inputs.sha || 'dev'`; `GITHUB_SHA` is then the checked-out commit. Keep the `if:` guard on the job exactly as above; do not add `workflow_run` branch filters under `on:` (they do not filter the way `paths:` does for the underlying event).

- [ ] **Step 2: Validate YAML and Python**

Run:
```bash
python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/docs-site.yml'))" 2>/dev/null || python3 -m pip install --quiet pyyaml && python3 -c "import yaml; yaml.safe_load(open('.github/workflows/docs-site.yml')); print('yaml ok')"
cd tools/docs-pipeline && python3 -m unittest discover -p '*_test.py' -v
```
Expected: YAML parses; all unit tests pass. If `actionlint` is available (`command -v actionlint`), run `actionlint .github/workflows/docs-site.yml` and fix any finding; if unavailable, record that in the report.

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/docs-site.yml
git commit -m "feat(docs-pipeline): sync the wiki after validated dev merges"
```

---

### Task 4: Verification

- [ ] **Step 1: Verify scope and syntax**

Run: `git log --oneline origin/dev..HEAD && git diff --stat origin/dev...HEAD && python3 -m unittest discover -s tools/docs-pipeline -p '*_test.py' -v`
Expected: spec + 3 task commits; only `tools/docs-pipeline/**`, `.github/workflows/docs-site.yml`, and the spec.

- [ ] **Step 2: Document the secret in the PR body** (not in code): `DOCS_WIKI_TOKEN` must be added as a repository secret before the first validated `dev` push after merge, or the first run fails loudly by design.
