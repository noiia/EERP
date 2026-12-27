# Batch 10 — UI-design corrective pass Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the ten owner-validation defects on `feat/ui-design` (list row activation, hub spacing/width, website surfaces, POS quantity label, Euro-Office width and chevron, `close` deprecation, todo-list scope, calendar day tiles, Gantt lines and bottom tools) without redoing batch 09.

**Architecture:** One task per defect owner, in the isolated `erp-ui` worktree. Shared owners are fixed once (`renderers.tsx` list activation, hub grids, `gantt-renderer.tsx`, `calendar-renderer.tsx`); module fixes stay local (`Collection.tsx`, `auto-hide-bar.tsx`/`office-header.ts`, `TeamsWorkspace.tsx`, `session.go`). The three visually-reported symptoms (Euro-Office width, calendar tiles, Gantt lines) get a reproduction step before any code change; the fix follows what the reproduction shows, recorded in the task report.

**Tech Stack:** Next.js / React / MUI / Vitest (core-front `@eerp/core-front`, shell `@eerp/shell`), Go (`core/internal/office`), pnpm monorepo, Docker Compose local instance, `agent-browser` for visual acceptance.

**Spec:** `docs/superpowers/specs/2026-12-27-ui-design-batch-10-design.md` (approved 2026-12-27, commit `ac16027`).

## Global Constraints

- Worktree: `/home/diskmth/Dev/EERP/.qwen/worktrees/erp-ui`, branch `feat/ui-design`, base `5a67569c`. Never edit the main checkout for this batch.
- `DESIGN.md` is the visual contract: `.erp-page` inset applied once (12 px < 600, 16 px 600–1200, 24 px ≥ 1200); hub container 1080 px; tables and record forms full width; a single settings column is 720 px only for pure single-column forms; DataGrid header 36 px, row 40 px, selection column 48 px, no zebra; WCAG 2.2 AA.
- Preserve all business logic, routes, permission definitions, saved content, calculations and routing logic. No vendor code, no generated bundles. Go edits are limited to `core/internal/office/session.go` (Task 5).
- Batch 09 is complete (`09/01`–`09/07`, commits `564c486c`…`13decb4e`); do not redo it. Preserve its behaviours (e.g. `SettingsPage` width contract, DataGrid overflow fix, empty states).
- Tests: `pnpm --filter @eerp/core-front test`, `pnpm --filter @eerp/shell test`, `pnpm -r typecheck`, `pnpm lint`; Go: `go test ./internal/office/...` from `core/`. Run the targeted test first, then the full suite for the touched package.
- Visual verification on the local instance (`make bootstrap` in the worktree, `https://localhost:8443`, admin `admin@eerp.local` / `admin`) at 390, 768, 1280 and 1920 px with `agent-browser`: zero console/network errors, screenshots inspected.
- One task at a time, fresh implementer per task, independent review against the base-to-head diff, push to `origin/feat/ui-design` after each reviewed task. Ledger in `.superpowers/sdd/10-batch/` (git-ignored, same pattern as batch 09).

## Review Focus

- Clicking a row's selection checkbox, an action button, or a nested link inside a cell must select / act only, never navigate (item 1) — pin with a test clicking the checkbox cell and an action cell.
- A todo list created in a personal scope and reopened after a hard reload must be found even while a `lastTeam` from a previous team visit is still stored (item 8) — pin with a test seeding a residual team id.
- `useAutoHideHeader().toggle()` while the pointer hovers the bar or the bar holds focus must hide the bar (item 6) — pin with a hover-then-toggle test; a click that only flips `toggled` while `pointed` stays true is the regression.
- The Euro-Office editor rendering its mobile layout inside a full-width iframe must be fixed at the dimension the editor actually reads, not by widening a host that is already full width (item 6) — the reproduction step must record measured host and iframe widths before any edit.
- Gantt with zero rows must still draw vertical grid lines, and removing the bottom tools must not break bar dragging or the Previous/Next/Today toolbar (item 10) — pin with a zero-rows line test and keep the existing drag/toolbar tests green.

---

### Task 0: Preserve the batch 09 plan file

**Files:**
- Commit as-is: `docs/superpowers/plans/2026-12-23-erp-ui/09-harmonization.md`

