# EERP Invoice and warehouse pilots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Deliver keyboard-safe tables and forms on both pilots and verify CRM parity.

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

- Shared-filter unapply.
- Row activation versus selection.
- No matches versus failure.
- Invalid field in another tab.
- Embedded save versus parent save.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 2 of 8.** Start from the reviewed result of 01-foundations.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Invoice toolbar and view modes

**Files**

- Modify `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/list-selection.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`

**Interfaces** TreeRenderer, CreateBar, DisplayModeSwitcher and SelectionBar.

**Design** Data tables and trees.

- [ ] Reproduce and pin **phone actions wrap without exceeding the grid**. In renderers.test.tsx use `setViewportWidth(390)` and `expect(screen.getByRole("button",{name:/Display mode/})).toHaveAttribute("aria-haspopup","menu")`. Test writer vs reader, two checked rows, 0 loaded rows and mode fallback. Compare list/mobile.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx')
```

- [ ] Align title, centered search, selection count/actions and gated Create. Put banner and enabled modes before content, with selected underline. Keep the 600 px phone switch and measure wrap for long translations. Preserve the existing query filter forwarding and loaded-row scope.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align list actions and mode controls"`.

### Task 2: Search and saved criteria

**Files**

- Modify `core-front/packages/core-front/src/views/search-bar.tsx`, `core-front/packages/core-front/src/views/relation-filter-input.tsx`, `core-front/packages/core-front/src/views/geo-filter-inputs.tsx`
- Test `core-front/packages/core-front/src/views/search-bar.test.tsx`, `core-front/packages/core-front/src/views/geo-filter-inputs.test.tsx`, `core-front/packages/core-front/src/views/saved-filter-ops.test.tsx`

**Interfaces** SearchBar remains the single filter source across modes.

**Design** Search and filters.

- [ ] Reproduce and pin **unapplying a shared filter cannot delete it**. Using the existing saved-filter provider assert `expect(remove).not.toHaveBeenCalled()` for a shared filter after unapply, with remove bound to the fixture delete spy. Confirm own deletion, undo, focus return and an unbroken long value at 320.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/search-bar.test.tsx' 'src/views/geo-filter-inputs.test.tsx' 'src/views/saved-filter-ops.test.tsx')
```

- [ ] Set 450 px cap, shrinkable slot, visible 32 px applied chips, 8 px gap, 16 px phone menu margins. Keep field/operator/value/add order, saved ownership, geo, relation, group and debounce behavior. Give delete and unapply distinct accessible names and preserve recovery.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): clarify shared search and filter ownership"`.

### Task 3: Measured grid density

**Files**

- Modify `core-front/packages/core-front/src/views/tokens.ts`, `core-front/packages/core-front/src/views/use-phone.ts`, `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/relation-widgets.tsx`
- Test `core-front/packages/core-front/src/views/use-phone.test.tsx`, `core-front/packages/core-front/src/views/tokens.test.ts`, `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/relation-widgets.test.tsx`

**Interfaces** Add `useGridMetrics(): {rowHeight: number, columnHeaderHeight: number}` alongside usePhone. Call unconditionally in the grid-owning components.

**Design** Data tables and trees.

- [ ] Reproduce and pin **grid metrics follow pointer independently of width**. At 1280 fine assert `expect(renderHook(useGridMetrics).result.current).toEqual({rowHeight:40,columnHeaderHeight:36})`. Repeat 390 and coarse 1280 for 48/44. Verify DOM row heights and non-overlap at 200% text.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/use-phone.test.tsx' 'src/views/tokens.test.ts' 'src/views/renderers.test.tsx' 'src/views/relation-widgets.test.tsx')
```

- [ ] Use layout.gridRowHeight 40, gridHeaderHeight 36, phone or coarse pointer 48/44. Pass actual props to lazy DataGrid in flat lists and embedded relation grids including wizards. Increase measured heights alongside text scaling. Respect explicit column order, 12 px insets, 48 px checkbox column, 140 px phone data minimum and local horizontal scroll. The existing viewport stub handles only widths. Use separate media queries for coarse pointer and max-width and override matchMedia only in the coarse test, restoring it afterwards. Use usePhone for the phone width branch. Preserve the client directive and lazy grid import.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): connect actual grid geometry to density tokens"`.

### Task 4: Keyboard, selection and numeric columns

**Files**

- Modify `core-front/packages/core-front/src/views/renderers.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`

**Interfaces** TreeRenderer column construction and row activation. Keep layoutFieldOrder, relation labels, status renderers, pagination and formPath. Treat status cells and identifying links as separate cases when the field order is customized.

**Design** Data tables and trees.

