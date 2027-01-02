# EERP Project analytics and workspaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Finish organization, product breakdown, risk, analytics and dedicated project routes.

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

- Missing progress.
- Residual risk.
- Export dimensions.
- Matrix widths.
- Week boundary.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 6 of 8.** Start from the reviewed result of 05-planning.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Organization and deliverable diagrams

**Files**

- Modify `core-front/packages/core-front/src/views/diagram/obs-renderer.tsx`, `core-front/packages/core-front/src/views/diagram/obs-box.tsx`, `core-front/packages/core-front/src/views/diagram/pbs-renderer.tsx`, `core-front/packages/core-front/src/views/diagram/pbs-box.tsx`, `core-front/packages/core-front/src/views/diagram/deliverable-box.tsx`
- Test `core-front/packages/core-front/src/views/diagram/obs-renderer.test.tsx`, `core-front/packages/core-front/src/views/diagram/obs-box.test.tsx`, `core-front/packages/core-front/src/views/diagram/pbs-renderer.test.tsx`

**Interfaces** OBS and PBS nodes under the pinned project.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **organization and deliverable diagrams**. Check incomplete pages, unassigned branch and a long deliverable name in phone full screen. Confirm totals match the original fixtures.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/diagram/obs-renderer.test.tsx' 'src/views/diagram/obs-box.test.tsx' 'src/views/diagram/pbs-renderer.test.tsx')
```

- [ ] Align node typography, selection, labels and progress with shared controls. Keep paging, tree geometry, assignment, rollups and export semantics intact.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align organization and deliverable diagrams"`.

### Task 2: Risk workspace

**Files**

- Modify `core-front/packages/core-front/src/views/risk/risk-renderer.tsx`, `core-front/packages/core-front/src/views/risk/risk-matrix.tsx`, `core-front/packages/core-front/src/views/risk/risk-register.tsx`, `core-front/packages/core-front/src/views/risk/ishikawa.tsx`
- Test `core-front/packages/core-front/src/views/risk/risk-renderer.test.tsx`, `core-front/packages/core-front/src/views/risk/scoring.test.ts`

**Interfaces** Risk matrix, register and cause diagram.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **risk workspace**. Check unscored and scored risks, toggle residual, open a record by keyboard, inspect a long cause and compare scores with baseline.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/risk/risk-renderer.test.tsx' 'src/views/risk/scoring.test.ts')
```

- [ ] Use readable labeled scales and selected cells, keyboard-accessible register rows and mobile cards. Keep current vs residual modes, scoring, missing values and risk colors. Use local pan for two-dimensional drawings.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align risk workspace"`.

### Task 3: Risk sheets and export dialog

**Files**

- Modify `core-front/packages/core-front/src/views/risk/register-sheet-view.tsx`, `core-front/packages/core-front/src/views/risk/register-export-dialog.tsx`
- Test `core-front/packages/core-front/src/views/risk/register-sheet.test.ts`, `core-front/packages/core-front/src/views/risk/register-export.test.ts`, `core-front/packages/core-front/src/views/risk/risk-renderer.test.tsx`

**Interfaces** Risk on-screen preview controls and export dialog.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **risk sheets and export dialog**. Verify filtered and empty sheets, cancel, keyboard focus return and identical fixture export data. Check horizontal scrolling stays within the sheet.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/risk/register-sheet.test.ts' 'src/views/risk/register-export.test.ts' 'src/views/risk/risk-renderer.test.tsx')
```

- [ ] Apply aligned table headers, scoped errors and accessible modal controls. Preserve export content, paper settings, generated files and sheet dimensions.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align risk sheets and export dialog"`.

### Task 4: Project insights and charts

**Files**