**Interfaces:**
- Consumes: none. Produces: none (docs only).

- [ ] **Step 1: Commit the untracked plan file, path only**

```bash
git add -- "docs/superpowers/plans/2026-12-23-erp-ui/09-harmonization.md"
git commit -m "docs(ui): preserve batch 09 harmonization plan" -- "docs/superpowers/plans/2026-12-23-erp-ui/09-harmonization.md"
```

- [ ] **Step 2: Push and verify only that file changed**

```bash
git push origin feat/ui-design
git show --stat HEAD
```

Expected: one file, no content edit; `compose.override.yml` still untracked.

### Task 1: Full list row clickable

**Files:**
- Modify: `core-front/packages/core-front/src/views/renderers.tsx` (list branch, `DataGrid` around lines 1680–1730; `openRecord` at ~1532, `identifyingField` at ~1530)
- Test: `core-front/packages/core-front/src/views/renderers.test.tsx`

**Interfaces:**
- Consumes: `openRecord(id: string | number)` (navigates via `erpPath(formPath.replace(':id', …))` when `formPath` is set); the `identifyingField` guard in `onCellClick`/`onCellKeyDown`.
- Produces: row-level activation on the same `DataGrid` (no new component, no new prop).

- [ ] **Step 1: Write failing tests**

Add tests that render a list with `formPath` set and: (a) clicking a non-identifying, non-interactive cell calls the router push with the row id; (b) clicking the selection checkbox cell does not navigate; (c) clicking a nested `a`/`button` inside a cell does not navigate; (d) `Enter` on a focused non-identifying cell navigates; (e) a list without `formPath` never navigates on row click. Match the existing test harness in `renderers.test.tsx` (same fixtures/mocks as the current identifying-cell tests).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' -t 'row'`
Expected: FAIL — non-identifying cell clicks do not navigate today.

- [ ] **Step 3: Move activation to the row**

Replace the `onCellClick` identifying-field guard with an `onRowClick` handler on the `DataGrid` that: returns when `!formPath`; returns when `(event.target as HTMLElement).closest('a, button, input, select, textarea, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"]')` matches; otherwise calls `openRecord(params.id)`. Keep `disableRowSelectionOnClick` and the selection model untouched. Change `onCellKeyDown` to open on `Enter` for any field (keep `event.preventDefault()` / `stopPropagation()`, keep `Space` owned by the grid). Keep the identifying cell's rendered link as a visual affordance but remove any duplicate navigation path it would create (its `onClick` already calls `openRecord`; the row guard must prevent a second push). Update the stale comments ("Activation lives on the identifying cell only, never the row" and the renderCell comment) to describe row activation. Do not touch the relation sub-grids in `relation-widgets.tsx`; record in the task report that their selection/open semantics were audited and left as-is.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx'`
Expected: PASS.

- [ ] **Step 5: Typecheck and commit**

```bash
cd core-front && pnpm --filter @eerp/core-front typecheck
git add core-front/packages/core-front/src/views/renderers.tsx core-front/packages/core-front/src/views/renderers.test.tsx
git commit -m "fix(ui): make the full list row clickable to open the record"
git push origin feat/ui-design
```

### Task 2: Hub tile spacing and settings tile width/text

**Files:**
- Modify: `core-front/apps/shell/app/app/settings/SettingsHub.tsx` (grid ~lines 50–55, tile body ~lines 110–119)
- Modify: `core-front/apps/shell/src/components/WebsiteHub.tsx` (grid ~lines 37–42)
- Modify: `core-front/packages/core-front/src/views/renderers.tsx` (dashboard grid ~lines 1998–2006)
- Test: `core-front/apps/shell/app/app/settings/SettingsHub.test.tsx`, `core-front/apps/shell/src/components/WebsiteHub.test.tsx`, `core-front/packages/core-front/src/views/renderers.test.tsx` (dashboard grid); add assertions there, do not create a new harness.

**Interfaces:**
- Consumes: `sections` from `core-front/apps/shell/app/app/settings/sections.ts` (`title`, `description`, `path`, `icon`) — descriptions stay in the data for home search.
- Produces: hub grids with `gap: 2` (16 px) and `repeat(auto-fit, minmax(300px, 1fr))` on the auto-fit breakpoint; settings tiles render title only.

- [ ] **Step 1: Write failing tests**

Assert: the settings hub grid uses `gap: 2` and `minmax(300px, 1fr)`; a rendered settings tile contains the section title and no `section.description` text; `WebsiteHub` and the dashboard grid use the same `gap: 2` / `300px` values. Use the same DOM/CSS assertions as neighbouring hub tests.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/settings/SettingsHub.test.tsx' 'src/components/WebsiteHub.test.tsx' && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' -t 'dashboard'`
Expected: FAIL — current values are `gap: 1` / `minmax(200px, 1fr)` and the description renders.

