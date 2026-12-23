# EERP Launcher, records and access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Extend the pilot components to remaining record widgets, dashboards, entry and admin access.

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

- Failed counts.
- Tree expansion versus opening.
- Address errors.
- Unsaved attachments.
- Anonymous database manager.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 3 of 8.** Start from the reviewed result of 02-pilots.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Launcher and dashboards

**Files**

- Modify `core-front/apps/shell/app/app/Menu.tsx`, `core-front/apps/shell/app/app/page.tsx`, `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/catalog-renderer.tsx`
- Test `core-front/apps/shell/app/app/Menu.test.tsx`, `core-front/apps/shell/app/app/page.test.tsx`, `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/catalog-renderer.test.tsx`

**Interfaces** MenuTile, DashboardRenderer and catalog rows.

**Design** App shell, navigation and dashboards.

- [ ] Reproduce and pin **launcher and dashboards**. Search, reorder by pointer and keyboard using the same operation, reload and follow a tile. Simulate a failed count and confirm a warning instead of zero. Check catalog row actions never open a record.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' 'src/views/catalog-renderer.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'app/app/Menu.test.tsx' 'app/app/page.test.tsx')
```

- [ ] Use flat 56 px links with 20 px icons, 12 px gap and 200 px desktop minimum. Keep two mobile columns, permission filtering, search, stored order, first route, Settings and configured colors. Separate count from label and preserve unavailable counts.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align launcher and dashboards"`.

### Task 2: Tree hierarchy and rapid entry

**Files**

- Modify `core-front/packages/core-front/src/views/renderers.tsx`, `core-front/packages/core-front/src/views/quick-create.tsx`, `core-front/packages/core-front/src/views/kanban-renderer.tsx`
- Test `core-front/packages/core-front/src/views/renderers.test.tsx`, `core-front/packages/core-front/src/views/quick-create.test.tsx`, `core-front/packages/core-front/src/views/kanban-renderer.test.tsx`

**Interfaces** HierarchyTree and existing quick-create handlers.

**Design** Data tables and trees.

- [ ] Reproduce and pin **tree hierarchy and rapid entry**. Expand using arrows, select a child and collapse again. Verify empty-zone entry once for writers, never for readers or clicks on existing cards.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' 'src/views/quick-create.test.tsx' 'src/views/kanban-renderer.test.tsx')
```

- [ ] Align 16 px hierarchy levels and focused row with the list. Keep child order, expansion controls, selection and authorized empty-zone quick create independent. Provide a named keyboard trigger through the same gated callback where missing.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align tree hierarchy and rapid entry"`.

### Task 3: Address, maps and distance

**Files**

- Modify `core-front/packages/core-front/src/views/address-widget.tsx`, `core-front/packages/core-front/src/views/geo-map.tsx`, `core-front/packages/core-front/src/views/geo-widgets.tsx`, `core-front/packages/core-front/src/views/distance-widget.tsx`
- Test `core-front/packages/core-front/src/views/address-widget.test.tsx`, `core-front/packages/core-front/src/views/geo-widgets.test.tsx`, `core-front/packages/core-front/src/views/distance-widget.test.tsx`, `core-front/packages/core-front/src/views/geo-filter-inputs.test.tsx`

**Interfaces** Existing address, distance and Leaflet adapters.

**Design** Forms and validation.

- [ ] Reproduce and pin **address, maps and distance**. Test missing street, unchanged number/street assembly, disabled provider and keyboard equivalents to point selection. Confirm km versus miles and no extra geocoding call.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/address-widget.test.tsx' 'src/views/geo-widgets.test.tsx' 'src/views/distance-widget.test.tsx' 'src/views/geo-filter-inputs.test.tsx')
```

- [ ] Apply label, helper and invalid states to the address subfields. Link mapped errors to the correct focusable input. Keep attribution, location permission, units, provider results and existing coordinate controls. Contain map overflow.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align address, maps and distance"`.

### Task 4: Attachments and pictures

**Files**

- Modify `core-front/packages/core-front/src/views/picture-widgets.tsx`, `core-front/packages/core-front/src/views/file-widgets.tsx`, `core-front/packages/core-front/src/views/carousel-widget.tsx`, `core-front/packages/core-front/src/views/pdf-thumbnail.tsx`
- Test `core-front/packages/core-front/src/views/picture-widgets.test.tsx`, `core-front/packages/core-front/src/views/file-widgets.test.tsx`, `core-front/packages/core-front/src/views/carousel-widget.test.tsx`, `core-front/packages/core-front/src/views/pdf-thumbnail.test.tsx`

**Interfaces** Picture, file, carousel and preview controls.

**Design** Controls and keyboard.

- [ ] Reproduce and pin **attachments and pictures**. Use a long filename, missing image and rejected upload fixture. Confirm download targets, upload counts, focus after dismiss and no upload without a record.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/picture-widgets.test.tsx' 'src/views/file-widgets.test.tsx' 'src/views/carousel-widget.test.tsx' 'src/views/pdf-thumbnail.test.tsx')
```

- [ ] Apply shared named icon controls and touch targets. Preserve aspect ratio, company overrides, keyboard carousel access, pending uploads, file access gates and unsaved-parent hints. Keep PDF rendering independent.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align attachments and pictures"`.

### Task 5: Rich text and technical editors

**Files**

- Modify `core-front/packages/core-front/src/views/html-editor.tsx`, `core-front/packages/core-front/src/views/code-widget.tsx`, `core-front/packages/core-front/src/views/mindmap-widget.tsx`
- Test `core-front/packages/core-front/src/views/html-editor.test.tsx`, `core-front/packages/core-front/src/views/code-widget.test.tsx`, `core-front/packages/core-front/src/views/mindmap-widget.test.tsx`