- [ ] Reproduce and pin **Enter opens one record and Space only selects**. For the existing CRM fixture with id c1, scope to its grid row. After checkbox click `expect(pushMock).not.toHaveBeenCalled()`. After Enter on the identifying cell `expect(pushMock).toHaveBeenCalledTimes(1)` and `expect(pushMock).toHaveBeenCalledWith("/app/crm/c1")`. Check no-formPath and very long totals.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx')
```

- [ ] Use the first visible identifying cell as the underlined keyboard route with the grid tab model. Avoid double activation by excluding nested controls from row navigation. Preserve selection model and form navigation state. Apply selected tint and 2 px inset focus independently. Align numeric cells and headers to end with tabular digits, preserving original formatters.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): separate grid focus selection and activation"`.

### Task 5: Semantic statuses without workflow inference

**Files**

- Create `core-front/packages/core-front/src/views/status-badge.tsx`
- Modify `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/status-bar.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/status-bar.test.tsx`

**Interfaces** Create internal `statusTone(entity: string, value: string): "neutral" | "info" | "success" | "warning"` and `StatusBadge({entity,value}: {entity:string,value:string})` in status-badge.tsx. Do not change StatusBarProps.

**Design** Status badges and workflow steps.

- [ ] Reproduce and pin **overdue differs from cancelled and unknown**. `expect(statusTone("invoice","overdue")).toBe("warning")`, `expect(statusTone("stock_move","done")).toBe("success")`, `expect(statusTone("other","paid")).toBe("neutral")`. Cover all table entries, no current duplicate and one permitted CRM commit.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' 'src/views/status-bar.test.tsx')
```

- [ ] Apply the exact DESIGN.md mapping to selection status cells only. Translate existing labels, leave missing values empty and unknown labels neutral. Never infer rank, lateness or completion. Keep current-step emphasis and aria-current, configured order/subset, editable CRM menu below 768, and read-only invoice/movement trails.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): distinguish business status from editable steps"`.

### Task 6: Empty, loading, failure and paging

**Files**

- Modify `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/search-bar.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/search-bar.test.tsx`, `core-front/packages/core-front/src/views/loader.test.tsx`

**Interfaces** TreeRenderer, RowsPerPageInput, existing active filters, loading/error signals and DataGrid slots.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **a failed filtered read cannot claim zero matches**. Reject the existing paged list fixture and assert `expect(await screen.findByRole("alert")).toBeVisible()` and no no-match message. Check empty, filtered-empty, refresh with existing rows, approximate total, invalid page size and first/last guards.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' 'src/views/search-bar.test.tsx' 'src/views/loader.test.tsx')
```

- [ ] Give distinct local feedback for no records and no matches. Keep active chips, recovery, header and permitted Create visible, suppress empty advice on failure. Preserve estimates, pending state, existing stale-response guards and 1 to 100 input behavior. No loading route or invented retry. Do not confuse an active immutable route constraint with a removable criterion.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): differentiate grid outcomes and paging"`.

### Task 7: Stock toolbar and workflow priority

**Files**

- Modify `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/header-button-container.tsx`, `core-front/packages/core-front/src/views/form-actions-menu.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/header-button-container.test.tsx`, `core-front/packages/core-front/src/views/form-actions-menu.test.tsx`, `core-front/apps/shell/src/components/SaveShortcut.test.tsx`

**Interfaces** FormRenderer owns dirty state. Add optional `saveHasPriority?: boolean` to HeaderButtonContainerProps, default false.

**Design** Forms and validation.

- [ ] Reproduce and pin **a dirty movement keeps Validate available**. In a persisted planned movement fixture assert `expect(screen.getByRole("button",{name:"Validate"})).toBeEnabled()` before and after a draft edit. Verify a single Save from Ctrl/Cmd+Enter, clean disabled Save, options and pending guards.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' 'src/views/header-button-container.test.tsx' 'src/views/form-actions-menu.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'src/components/SaveShortcut.test.tsx')
```

- [ ] Preserve Reset, Save, options, workflow, status and record navigation order, 8 px gaps and named phone Save. Pass priority only for a dirty writable record. Emphasize first visible primary workflow action otherwise. Keep permissions, disabled logic, new-record gates, confirm dialogs and header callbacks unchanged.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): balance form save and workflow priority"`.

### Task 8: Record layout and notebook

**Files**

- Modify `core-front/packages/core-front/src/views/layout-renderer.tsx`, `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/chatter-panel.tsx`
- Test `core-front/packages/core-front/src/views/layout-renderer.test.tsx`, `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/chatter-panel.test.tsx`

**Interfaces** LayoutForm, TitleField, NotebookNode and FormRenderer retain normalized nodes and stable keys.

**Design** Layout, Forms and validation.