- Modify `core-front/packages/core-front/src/views/insights/insights-renderer.tsx`, `core-front/packages/core-front/src/views/insights/burn-chart.tsx`, `core-front/packages/core-front/src/views/insights/evm-chart.tsx`, `core-front/packages/core-front/src/views/insights/flow-chart.tsx`, `core-front/packages/core-front/src/views/insights/milestone-roadmap.tsx`, `core-front/packages/core-front/src/views/insights/risk-trend.tsx`
- Test `core-front/packages/core-front/src/views/insights/insights-renderer.test.tsx`, `core-front/packages/core-front/src/views/charts/line-chart.test.tsx`

**Interfaces** Insights tabs and their chart bodies.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **project insights and matrices Verify missing metrics remain distinct from zero.**. align project insights and charts
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/insights/insights-renderer.test.tsx' 'src/views/charts/line-chart.test.tsx')
```

- [ ] Use shared chart chrome, legible tab states, localized dates and labeled series. Preserve pinned-project calculations, all six tabs, incomplete data and forecast differences.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align project insights and matrices"`.

### Task 5: Responsibility and dependency matrices

**Files**

- Modify `core-front/packages/core-front/src/views/matrix/matrix-renderer.tsx`, `core-front/packages/core-front/src/views/matrix/dsm.tsx`, `core-front/packages/core-front/src/views/matrix/eisenhower.tsx`, `core-front/packages/core-front/src/views/matrix/raci.tsx`
- Test `core-front/packages/core-front/src/views/matrix/matrix-renderer.test.tsx`, `core-front/packages/core-front/src/views/ui-store.test.ts`

**Interfaces** MatrixRenderer, RACI, DSM and Eisenhower.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **responsibility and dependency matrices**. Exercise each tab. Resize RACI then reload, verify the saved width and assignments persist. Confirm a denied edit remains disabled.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/matrix/matrix-renderer.test.tsx' 'src/views/ui-store.test.ts')
```

- [ ] Separate focus, assignment and selected cells. Align headers, preserve keyboard access and local scroll. Retain saved column widths, user IDs and project filtering.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align responsibility and dependency matrices"`.

### Task 6: Daily and weekly project pages

**Files**

- Modify `core-front/apps/shell/src/project/MyDay.tsx`, `core-front/apps/shell/src/project/TimesheetWeek.tsx`, `core-front/apps/shell/app/app/project/my-day/page.tsx`, `core-front/apps/shell/app/app/project/timesheet-week/page.tsx`
- Test `core-front/apps/shell/src/project/MyDay.test.tsx`, `core-front/apps/shell/src/project/TimesheetWeek.test.tsx`

**Interfaces** Dedicated project list and weekly grid.

**Design** Data tables and trees.

- [ ] Reproduce and pin **daily and weekly project pages Ensure keyboard focus never scrolls the entire page sideways.**. Check overdue, unplanned tasks, Sunday-to-Monday boundary, zero versus blank hours and unchanged row and column sums.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/project/MyDay.test.tsx' 'src/project/TimesheetWeek.test.tsx')
```

- [ ] Use semantic date groups, aligned figures and scoped scroll. Preserve task links, week boundaries, logged units, editing and disabled states.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align daily and weekly project pages"`.

### Task 7: Workload and portfolio

**Files**

- Modify `core-front/apps/shell/src/project/Workload.tsx`, `core-front/apps/shell/src/project/Portfolio.tsx`, `core-front/apps/shell/app/app/project/workload/page.tsx`, `core-front/apps/shell/app/app/project/portfolio/page.tsx`
- Test `core-front/apps/shell/src/project/Workload.test.tsx`, `core-front/apps/shell/src/project/Portfolio.test.tsx`

**Interfaces** Dedicated capacity and portfolio tables.

**Design** Data tables and trees.

- [ ] Reproduce and pin **workload and portfolio**. Compare the eight-week period, overloaded and unavailable entries, empty portfolio and page limit. Verify counts and URLs unchanged.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/project/Workload.test.tsx' 'src/project/Portfolio.test.tsx')
```

- [ ] Use the same numeric alignment, focus, readable occupancy labels and local timeline scroll. Preserve aggregation, date range, paging caps and unassigned rows.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align workload and portfolio"`.