**Interfaces** Existing Tiptap, code and mind-map widgets.

**Design** Typography, Controls and keyboard.

- [ ] Reproduce and pin **rich text and technical editors**. Paste formatted content, inspect a long file location and open a related node. Verify serialized content and keyboard order are unchanged.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/html-editor.test.tsx' 'src/views/code-widget.test.tsx' 'src/views/mindmap-widget.test.tsx')
```

- [ ] Keep content and syntax semantics. Limit monospace to code. Contain long source lines and canvases, give formatting actions names, focus and pressed state. Preserve read-only mode and label resolution.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align rich text and technical editors"`.

### Task 6: Data colors and tags

**Files**

- Modify `core-front/packages/core-front/src/views/color-tags.tsx`, `core-front/packages/core-front/src/views/pastel-widget.tsx`, `core-front/packages/core-front/src/views/zones.tsx`
- Test `core-front/packages/core-front/src/views/colortags-widget.test.tsx`, `core-front/packages/core-front/src/views/pastel-widget.test.tsx`, `core-front/packages/core-front/src/views/zones.test.tsx`, `core-front/packages/core-front/src/views/zone-palette.test.ts`

**Interfaces** Record tags, project zones and picker controls.

**Design** Colors, Status badges and workflow steps.

- [ ] Reproduce and pin **data colors and tags**. Select a custom color in each mode, reject unreadable zone text, clear a selection, and verify identical saved values and visible keyboard focus.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/colortags-widget.test.tsx' 'src/views/pastel-widget.test.tsx' 'src/views/zones.test.tsx' 'src/views/zone-palette.test.ts')
```

- [ ] Preserve ZONE_PALETTE, ZONE_TEXT, custom hex validation and saved values. Pair selected swatches with checks and labels. Keep categorical data separate from workflow colors.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align data colors and tags"`.

### Task 7: Chatter and record history

**Files**

- Modify `core-front/packages/core-front/src/views/chatter-panel.tsx`, `core-front/packages/core-front/src/views/report-chatter-entry.tsx`
- Test `core-front/packages/core-front/src/views/chatter-panel.test.tsx`, `core-front/packages/core-front/src/views/report-chatter-entry.test.tsx`, `core-front/packages/core-front/src/views/notebook-ops.test.tsx`

**Interfaces** Chatter feed, author metadata, composer and report links.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **chatter and record history**. At 1499/1500 check stacking and saved width. A composer shortcut posts once without invoking record Save. Check a failed message and a newly generated report.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/chatter-panel.test.tsx' 'src/views/report-chatter-entry.test.tsx' 'src/views/notebook-ops.test.tsx')
```

- [ ] Flatten feed entries, replace whole-entry opacity with secondary text, keep reports and attachment actions distinct. Preserve resize, pinned state, pending posts and shortcut ownership. Retain all timeout effects.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align chatter and record history"`.

### Task 8: ERP access and consent

**Files**

- Modify `core-front/apps/shell/app/app/login/LoginScreen.tsx`, `core-front/apps/shell/app/app/login/page.tsx`, `core-front/apps/shell/app/app/force-password-change/PasswordChangeForm.tsx`, `core-front/apps/shell/app/app/oauth/authorize/page.tsx`, `core-front/apps/shell/src/components/OAuthConsent.tsx`, `core-front/packages/core-front/src/views/password-policy.tsx`, `core-front/apps/shell/app/app/force-password-change/page.tsx`
- Test `core-front/apps/shell/app/app/login/page.test.tsx`, `core-front/apps/shell/app/app/force-password-change/PasswordChangeForm.test.tsx`, `core-front/apps/shell/app/app/oauth/authorize/page.test.tsx`, `core-front/apps/shell/src/components/OAuthConsent.test.tsx`, `core-front/packages/core-front/src/views/password-policy.test.tsx`

**Interfaces** Existing login screen, password policy and OAuth consent.

**Design** App shell, navigation and dashboards.

- [ ] Reproduce and pin **erp access and consent**. Exercise mock failure, password reveal, long provider labels and consent denial. Verify consent host, scope and callback unchanged. Check public login remains separate.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/password-policy.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'app/app/login/page.test.tsx' 'app/app/force-password-change/PasswordChangeForm.test.tsx' 'app/app/oauth/authorize/page.test.tsx' 'src/components/OAuthConsent.test.tsx')
```

- [ ] Apply a single 440 px maximum surface, persistent labels, provider actions, policy feedback, visible scopes and keyboard focus. Preserve native autocomplete, return parameters, disabled state and error handling.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align erp access and consent"`.

### Task 9: Database administration and legal notice

**Files**

- Modify `core-front/apps/shell/app/database/management/page.tsx`, `core-front/apps/shell/app/app/legal-notice/page.tsx`
- Test `core-front/apps/shell/app/database/management/page.test.tsx`, `core-front/apps/shell/src/website/LegalNoticeView.test.tsx`

**Interfaces** Standalone manager and internal wrapper only.

**Design** App shell, Drawers, dialogs and feedback.

- [ ] Reproduce and pin **database administration and legal notice**. Run mocked 401, preparing and failed states. Inspect the blank key form only on a real server. Never submit live credentials or invoke an administration action. Compare public legal notice before and after.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/database/management/page.test.tsx' 'src/website/LegalNoticeView.test.tsx')
```

- [ ] Keep the manager outside authenticated chrome. Apply local scroll to tables, named progress, explicit active/failed states and separated destructive actions. Use the internal wrapper for legal typography without editing the shared legal body.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align database administration and legal notice"`.
