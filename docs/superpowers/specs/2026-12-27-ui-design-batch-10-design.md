# Batch 10 — UI-design corrective pass (owner validation findings)

Date: 2026-12-27
Branch: `feat/ui-design` (worktree `/home/diskmth/Dev/EERP/.qwen/worktrees/erp-ui`)
Base: `5a67569c` (includes `origin/dev` at `41a515db` and batch 09, see below)
Status: approved approach (single batch, spec then plan), implementation pending plan approval.

## Intent and why

Batch 09 (harmonization pass, 7 tasks `09/01`–`09/07`, commits `564c486c`…
`13decb4e`, all reviewed clean and ancestors of HEAD) fixed the first
owner-validation audit. The owner then validated the result on the local
instance (`https://localhost:8443`) and reported ten remaining defects.
This batch closes exactly those ten, in the same isolated worktree, with
the same discipline: one task at a time, tests first where behaviour
changes, independent review, push after each reviewed task.

Batch 09 is **done** — do not redo it. Its plan file
`docs/superpowers/plans/2026-12-23-erp-ui/09-harmonization.md` was never
committed (untracked); the ledger lives in the git-ignored
`.superpowers/sdd/09-harmonization/`. The first commit of this batch
commits that plan file as-is, for the record only.

## Goals

1. Lists: the full row is clickable to open the record form.
2. Menus: space between tiles in the main menu and the settings hub.
3. Settings hub: less text per tile, wider tiles.
4. Website module: extend the UI rework to its dedicated components
   (page editor, workflow map, administration tables).
5. POS: quantity field label no longer overlaps the top of the box.
6. Teams / Euro-Office: desktop width is not locked to phone mode; the
   chevron that collapses the top panel works.
7. Euro-Office deprecation: replace `customization.goback.requestClose`
   with `customization.close`.
8. Todo lists: a newly created list no longer reports "This list no
   longer exists." after a hard reload.
9. Calendar view: every day shows its tile again.
10. Project Gantt: vertical grid lines displayed; the moving tools at
    the bottom removed.

## Non-goals

- No redo or re-verification of batch 09 findings (React #441, Settings
  width contract, DataGrid overflow, ViewsSettings table, empty states
  `pos/till` / `teams/todo` inset / `project/my-day`, translations
  multi-select, settings/users layout) except where a batch-10 task
  touches the same component and must preserve batch-09 behaviour.
- No change to the public website blocks (`core-front/apps/shell/src/website/blocks/*`):
  `PRODUCT.md` and `DESIGN.md` keep the public site independent.
- No business-logic, permission, routing, saved-content, calculation,
  or generated-bundle changes. The single Go exception is item 7
  (one payload key in `core/internal/office/session.go`, explicitly
  authorized here; batch 09 forbade Go edits, batch 10 does not).
- No vendor code edits.

## Anti-goals

- Fixing the three visually-reported symptoms (Euro-Office width,
  calendar day tiles, Gantt vertical lines) by guessing. Each has a
  reproduction gate on the local instance at 1280 and 1920 px before
  any code change; if the symptom does not reproduce, record that and
  only fix what the reproduction shows.
- Making relation sub-grids behave differently from top-level lists
  without a decision recorded in the plan (item 1).
- Removing data from `sections.ts` when trimming tile text: the
  descriptions feed home search and stay; only the tile rendering
  changes (item 3).

## Constraints

- `DESIGN.md` is the visual contract: insets applied once in
  `.erp-page` (12 px < 600, 16 px 600–1200, 24 px ≥ 1200); hub
  container 1080 px; tables and record forms full width; a single
  settings column is 720 px only for pure single-column forms;
  DataGrid header 36 px, row 40 px, selection column 48 px, no zebra;
  WCAG 2.2 AA.
- `PRODUCT.md`: Go owns business rules and permissions; preserve
  routes, contracts, shortcuts and saved layouts.
- Local instance: `make bootstrap` in the `erp-ui` worktree (untracked
  `compose.override.yml` publishes the gateway on host 8443, Tailscale
  holds 443). Admin: `admin@eerp.local` / `admin`.
- Frontend tests: `pnpm --filter @eerp/core-front test`,
  `pnpm --filter @eerp/shell test`, `pnpm -r typecheck`, `pnpm lint`.
  Go: `go test ./internal/office/...` from `core/`.
- Visual verification: `agent-browser` against `https://localhost:8443`
  at 390, 768, 1280 and 1920 px, zero console/network errors, main
  flow exercised, screenshots inspected.

## Approaches considered

1. **Single batch 10, spec then plan, grouped by owner** (chosen).
   One context for the shared owners (`renderers.tsx`, hubs, Gantt,
   calendar), one reproduction gate, one ledger. Risk: a large plan;
   mitigated by grouping into ~9 tasks, each independently reviewable.
2. **Two specs**: shared engine vs. module-specific fixes. More
   parallelism, but two cycles and a divergence risk on shared tokens
   (hub gap, tile width). Rejected.
3. **Direct fixes without a spec/plan**: rejected — the owner asked
   for the Superpowers spec + plan cycle, and three symptoms need a
   reproduction gate before anyone should touch code.