- [ ] Reproduce and pin **a narrow wizard on a wide screen stacks fields**. Measure 639/640 px content on a 1536 px viewport. Switch tabs with unsaved edits and confirm `expect(input).toHaveValue("Draft A")` on return. Check widths 1499/1500, chatter resize and mobile form board.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/layout-renderer.test.tsx' 'src/views/renderers.test.tsx' 'src/views/chatter-panel.test.tsx')
```

- [ ] Use 24/16/12 px padding, header image beside record identity, two equal columns with 24 px gap at container width 640 and one below. Preserve field order, mounted tab content, independently saved pages and permission-gated add. Keep chatter stacked below 1500 then resizable at 280 to 640, initially 360.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): reflow forms by container and keep notebook state"`.

### Task 9: Standard fields and labels

**Files**

- Modify `core-front/packages/core-front/src/views/widgets.tsx`, `core-front/packages/core-front/src/views/layout-renderer.tsx`
- Test `core-front/packages/core-front/src/views/widgets.test.tsx`, `core-front/packages/core-front/src/views/layout-renderer.test.tsx`

**Interfaces** Preserve WidgetProps, fieldWidget, useNumericInput and state evaluation.

**Design** Forms and validation, Typography.

- [ ] Reproduce and pin **zero, blank and leading zeros remain distinct**. Exercise localized decimal and percent editing, phone plus prefix and a text identifier 0012. Assert `expect(input).toHaveValue("0012")` for the identifier. Verify read-only values remain legible in both modes.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/widgets.test.tsx' 'src/views/layout-renderer.test.tsx')
```

- [ ] Style text, password, URL, phone, dates, selection, checkbox, switch, stars, numeric and table values using shared defaults. Keep labels above fields, required markers, hidden-label accessible names, 4 px helpers, 16 px touch text, end alignment, read-only ink and semantic disabled states. Retain all conversions and blur commits.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align descriptor fields and labels"`.

### Task 10: Field error navigation

**Files**

- Modify `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/layout-renderer.tsx`, `core-front/packages/core-front/src/views/error-alert.tsx`, `core-front/packages/core-front/src/views/form-context.tsx`, `core-front/packages/core-front/src/views/widgets.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/layout-renderer.test.tsx`, `core-front/packages/core-front/src/views/error-alert.test.tsx`

**Interfaces** Keep splitMissingFields and SerializedError. Provide scoped presentation feedback separate from useConditionRecord and the draft. Expose `useFieldError(name: string): string | undefined` inside form-context.tsx for field adapters.

**Design** Forms and validation, Drawers, dialogs and feedback.

- [ ] Reproduce and pin **failed save reveals the panel once**. Mock VALIDATION_ERROR on a second-tab field. Assert `expect(input).toHaveFocus()`, `expect(input).toHaveAttribute("aria-invalid","true")`, `expect(input).toHaveAccessibleDescription()` and `expect(update).toHaveBeenCalledTimes(1)`. Repeat with a hidden-only field, correct the draft and retry.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' 'src/views/layout-renderer.test.tsx' 'src/views/error-alert.test.tsx')
```

- [ ] Use existing validation results, normalized field order and active visibility. Link the invalid input to one localized helper. Reveal an inactive but available notebook tab, then focus its first fixable control once per failed submit. Never expose a hidden or unauthorized field. Focus the nearest summary for off-form errors. Clear obsolete feedback using existing error/reset lifecycle. Keep native validation. The same feedback must work in an embedded scope without leaking a parent error.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): connect validation results to accessible field recovery"`.

### Task 11: Relations, embedded rows and totals

**Files**

- Modify `core-front/packages/core-front/src/views/relation-widgets.tsx`, `core-front/packages/core-front/src/views/relation-summary-widget.tsx`, `core-front/packages/core-front/src/views/relation-proposal.tsx`
- Test `core-front/packages/core-front/src/views/relation-widgets.test.tsx`, `core-front/packages/core-front/src/views/relation-summary-widget.test.tsx`, `core-front/packages/core-front/src/views/relation-proposal.test.tsx`

**Interfaces** RelationSearchWidget, RelationTagsWidget, RelationListWidget, TaxTotalsWidget and wizard scopes. Consume useGridMetrics and useFieldError.

**Design** Forms and validation, Data tables and trees.

- [ ] Reproduce and pin **nested relation save stays inside the wizard**. With a dialog open verify `expect(within(dialog).getByRole("alert")).toBeVisible()` after a refused save and no parent commit. Dismiss and check opener focus. Check stock line activation, restricted deletion and invoice totals.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/relation-widgets.test.tsx' 'src/views/relation-summary-widget.test.tsx' 'src/views/relation-proposal.test.tsx')
```

- [ ] Use labeled comboboxes and independent selected tags. Surface destination_location_id errors on the actual input. Preserve 95% wizard width below 1200 and 75% above, dialog-local banner, focus return and unsaved-parent hints. Keep related-row navigation vs edit wizard, creation line, deletion permission and numeric recap alignment. Provide a keyboard and touch edit affordance when a relation previously required a double-click. Use its existing edit guard and handler. Preserve the relation wizard’s existing commit and dismiss semantics.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): apply field and grid contracts to relations"`.