- [ ] **Step 3: Apply the shared values**

In all three grids set `gap: 2` and `gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))'` inside `mobileMediaQuery` (keep the base `repeat(2, minmax(0, 1fr))`). In `SettingsHub`, delete the description `Typography` from the tile (leave the `Box` wrapper and title). Do not touch `sections.ts`, the main `Menu.tsx` (desktop gap is already `2.5` = 20 px), or the home launcher's DESIGN-fixed 10 px gap.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/settings/SettingsHub.test.tsx' 'src/components/WebsiteHub.test.tsx' && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' -t 'dashboard' && pnpm --filter @eerp/shell typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/app/app/settings/SettingsHub.tsx core-front/apps/shell/src/components/WebsiteHub.tsx core-front/packages/core-front/src/views/renderers.tsx core-front/apps/shell/app/app/settings/SettingsHub.test.tsx core-front/apps/shell/src/components/WebsiteHub.test.tsx core-front/packages/core-front/src/views/renderers.test.tsx
git commit -m "fix(ui): space hub tiles 16px, widen settings tiles, drop tile descriptions"
git push origin feat/ui-design
```

### Task 3: POS quantity label overlap

**Files:**
- Modify: `core-front/apps/shell/src/pos/ui/Collection.tsx` (quantity `Dialog`, ~lines 106–120)
- Test: `core-front/apps/shell/src/pos/ui/Collection.test.tsx` (existing quantity-dialog tests ~lines 86–168)

**Interfaces:**
- Consumes: `qty` state, `qtyInput` ref, `setQuantity(basket, editing, Number(qty))` on OK.
- Produces: unchanged behaviour; only the field layout changes.

- [ ] **Step 1: Write a failing test**

Render the quantity dialog (existing harness) and assert the `TextField` renders with `fullWidth` and dense margin (assert via the input's rendered props / `MuiTextField-root` classes as the existing tests do), and that `DialogContent` provides top padding so the floated label clears the box top.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/pos/ui/Collection.test.tsx' -t 'quantity'`
Expected: FAIL — the field has neither `fullWidth` nor `margin="dense"`.

- [ ] **Step 3: Fix the dialog layout**

On the `TextField`: add `fullWidth` and `margin="dense"`. On `DialogContent`: add `sx={{ pt: 2 }}` (only if the test still shows clipping after the two props; prefer the minimal change that passes). Keep `type="number"`, `label`, `value`, `autoFocus`, the `slotProps.htmlInput` ref/`min`/`inputMode`/`fontSize: 28`, and all OK/Cancel logic.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/pos/ui/Collection.test.tsx'`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/src/pos/ui/Collection.tsx core-front/apps/shell/src/pos/ui/Collection.test.tsx
git commit -m "fix(pos): give the quantity field full width and dense margin so its label clears the box"
git push origin feat/ui-design
```

### Task 4: Euro-Office chevron and desktop width

**Files:**
- Modify: `core-front/packages/core-front/src/views/office-header.ts` (`useAutoHideHeader`, `toggle`)
- Test: `core-front/packages/core-front/src/views/office-header.test.tsx` (and `office-file.test.tsx` only if the host-size fix lands there)
- Possibly modify (only if the reproduction shows the host/iframe is constrained): `core-front/packages/core-front/src/views/office-file.tsx` (host `Box` ~lines 335–360) or `core/internal/office/session.go` (only the dimension keys, never `customization` — that is Task 5)

**Interfaces:**
- Consumes: `useAutoHideHeader(pinned)` returning `{ shown, reveal, scheduleHide, toggle, focusProps }`; `shown = pinned || pointed || toggled || focused`.
- Produces: `toggle()` that hides the bar even when `pointed` or `focused` is true.

- [ ] **Step 1: Reproduce the width symptom first (no code)**

On the local instance at 1280 and 1920 px, open a document in Euro-Office and record with `agent-browser`: the host `Box` width, the iframe width, and whether the editor renders its mobile layout. Write the measurements in the task report. If the iframe is full width but the editor still renders mobile, the fix targets the dimension the editor reads (session payload / host size), not the host CSS.

- [ ] **Step 2: Write a failing chevron test**

In `office-header.test.tsx`: render the hook, call `reveal()` (hover) so `shown` is true, then call `toggle()` and assert `shown` becomes false; repeat with `focusProps.onFocus` before `toggle()`. Also assert a second `toggle()` re-shows the bar.

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/office-header.test.tsx'`
Expected: FAIL — `pointed`/`focused` keep `shown` true after `toggle()`.

