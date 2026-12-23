# EERP Planning and visualization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Migrate scheduling, graph modes and shared diagrams without changing data geometry.

**Architecture:** Change the shared engine and MUI theme first. Prove the system on invoices and stock movements before applying it to every specialized workspace. Treat inheritance as a valid result when measured.

**Tech Stack:** Next.js App Router, React, TypeScript, MUI + Emotion, Zustand, pnpm 12.18.0, Vitest and Testing Library.

**Spec:** [Internal ERP visual migration](../../specs/2026-12-23-erp-ui-design.md) · [Visual contract](../../../../DESIGN.md) · [Product](../../../../PRODUCT.md)

## Global Constraints

- Preserve routes, query parameters, descriptor order and extensions, ACLs, data contracts, calculations, workflow transitions, mutations, localization, shortcuts, persistence and recovery behavior.
- Keep Next.js 16, React 19, TypeScript, MUI 9, MUI X, Emotion, Zustand, Font Awesome and existing workspace dependencies. No framework change, UI kit, runtime Markdown parser or feature flag.
- Use DESIGN.md for visual values and PRODUCT.md for scope. Use existing code and tests for behavior. Keep the public site, embedded site preview, print/PDF content and external editor UI independent.
- Light and dark are peers. Require WCAG 2.2 AA, 4.5:1 text and 3:1 meaningful non-text contrast, visible keyboard focus and no color-only meaning.
- Keep a 48 px bar, 12/16/24 px insets below 600/at 600/at 1200 px, 36 px desktop grid headers, 40 px desktop rows, 48 px touch rows and at least 44 px touch targets. Keep POS 56/72 px exceptions.
- Preserve public exports, lazy loading, SSR and hydration. Never edit generated output, secrets, production records, the Go backend or business descriptors for a visual match.

## Review Focus

- Failed optimistic move.
- Calendar rollover.
- Partial aggregation.
- Arrow coordinates.
- Full-screen Back.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 5 of 8.** Start from the reviewed result of 04-administration.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Kanban

**Files**

- Modify `core-front/packages/core-front/src/views/kanban-renderer.tsx`, `core-front/packages/core-front/src/views/quick-create.tsx`
- Test `core-front/packages/core-front/src/views/kanban-renderer.test.tsx`, `core-front/packages/core-front/src/views/quick-create.test.tsx`, `core-front/packages/core-front/src/views/kanban-columns.test.ts`

**Interfaces** KanbanRenderer and its existing move path.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **kanban**. Exercise writer move and rejected move with the same record. Check source lane restoration, merged-column handling and no Move control for readers.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/kanban-renderer.test.tsx' 'src/views/quick-create.test.tsx' 'src/views/kanban-columns.test.ts')
```

- [ ] Use lane counts, 12 px card padding and 8 px gap. Preserve mobile snapping, record colors, accessible move menu, quick create and rollback. Expose a non-drag control through the existing guarded move path on desktop too.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align kanban"`.

### Task 2: Calendar

**Files**

- Modify `core-front/packages/core-front/src/views/calendar-renderer.tsx`, `core-front/packages/core-front/src/views/quick-create.tsx`
- Test `core-front/packages/core-front/src/views/calendar-renderer.test.tsx`, `core-front/packages/core-front/src/views/quick-create.test.tsx`, `core-front/packages/core-front/src/views/undo-toast.test.tsx`

**Interfaces** CalendarRenderer and its schedule/unschedule handlers.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **calendar**. Check month rollover, unscheduled card, failed schedule rollback, recover and keyboard change of day. Verify no duplicate creation when a card is clicked.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/calendar-renderer.test.tsx' 'src/views/quick-create.test.tsx' 'src/views/undo-toast.test.tsx')
```

- [ ] Separate today, selection, keyboard focus and unscheduled states. Preserve existing dates and week boundaries. At phone widths use day counts and selected-day list, with non-overlapping targets and alternatives where seven cells cannot fit. Keep non-drag scheduling and undo reachable.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align calendar"`.

### Task 3: Charts and dashboard tiles

**Files**