## Per-item findings and decisions

### 1. Full list row clickable

Current state: `core-front/packages/core-front/src/views/renderers.tsx`
(`TreeRenderer`, list branch). Only the identifying cell is a link
(lines ~1615–1630); `onCellClick`/`onCellKeyDown` return early when
`params.field !== identifyingField` (lines ~1694–1715, comment:
"Activation lives on the identifying cell only, never the row").
`openRecord()` already navigates to `descriptor.formPath`.

Decision: move activation to `onRowClick` on the same DataGrid, with
the existing interactive-element guard (`closest('a, button, input,
select, textarea, [role="button"], [role="checkbox"], [role="switch"]')`)
so clicks on actions, links and the selection checkbox never navigate.
Keep `disableRowSelectionOnClick` and `Enter` on a focused cell.
Nested relation grids (`relation-widgets.tsx`, two `onRowClick`
handlers) keep their selection/open semantics unless the plan's
reproduction shows they already open the form; record the decision in
the task report. Acceptance: clicking any non-interactive cell of a
row opens the form; checkbox clicks only select; keyboard `Enter`
still works; no double navigation.

### 2 and 3. Menu and settings-hub tiles

Current state: main menu `core-front/apps/shell/app/app/Menu.tsx`
already has `gap: 1.5` (< 768 px) / `gap: 2.5` (≥ 768 px), tiles
116 px / 140 px. Settings hubs `SettingsHub.tsx` and
`WebsiteHub.tsx`, plus the dashboard renderer in `renderers.tsx`,
use `gap: 1` (8 px) and `minmax(200px, 1fr)`. `SettingsHub` renders
title **and** description per tile from `sections.ts` (11 sections).

Decisions: hubs and dashboard grids go to `gap: 2` (16 px) via a
shared token/value instead of three duplications. The main menu is
kept as-is unless visual verification shows desktop gap below 16 px.
Settings tiles render title only (description stays in `sections.ts`
for search); tile minimum width goes from `200px` to `300px`
(`minmax(300px, 1fr)`), giving three columns in the 1080 px hub.
Same treatment for `WebsiteHub` and the dashboard renderer.
Acceptance: measured gap ≥ 16 px on both menus at 1280/1920; settings
tiles show no description text and are ≥ 300 px wide; home search
still finds sections by description.

### 4. Website module rework extension

Batch 09/02 already routed `settings/website/*` pages through
`SettingsPage variant="column"`; the inner forms still carry a
redundant `maxWidth: 720` on their root `Stack` (`LegalForm`,
`LocalizationForm`, `SecurityTxtForm`, `RobotsTxtForm`, `RoutingForm`).
Remaining dedicated surfaces, never audited against `DESIGN.md`:
page editor (`PageEditor`, `BlockPalette`, `Inspector`,
`BlockSettings`, `FieldDisplaySettings`, `FormSettings`,
`SearchSettings`, `LinkPicker`, `RecordPicker`), workflow map
(`WorkflowMap`, `WorkflowDialogs`, bare `Container` in `page.tsx`),
and administration tables (`PublishedDataForm`, `OutboxTable`,
`WebsiteUsersTable`).

Decision: audit those surfaces against the inset-once rule, 48 px
chrome, and shared empty/error states; route the workflow page
through the page chrome used by other module pages; remove the
redundant inner `maxWidth: 720` so `SettingsPage` is the sole width
owner. No change to the public site. Acceptance: editor and workflow
map verified at 390/768/1280/1920 with no inset duplication and no
page-level overflow; administration tables show the shared
empty/error states instead of bare content.

### 5. POS quantity label overlap

Current state: `core-front/apps/shell/src/pos/ui/Collection.tsx`
(lines ~103–106): `DialogTitle` "Quantity", then a
`TextField type="number" label="Quantity"` with no `fullWidth`,
no `margin="dense"`, no top margin, input `fontSize: 28`. The MUI
label floats above the border on focus and collides with the box top.

Decision: `fullWidth` + `margin="dense"` (and `DialogContent` top
padding if the test shows the label still clips). Preserve the
28 px input and all quantity logic. Test in `Collection.test.tsx`.

### 6. Teams / Euro-Office: phone-locked width and broken chevron

Width: no phone lock exists in code — `core/internal/office/session.go`
emits `"type": "desktop", "width": "100%", "height": "100%"`, and
`office-file.tsx` mounts a full-screen `Dialog` with a flex host
(`height: '100%'`, no explicit width). The mobile layout therefore
comes from the editor itself, driven by the iframe size. Reproduction
gate first (open a document at 1280/1920, measure host div and
iframe): if the host/iframe is narrower than the viewport, fix the
host sizing; if the iframe is full width but the editor renders its
mobile layout, fix the session payload / host dimensions that the
editor reads. Do not guess.