- [ ] **Step 4: Fix `toggle()`**

Make `toggle` set `toggled` to the negation of the current `shown` value and clear `pointed` and `focused` when hiding (so a click while hovering or focused reliably hides, and a subsequent click re-reveals). Keep `reveal`, `scheduleHide`, the unpin auto-hide effect, and the `HIDE_AFTER_*` constants unchanged.

- [ ] **Step 5: Fix the width only as the reproduction dictates**

If the host/iframe is constrained: give the host explicit `width: '100%'` (and keep `flex: 1; minHeight: 0`) in `office-file.tsx`. If the iframe is full width but the editor renders mobile: correct the dimension the editor reads in `session.go` (e.g. the emitted `width`/`height` or a missing dimension key), verified against the editor's documented behaviour. If neither reproduces, record that in the report and ship only the chevron fix.

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/office-header.test.tsx' 'src/views/office-file.test.tsx'`
Expected: PASS. If `session.go` was touched, also run `go test ./internal/office/...` from `core/`.

- [ ] **Step 7: Commit**

```bash
git add core-front/packages/core-front/src/views/office-header.ts core-front/packages/core-front/src/views/office-header.test.tsx <any host/session file touched>
git commit -m "fix(office): make the hide-chevron work while hovering or focused"
git push origin feat/ui-design
```

### Task 5: `customization.close` deprecation

**Files:**
- Modify: `core/internal/office/session.go` (editor map, ~line 50)
- Test: `core/internal/office/office_test.go` (add a payload assertion; create `session_test.go` only if no suitable handler test exists)

**Interfaces:**
- Consumes: the session handler building `editor["customization"]`.
- Produces: `customization` containing `"close": true` and no `goback` key.

- [ ] **Step 1: Write a failing Go test**

Add `TestSessionCustomizationClose` using the existing fixture: `customization := editor(f.session(t))["customization"].(map[string]any)`; assert `customization["close"] == true` and `_, ok := customization["goback"]; !ok`. (The `editor()`/`session()` helpers already exist in `office_test.go`.)

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd core && go test ./internal/office/ -run TestSessionCustomizationClose -v`
Expected: FAIL — `customization` still contains `goback.requestClose`.

- [ ] **Step 3: Replace the deprecated key**

In `session.go`, change `"goback": map[string]bool{"requestClose": true}` to `"close": true` inside the `customization` map. Leave `autosave`, `forcesave`, `compactHeader`, `help` untouched. Do not rename the unrelated local `requestClose` refs in `office-file.tsx` (Euro-Office event names).

- [ ] **Step 4: Run the package tests**

Run: `cd core && go test ./internal/office/...`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core/internal/office/session.go core/internal/office/office_test.go
git commit -m "fix(office): use customization.close instead of deprecated goback.requestClose"
git push origin feat/ui-design
```

### Task 6: Todo list scope and reload failure handling

**Files:**
- Modify: `core-front/apps/shell/src/teams/TeamsWorkspace.tsx` (`reloadTodos` ~lines 88–101, `todo` lookup ~line 191, empty-state branch ~lines 279–293)
- Test: `core-front/apps/shell/src/teams/TeamsWorkspace.test.tsx`

