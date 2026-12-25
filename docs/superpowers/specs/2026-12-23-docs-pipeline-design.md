# Documentation website pipeline (issue #27)

## Intent

The developer documentation website (`noiia/EERP-Documentation-Wiki`,
MkDocs Material, image published to GHCR by its own `build-and-push.yml`
on pushes to `main`) is updated by hand: a `.docs-sync.json` checkpoint
tracks the EERP `dev` commit the wiki was last synchronized against, and
a human diffs EERP since that commit, edits pages, bumps the checkpoint,
and pushes. Issue #27 asks for a pipeline that does the upgrade when a
merge request is validated, running only for technical upgrades, never
for documentation-only merges.

## What is and is not automatable

The wiki's pages are hand-written prose, not generated from EERP. A
pipeline in this repo cannot invent the documentation for a merged
change. What it can do deterministically, following the wiki's own
documented sync protocol (`.docs-sync.json` `$comment`: diff EERP `dev`
from `eerp_dev_commit` to HEAD, update affected pages, bump the file),
is open the sync pull request in the wiki repo, pre-filled with the
technical diff since the last checkpoint, so a human updates the pages
and merges. Merging that wiki PR publishes the docs image, as today.

## Design

### Trigger: validated merges only

`.github/workflows/docs-site.yml` uses `workflow_run` on **Test & Build**
(`test-build.yml`) with `conclusion == 'success'`, gated on
`github.event.workflow_run.event == 'push'` and
`github.event.workflow_run.head_branch == 'dev'`. This is the only
signal that is both post-validation and merge-only: `Test & Build`
also runs on pull requests (whose runs must not publish anything), and
branch-protection "required checks" settings live outside this repo and
cannot be verified from it. `dev` only: the wiki checkpoint tracks
`dev` (the `main` merge commit does not exist on `dev`, so syncing
from `main` would corrupt the checkpoint). `workflow_dispatch` is
offered with a required `sha` input for manual re-runs.

### Filter: technical changes only

A new pure, unit-tested classifier (`tools/docs-pipeline/classify.py`)
decides from a changed-file list whether the change is technical:

- Documentation-only (no run): every changed path is under `docs/`,
  ends in `.md`, or is one of the pipeline's own files
  (`tools/docs-pipeline/**`, `.github/workflows/docs-site.yml`).
- Technical (run): any other path, e.g. `core/**`, `core-front/**`,
  `tools/**`, `infra/**`, `compose*.yml`, `api.yaml`, `Makefile`,
  `.github/services.json`, `CLAUDE.md` is markdown (documentation),
  `CLA.md` is markdown.

The workflow computes the diff `previous_checkpoint..head_sha` from the
wiki's current `.docs-sync.json` (read via the GitHub API with
`DOCS_WIKI_TOKEN`), so a docs-only merge since the last checkpoint is
skipped even if it was the last merge, and a technical merge is never
missed because a docs-only merge landed after it. If the checkpoint
already equals `head_sha`, the run is a no-op.

### Sync pull request in the wiki repo

When technical, `tools/docs-pipeline/sync.py` (stdlib only) clones
`noiia/EERP-Documentation-Wiki` with the token, writes
`.docs-sync.json` with `eerp_dev_commit`/`_short`/`_date`/`_subject`
from the head commit, preserves `synced_at` updated to today and
existing fields, and opens a PR titled
`docs(sync): EERP dev <short>` whose body lists every changed file
since the previous checkpoint, grouped, with the instruction to update
affected pages before merging. It pushes to a branch named
`docs-sync/<short>`; if that branch/PR already exists, the run is a
no-op (idempotent re-runs). The EERP workflow never pushes directly to
the wiki's `main` and never merges: review stays human, and merging
the wiki PR triggers its existing `build-and-push.yml` as today.

### Secret and failure posture

`DOCS_WIKI_TOKEN` (a fine-grained PAT with Contents + Pull requests
write on the wiki repo only) is a required repository secret. If it is
absent the workflow fails loudly with a setup message instead of
silently skipping, so docs drift is visible rather than hidden.

## Non-goals

- Generating wiki prose from EERP code, ADRs, or specs (no generator
  exists and none is invented here).
- Changing the wiki repo's `build-and-push.yml`, `mkdocs.yml`, or
  `deploy.sh`; the wiki PR mechanism reuses them unchanged.
- Syncing from `main`, or publishing a docs site from this repo's
  `docs/` (which includes internal superpowers plans and security
  material that must not be published).
- Auto-merging the wiki sync PR.

## Tests

- `tools/docs-pipeline/classify_test.py` (unittest, stdlib): docs-only
  sets, mixed sets, pipeline-only sets, empty input, technical paths.
- `tools/docs-pipeline/sync_test.py` (unittest): checkpoint JSON
  rewrite preserves unrelated fields and formats short/date/subject
  correctly; head-already-synced detection.
- The workflow YAML is validated with `python3 -c yaml.safe_load` and
  an `actionlint` run if available; the git/`gh` steps are exercised
  end-to-end only on a real validated `dev` push after merge.

## Acceptance

- Issue #27 checklist: a pipeline runs after a validated merge;
  documentation-only merges do not trigger it.
- A technical merge to `dev` (after `Test & Build` passes) opens
  exactly one wiki sync PR, idempotently.