- Modify `core-front/packages/core-front/src/views/graph-widgets.tsx`, `core-front/packages/core-front/src/views/charts/line-chart.tsx`, `core-front/packages/core-front/src/views/legend/legend-view.tsx`
- Test `core-front/packages/core-front/src/views/graph-widgets.test.tsx`, `core-front/packages/core-front/src/views/charts/line-chart.test.tsx`, `core-front/packages/core-front/src/views/legend/legend-view.test.tsx`, `core-front/packages/core-front/src/views/graph-indicators.test.tsx`

**Interfaces** Preserve CATEGORICAL_LIGHT, CATEGORICAL_DARK, useGraphPalette and chrome export shapes.

**Design** Colors, Specialized workspaces.

- [ ] Reproduce and pin **charts and dashboard tiles**. Inspect zero, missing, negative and partial series. Confirm category order, selected colors, chart labels and 3:1 meaningful strokes on both backgrounds.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/graph-widgets.test.tsx' 'src/views/charts/line-chart.test.tsx' 'src/views/legend/legend-view.test.tsx' 'src/views/graph-indicators.test.tsx')
```

- [ ] Map chrome ink, muted labels and meaningful axis strokes to semantic roles. Use distinct text, point shapes or patterns alongside data colors. Align values and units, keep no-data and incomplete-data warnings. Keep accessible chart descriptions and keyboard equivalents to pointer tips.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align charts and dashboard tiles"`.

### Task 4: Graph canvas and configuration

**Files**

- Modify `core-front/packages/core-front/src/views/graph-renderer.tsx`, `core-front/packages/core-front/src/views/graph-widget-config.tsx`, `core-front/packages/core-front/src/views/graph-calc-fields.tsx`
- Test `core-front/packages/core-front/src/views/graph-renderer.test.tsx`, `core-front/packages/core-front/src/views/graph-widget-config.test.tsx`, `core-front/packages/core-front/src/views/graph-calc-fields.test.tsx`, `core-front/packages/core-front/src/views/graph-server.test.tsx`

**Interfaces** GraphRenderer and existing aggregation/layout stores.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **graph canvas and configuration**. At 599/600 verify the narrow projection does not write layout changes. Test invalid mean in a local dialog, closing focus and totals exceeding the loaded page.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/graph-renderer.test.tsx' 'src/views/graph-widget-config.test.tsx' 'src/views/graph-calc-fields.test.tsx' 'src/views/graph-server.test.tsx')
```

- [ ] Keep toolbar and editors compact, keyboard operable and clearly scoped. Use one read-only column below 600 px measured container width. Preserve hidden tiles, aggregate scope, variables, drag/resize and desktop layout data.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align graph canvas and configuration"`.

### Task 5: Gantt drawing and accessible actions

**Files**

- Modify `core-front/packages/core-front/src/views/gantt-renderer.tsx`, `core-front/packages/core-front/src/views/gantt-roadmap.tsx`
- Test `core-front/packages/core-front/src/views/gantt-renderer.test.tsx`, `core-front/packages/core-front/src/views/gantt-roadmap.test.tsx`, `core-front/packages/core-front/src/views/gantt-tree.test.ts`

**Interfaces** GanttRenderer with its existing rowY, onBarKey and guarded move callbacks.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **gantt drawing and accessible actions**. Test an existing dependency, a milestone and an unscheduled item. Compare arrow ends and bar centers at two zooms. Cancelled gestures must write zero times. Verify equivalent keyboard and touch edits.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/gantt-renderer.test.tsx' 'src/views/gantt-roadmap.test.tsx' 'src/views/gantt-tree.test.ts')
```

- [ ] Preserve ROW_H 32, ROW_GAP 4, arrow endpoints, baseline and milestone alignment. Restyle timeline labels and bars with text cues. For small drag targets expose the same authorized date/resize operations via 44 px controls outside the drawing. Keep pointer cancellation and time calculations.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align gantt drawing and accessible actions"`.

### Task 6: Dependencies, critical path and exchange

**Files**