**Interfaces:**
- Consumes: `listPersonalTodoLists()`, `listTeamTodoLists(teamId)`; state `myTodos`, `teamTodos`, `todosRead: Set<string>`; `markRead(scope)`.
- Produces: a `todo` resolved from `[...myTodos, ...teamTodos]`; `todosRead` marked only on fetch success; previous lists kept on fetch failure.

- [ ] **Step 1: Write failing tests**

(a) With a residual `teamId` prop and the list present only in `myTodos`, the workspace renders the list (not "This list no longer exists."). (b) When `listPersonalTodoLists` rejects, previously loaded `myTodos` are kept and the scope is not marked read, so the UI shows "Loading…" rather than the gone message. (c) When both fetches succeed and the id is absent everywhere, the gone message still shows.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/teams/TeamsWorkspace.test.tsx'`
Expected: FAIL — (a) searches only `teamTodos`, (b) clears state and marks read on `.catch`.

- [ ] **Step 3: Fix the lookup and reload**

Resolve `todo` as `(view.kind === 'todo' ? [...myTodos, ...teamTodos] : []).find((l) => l.id === view.id)`. In `reloadTodos`, replace `.catch(() => setMyTodos([])).finally(() => markRead('me'))` with `.then((lists) => { setMyTodos(lists); markRead('me') })` (no catch-clearing; keep the error silent as today), and the same for `listTeamTodoLists`. Keep `else setTeamTodos([])` for the no-team case. The empty-state branch then needs no change: `todosRead.has(teamId ?? 'me')` now only gates on a successful load. Do not change `TeamsShell.tsx`'s `lastTeam` persistence (other views rely on it).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/teams/TeamsWorkspace.test.tsx' && pnpm --filter @eerp/shell typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/src/teams/TeamsWorkspace.tsx core-front/apps/shell/src/teams/TeamsWorkspace.test.tsx
git commit -m "fix(teams): find personal todo lists regardless of a residual team, never clear on fetch failure"
git push origin feat/ui-design
```

### Task 7: Calendar day tiles

**Files:**
- Modify (only as reproduction dictates): `core-front/packages/core-front/src/views/calendar-renderer.tsx` (desktop day cell ~lines 425–470; phone branch ~lines 375–424)
- Test: `core-front/packages/core-front/src/views/calendar-renderer.test.tsx` (existing file if present; otherwise the renderer's current test harness)

**Interfaces:**
- Consumes: `usePhone()` (`max-width: 599.95px`, `tokens.ts` `phoneMaxWidth: 600`).
- Produces: desktop day cells visibly delimited, with number and event cards, for every day ≥ 600 px.

- [ ] **Step 1: Reproduce first (no code)**

On the local instance at 1280 and 1920 px, open a calendar view and record: whether desktop cells render (day number + cards), whether any cell looks borderless/empty, and whether the phone branch (number + count badge) ever appears at ≥ 600 px. Write the findings in the task report.

- [ ] **Step 2: Write a failing test for the reproduced symptom**

If cells are borderless: assert the desktop day cell renders with a `divider` border and a background distinct from the canvas. If the phone branch leaks onto desktop: assert the desktop cell (not the phone button) renders when `usePhone()` is false at ≥ 600 px. Keep the test to the reproduced symptom only.

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/calendar-renderer.test.tsx'`
Expected: FAIL on the reproduced symptom.

- [ ] **Step 4: Apply the minimal fix**

Borderless case: add `border: 1, borderColor: 'divider'` (and keep `borderRadius: 1`, `bgcolor: 'action.hover'`, `minHeight: 72`, `p: 0.5`) to the desktop cell. Phone-leak case: fix the `usePhone()` application so the phone branch is taken only below 600 px; do not duplicate the desktop cell. Do not change the phone branch's layout or the quick-create `onClick` / drag-and-drop handlers.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/calendar-renderer.test.tsx'`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add core-front/packages/core-front/src/views/calendar-renderer.tsx core-front/packages/core-front/src/views/calendar-renderer.test.tsx
git commit -m "fix(ui): keep calendar day tiles visible and delimited on desktop"
git push origin feat/ui-design
```