Chevron: real bug in `auto-hide-bar.tsx` + `office-header.ts`.
`shown = pinned || pointed || toggled || focused`; `toggle()` only
flips `toggled`. Clicking the chevron while the pointer hovers the
bar (or it has focus) therefore hides nothing, and the chevron
moves to `top: 64` when shown, under the cursor. Decision: make
`toggle()` clear `pointed`/`focused` (or introduce an explicit
open state), so one click reliably hides the panel. Cover the
hover-then-click case in `office-header.test.tsx` /
`office-file.test.tsx`.

### 7. `customization.goback.requestClose` deprecation

Single occurrence: `core/internal/office/session.go:50` —
`"goback": map[string]bool{"requestClose": true}`. The other
`requestClose` hits are a local ref / Euro-Office event names, not
this parameter. Decision: replace with `"close": true` in the
`customization` map. Add a Go test asserting the session payload
contains `customization.close` and no `goback` key. No other
`goback`/`requestClose` customization usage exists.

### 8. Todo list: "This list no longer exists."

Backend is healthy (`todo_handler.go`, `todo_repository.go` create
and list personal lists correctly). Front-end chain:
`TeamsShell.tsx:34` passes `teamId={route?.teamId ?? lastTeam}` —
a residual `lastTeam` persists on personal-list routes
(`/teams/todo/:id`), where `routeOf` returns no `teamId`;
`TeamsWorkspace.tsx:191` then searches only `teamTodos` for a
personal list and never finds it; `reloadTodos()` (lines ~88–101)
clears `myTodos` on `.catch` **and** still marks the scope read,
so the "no longer exists" branch (lines ~279–293) shows persistently
until the next successful reload.

Decision: resolve a list by searching `[...myTodos, ...teamTodos]`
(or by URL shape, not by the residual `teamId`); on fetch failure
keep the previous state and do not mark read; only show
"This list no longer exists." when the scope loaded successfully
and the id is absent. Extend `TeamsWorkspace.test.tsx` (current
coverage only tests a genuinely absent list).

### 9. Calendar: day tiles missing

`calendar-renderer.tsx` has a desktop branch (day cells, `minHeight:
72`, `action.hover` background, event cards) and a phone branch
(`usePhone()`, ≤ 599.95 px: number + count badge only, cards under
the grid). No forced phone detection on desktop. The symptom is
unconfirmed: plausibly low-contrast desktop cells (no border,
`action.hover` on a light canvas) or the phone branch applying
unexpectedly.

Reproduction gate first at 1280/1920: if desktop cells render but
look empty, add a `divider` border and a distinct cell background;
if the phone branch applies on desktop, fix the `usePhone()` /
matchMedia path. Acceptance: every day cell visibly delimited with
its number and event cards at ≥ 600 px; phone layout only < 600 px.

### 10. Project Gantt: vertical lines, bottom moving tools

`gridLines()` (`gantt-renderer.tsx:233–250`, one line per day, 8 per
month in `month` zoom) is rendered only when `rows.length > 0`
(lines ~1749–1758) in an overlay without explicit `zIndex`. The
bottom tools added in `a1c0f5ff` are the "Timeline position"
`Slider` (lines ~1928–1942, sole consumer of `sliderBase` /
`sliderValue`) and the `gantt-adjust` section of ±1-day
Move/Start/End buttons delegating to `adjustRow()`.

Decisions: remove the `Slider`, its state, and the `gantt-adjust`
section; keep bar drag, the Previous/Next/Today toolbar, and all
other interactions. Render `gantt-grid-lines` independently of
`rows.length`, with `pointer-events: none` and an explicit `zIndex`
below the bars. Existing line-count tests (`gantt-renderer.test.tsx`:
83 weekly / 13 daily / 47 monthly) must still pass; add a test
that lines render with zero rows. Reproduction gate first for the
"lines missing" symptom (empty `rows` vs. `month` zoom fraction).

## Verification strategy

- TDD for behavioural changes (items 1, 5, 6-chevron, 7, 8, 10).
- Reproduction gates before code for items 6-width, 9, 10-lines.
- Per task: targeted Vitest/Go tests, then `pnpm -r typecheck`,
  `pnpm lint`, full `pnpm --filter @eerp/core-front test` and
  `pnpm --filter @eerp/shell test` at batch end.
- Visual acceptance on the local instance, 390/768/1280/1920, with
  `agent-browser`: list row click, both menus, settings hub,
  website editor/workflow, POS quantity dialog, Euro-Office width
  and chevron, todo create-then-reload, calendar, Gantt. Zero
  console/network errors; screenshots inspected.
- Ledger: `.superpowers/sdd/10-batch/` (git-ignored, same pattern
  as batch 09), spec + plan committed by path, push after each
  reviewed task.

## Left to the builder

- Shared gap token mechanism (CSS variable vs. shared sx constant)
  — must not change the home launcher's DESIGN-fixed 10 px gap.
- Exact host/iframe fix for item 6-width, pending reproduction.
- Exact cell styling for item 9, pending reproduction.
- Whether relation sub-grids adopt row-click (item 1) — default:
  no, unless reproduction shows a broken open path.

## Out of scope, explicitly

- Public website blocks, batch 09 rework, Go changes other than
  `core/internal/office/session.go`, permission/routing/content
  changes, vendor or generated code.