- Modify `core-front/packages/core-front/src/views/dependencies-widget.tsx`, `core-front/packages/core-front/src/views/dependency-wizard.tsx`, `core-front/packages/core-front/src/views/critical-path-controls.tsx`, `core-front/packages/core-front/src/views/exchange/exchange-menu.tsx`, `core-front/packages/core-front/src/views/exchange/import-wizard.tsx`
- Test `core-front/packages/core-front/src/views/dependencies-widget.test.tsx`, `core-front/packages/core-front/src/views/dependency-wizard.test.tsx`, `core-front/packages/core-front/src/views/critical-path-controls.test.tsx`, `core-front/packages/core-front/src/views/exchange/exchange-menu.test.tsx`, `core-front/packages/core-front/src/views/exchange/import-wizard.test.tsx`

**Interfaces** Existing project wizard and exchange handlers.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **dependencies, critical path and exchange**. Check cancelled wizard, invalid file fixture, pinned project ID, unchanged threshold blur and read-only access. No real imports.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/dependencies-widget.test.tsx' 'src/views/dependency-wizard.test.tsx' 'src/views/critical-path-controls.test.tsx' 'src/views/exchange/exchange-menu.test.tsx' 'src/views/exchange/import-wizard.test.tsx')
```

- [ ] Apply dialog geometry, focus restoration, labeled thresholds and pending/error states. Keep dependency direction and lag, pinned project, import steps and export formats unchanged. Provide alternatives to dependency drag using current editor actions. Keep a 44 px non-drag way to edit a relationship outside the timeline.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align dependencies, critical path and exchange"`.

### Task 7: Diagram canvas and toolbar

**Files**

- Modify `core-front/packages/core-front/src/views/diagram/diagram-canvas.tsx`, `core-front/packages/core-front/src/views/diagram/toolbar.tsx`, `core-front/packages/core-front/src/views/diagram/task-box.tsx`
- Test `core-front/packages/core-front/src/views/diagram/diagram-canvas.test.tsx`, `core-front/packages/core-front/src/views/diagram/task-box.test.tsx`, `core-front/packages/core-front/src/views/diagram/export.test.ts`, `core-front/packages/core-front/src/views/diagram/history.test.ts`

**Interfaces** Shared diagram interaction surface and task nodes.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **diagram canvas and toolbar**. Verify keyboard focus remains visible on a long box. Escape exits full screen once, history remains stable, export bounds match and zoom never mutates coordinates.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/diagram/diagram-canvas.test.tsx' 'src/views/diagram/task-box.test.tsx' 'src/views/diagram/export.test.ts' 'src/views/diagram/history.test.ts')
```

- [ ] Keep graph topology, measurements, labels, pan/zoom, undo and export. Distinguish hover and selection without dimming text below contrast. Preserve mobile full screen, Back, Escape, Fit, More and editing by keyboard and touch.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align diagram canvas and toolbar"`.

### Task 8: Work and dependency diagrams

**Files**

- Modify `core-front/packages/core-front/src/views/diagram/wbs-renderer.tsx`, `core-front/packages/core-front/src/views/diagram/pert-renderer.tsx`
- Test `core-front/packages/core-front/src/views/diagram/wbs-renderer.test.tsx`, `core-front/packages/core-front/src/views/diagram/pert-renderer.test.tsx`, `core-front/packages/core-front/src/views/diagram/wbs.test.ts`, `core-front/packages/core-front/src/views/diagram/pert.test.ts`

**Interfaces** WBS and PERT renderers using the shared diagram surface.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **work and dependency diagrams**. Compare multi-level groups, disconnected tasks, long node labels and narrow navigation. Check refused write and graph links after reflow.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/diagram/wbs-renderer.test.tsx' 'src/views/diagram/pert-renderer.test.tsx' 'src/views/diagram/wbs.test.ts' 'src/views/diagram/pert.test.ts')
```

- [ ] Reuse toolbar and focus conventions. Make hierarchy, criticality and relationship types readable without color. Preserve auto layout, grouping, dependency semantics and ordering.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align work and dependency diagrams"`.