### Task 8: Gantt vertical lines and bottom moving tools

**Files:**
- Modify: `core-front/packages/core-front/src/views/gantt-renderer.tsx` (`gridLines` ~line 233, lines overlay ~lines 1753–1761, `sliderBase`/`sliderValue` ~lines 383–387, `Slider` ~lines 1928–1942, `gantt-adjust` ~lines 1945–1975)
- Test: `core-front/packages/core-front/src/views/gantt-renderer.test.tsx` (existing line-count tests ~lines 221–230)

**Interfaces:**
- Consumes: `gridLines(zoom, start, totalDays): number[]`; `adjustRow(row, mode, delta)` (kept — only its bottom buttons go).
- Produces: `gantt-grid-lines` rendered regardless of `rows.length`; no `Slider` / `gantt-adjust` in the DOM.

- [ ] **Step 1: Reproduce the missing-lines symptom first (no code)**

On the local instance at 1280 px, open a project Gantt with rows and with zero rows, in `day`/`week` and `month` zoom, and record whether vertical lines are visible in each case. Write the findings in the task report.

- [ ] **Step 2: Write failing tests**

(a) Render with zero rows: assert `data-testid="gantt-grid-lines"` is present and contains the expected line count for the zoom. (b) Render with rows: assert no `Slider` with `aria-label="Timeline position"` and no `data-testid="gantt-adjust"` exists. (c) Keep the existing counts (83 weekly / 13 daily / 47 monthly) green.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/gantt-renderer.test.tsx'`
Expected: FAIL — zero rows renders no overlay; the Slider and `gantt-adjust` still exist.

- [ ] **Step 4: Remove the bottom tools and unconditionally render the lines**

Delete the `Slider` block, the `sliderBase`/`sliderValue` state and derivation, and the whole `gantt-adjust` section (including its `canWrite && !exportSpan && rows.length > 0` gate). Remove the `rows.length > 0` condition around the `gantt-grid-lines` overlay and give it `pointerEvents: 'none'` (already set) plus an explicit `zIndex` below the row bars. Keep `adjustRow`, bar dragging, and the Previous/Next/Today toolbar. Remove now-unused imports (`Slider`, `adjustRow` only if it becomes unused — check first; it may still serve drag or other paths).

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/gantt-renderer.test.tsx' && pnpm --filter @eerp/core-front typecheck`
Expected: PASS (including the pre-existing line-count and drag tests).

- [ ] **Step 6: Commit**

```bash
git add core-front/packages/core-front/src/views/gantt-renderer.tsx core-front/packages/core-front/src/views/gantt-renderer.test.tsx
git commit -m "fix(project): draw Gantt grid lines with zero rows, drop the bottom timeline and adjust tools"
git push origin feat/ui-design
```

### Task 9: Website module surfaces

**Files:**
- Audit/modify: `core-front/apps/shell/app/app/website/pages/[id]/design/PageEditor.tsx`, `BlockPalette.tsx`, `Inspector.tsx`, `BlockSettings.tsx`, `FieldDisplaySettings.tsx`, `FormSettings.tsx`, `SearchSettings.tsx`, `LinkPicker.tsx`, `RecordPicker.tsx`
- Audit/modify: `core-front/apps/shell/app/app/website/workflows/WorkflowMap.tsx`, `WorkflowDialogs.tsx`, `core-front/apps/shell/app/app/website/workflows/page.tsx`
- Modify: `core-front/apps/shell/app/app/settings/website/{legal/LegalForm.tsx, localization/LocalizationForm.tsx, security-txt/SecurityTxtForm.tsx, robots-txt/RobotsTxtForm.tsx, routing/RoutingForm.tsx}` (remove redundant inner `maxWidth: 720`)
- Audit/modify: `core-front/apps/shell/app/app/settings/website/{published, outbox, users}/` tables for shared empty/error states
- Test: existing tests beside the touched components; add tests only where a behaviour (not just styling) changes.

**Interfaces:**
- Consumes: `.erp-page` inset (once), `SettingsPage variant="column"` (batch 09), shared empty/error state patterns from `renderers.tsx`.
- Produces: website dedicated surfaces consistent with `DESIGN.md`; no public-site (`src/website/blocks/*`) changes.

- [ ] **Step 1: Audit and record**

Render the page editor, workflow map, and the three administration tables on the local instance at 390/768/1280/1920. Record per surface: inset duplication, page-level overflow, bare empty/error states, chrome height vs. the 48 px rule. This audit is the task report's first section; fix only what it lists.

- [ ] **Step 2: Remove the redundant width constraint**

Delete `sx={{ maxWidth: 720 }}` (or the `maxWidth: 720` entry) from the five inner forms above; their `page.tsx` wrappers already apply `SettingsPage variant="column"`. Verify no form loses its 720 px column.

- [ ] **Step 3: Fix the audited surfaces**

For each audit finding: route `workflows/page.tsx` through the same page chrome as other module pages (no bare `Container`); give `PageEditor`/`WorkflowMap` the single `.erp-page` inset and 48 px chrome without duplicating padding; apply the shared empty/error state components to the published/outbox/users tables instead of bare content. Do not change editor data models, block definitions, or workflow logic.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd core-front && pnpm --filter @eerp/shell test && pnpm --filter @eerp/shell typecheck`
Expected: PASS (full shell suite, since the audit touches several surfaces).

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/app/app/website core-front/apps/shell/app/app/settings/website
git commit -m "fix(website): align editor, workflow map and administration tables with the DESIGN contract"
git push origin feat/ui-design
```

### Task 10: Final acceptance

**Files:**
- Create: `.superpowers/sdd/10-batch/progress.md` (ledger, git-ignored)

**Interfaces:**
- Consumes: Tasks 0–9 pushed to `origin/feat/ui-design`.
- Produces: a verified batch with recorded results.

- [ ] **Step 1: Rebuild and run the full gates**

```bash
cd /home/diskmth/Dev/EERP/.qwen/worktrees/erp-ui && make bootstrap
cd core-front && pnpm lint && pnpm -r typecheck && pnpm --filter @eerp/core-front test && pnpm --filter @eerp/shell test
cd ../core && go test ./internal/office/...
```

Expected: all green. Fix any regression in the owning task's files before proceeding.

- [ ] **Step 2: Visual acceptance at 390/768/1280/1920**

With `agent-browser` on `https://localhost:8443`, exercise and screenshot: (1) list row click opens the form; (2) main menu and settings hub tile spacing/width; (3) website editor, workflow map, administration tables; (4) POS quantity dialog; (5) Euro-Office width and chevron hide/show; (6) todo create → hard reload → list still found; (7) calendar day tiles; (8) Gantt lines present, no bottom tools. Assert zero console/network errors on each route.

- [ ] **Step 3: Record the ledger and confirm the branch is clean**

Write `.superpowers/sdd/10-batch/progress.md` with per-task commit hashes, reproduction findings (Tasks 4, 7, 8), and visual results. Verify `git status` shows only the untracked `compose.override.yml` and that `feat/ui-design` is pushed.

- [ ] **Step 4: Whole-branch review**

Dispatch a fresh reviewer on the base-to-head diff (`5a67569c..HEAD`) against this plan and the spec. Fix any finding, re-run the affected tests, and push again before reporting the batch complete.

## Task 9 audit result

Recorded 2026-12-27 from the final whole-branch review fix wave, so the Task 9
audit is traceable in git rather than only in the git-ignored ledger. Each
surface below was inspected against `DESIGN.md` for (a) the `.erp-page` inset
applied once, (b) 48 px chrome, and (c) page-level overflow, plus bare
empty/error states. The earlier Task 9 commit (`522dacad`) already routed
`workflows/page.tsx` through `SettingsPage variant="wide"`, removed the
redundant inner `maxWidth: 720` from the five website settings forms, and gave
the published/outbox/users tables shared empty/error states. No further code
fix was made in this wave: no surface below showed a proven defect of the
kinds above, and style-only refactors were out of scope.

- `PageEditor` — unchanged. The toolbar explicitly takes no side padding
  because the ERP layout already insets the page once; the fixed settings
  panel uses `top: 48` to sit below the dense 48 px top bar, with a spacer so
  the canvas does not run under it. The `Container maxWidth="lg"` inside
  `SiteTheme` is the pasteboard mimicking the public site's container width,
  not a second page inset. Empty layout has a centred hint and error state
  uses `ViewBanner`; block previews use `Skeleton` / a "Nothing to show yet"
  empty state. Canvas column uses `minWidth: 0`.
- `BlockPalette` — unchanged. It is a `Menu` (`width: 340`,
  `maxHeight: '70vh'`) with dense items; it adds no page padding, fixed
  height, or page-level width, so there is nothing to duplicate or overflow.
- `Inspector` (`InspectorHeader` / `InspectorSection`) — unchanged. Panel
  header is a sticky `px: 2, py: 1.25` row with `minWidth: 0` title and a
  divider; sections separate with a hairline. No page inset or chrome height
  of its own.
- `BlockSettings` — unchanged. Panel content built from `InspectorSection`s
  and `minmax(0, 1fr)` field grids with `overflowWrap: 'anywhere'` labels.
  Unpublished-field warnings and publish errors surface through
  `PublishFields`' `ViewBanner` (warning), not bare text.
- `FieldDisplaySettings` — unchanged. A `Dialog` (`fullWidth`,
  `maxWidth="md"`), not a page: no page inset applies. Its grid uses
  `minmax(0, 1fr) 300px` collapsing to one column below `md`, the icon
  picker scrolls internally (`maxHeight: 168`, `overflowY: 'auto'`), and its
  empty/loading states are "No icon matches." and `Skeleton`s; the preview
  has a "Nothing to show for this field." state.
- `FormSettings` — unchanged. Panel content in `InspectorSection`s with
  `p: 1.5` item boxes; rows use `flexWrap: 'wrap'` with `minWidth: 120`
  controls, so nothing forces page-level overflow.
- `SearchSettings` — unchanged. Panel content; an empty target list shows
  "Add a table to search in." and field checkboxes use
  `repeat(2, minmax(0, 1fr))` with `overflowWrap: 'anywhere'`.
- `LinkPicker` — unchanged. A stack of `TextField`s only; invalid external
  URLs get the field's `error` state and helper text. No layout surface.
- `RecordPicker` — unchanged. A single `Autocomplete` with `loadingText`
  ("Loading…") and `noOptionsText` ("No records"); a failed fetch stops
  loading and keeps any previously loaded options instead of clearing them.
- `WorkflowMap` — unchanged. Rendered inside the already-fixed
  `SettingsPage variant="wide"` page. The flow canvas is a `Paper` with
  `minWidth: 0` / `minHeight: 320`, the aside uses
  `minmax(0, 1fr)` columns at 320 px wide on `md`, save errors use
  `ViewBanner`, and an empty problem list shows a "No problems found."
  state with a success icon.
- `WorkflowDialogs` — unchanged. Standard MUI `Dialog`s (`fullWidth`,
  `maxWidth="xs"`); busy state disables actions. Dialogs carry no page
  inset or 48 px page chrome.
- `workflows/page.tsx` — unchanged in this wave (fixed in `522dacad`).
  Verified still using `SettingsPage variant="wide"` with a heading, subtitle
  and `LazyWorkflowMap`; no bare `Container`.

Verification for this audit: the nine existing suites covering these
surfaces pass (81 tests) — `PageEditor`, `BlockPalette`,
`FieldDisplaySettings`, `FormSettings`, `SearchSettings`, `LinkPicker`,
`RecordPicker`, `WorkflowMap`, `WorkflowDialogs`. `Inspector` and
`BlockSettings` have no dedicated test file; they are exercised through
`PageEditor.test.tsx` and the settings tests above.

## Self-review notes

- Spec coverage: items 1–10 map to Tasks 1, 2, 9, 3, 4, 5, 6, 7, 8 respectively; Task 0 preserves the batch-09 plan; Task 10 is the acceptance gate. Non-goals (batch 09 redo, public site, Go beyond `session.go`) are restated in Global Constraints.
- Reproduction gates are Steps 1 of Tasks 4, 7 and 8, before any code edit, as the spec requires.
- Type consistency: `openRecord`, `useAutoHideHeader`, `gridLines`, `listPersonalTodoLists`/`listTeamTodoLists`, `SettingsPage` and `sections` names are used exactly as defined in the current code.
