# EERP Teams and Office Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Migrate collaborative workspaces and EERP-owned editor controls.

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

- Compact drawer.
- Reconnect duplication.
- Guest permissions.
- Shared link download.
- Office host boundary.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 7 of 8.** Start from the reviewed result of 06-projects.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Teams workspace and navigation

**Files**

- Modify `core-front/apps/shell/src/teams/TeamsDashboard.tsx`, `core-front/apps/shell/src/teams/TeamsShell.tsx`, `core-front/apps/shell/src/teams/TeamsWorkspace.tsx`, `core-front/apps/shell/src/teams/Sidebar.tsx`, `core-front/apps/shell/src/teams/CreateTeamDialog.tsx`, `core-front/apps/shell/app/app/teams/layout.tsx`
- Test `core-front/apps/shell/src/teams/TeamsDashboard.test.tsx`, `core-front/apps/shell/src/teams/TeamsShell.test.tsx`, `core-front/apps/shell/src/teams/TeamsWorkspace.test.tsx`, `core-front/apps/shell/src/teams/Sidebar.test.tsx`, `core-front/apps/shell/app/app/teams/pages.test.tsx`

**Interfaces** TeamsShell routes and TeamsWorkspace viewport.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **teams workspace and navigation**. At 599/600 and 1199/1200 test drawer focus return, channel switching, last-team context and unread count. Capture 390/768/1280/1536 in both modes and French 390/1280.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/teams/TeamsDashboard.test.tsx' 'src/teams/TeamsShell.test.tsx' 'src/teams/TeamsWorkspace.test.tsx' 'src/teams/Sidebar.test.tsx' 'app/app/teams/pages.test.tsx')
```

- [ ] Keep 260 px sidebar and full-height pane below 48 px bar. Switch to temporary drawer below 600. Use readable current, unread and presence indicators. Preserve last team, direct links, channel context, permission gates and reconnect behavior. Inspect every app/app/teams/**/page.tsx entry, including direct, shared, links and both To do list scopes. Wrappers keep route checks and data flow.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align teams workspace and navigation"`.

### Task 2: Conversations and composer

**Files**

- Modify `core-front/apps/shell/src/teams/ChatPane.tsx`, `core-front/apps/shell/src/teams/Composer.tsx`, `core-front/apps/shell/src/teams/Markdown.tsx`, `core-front/apps/shell/src/teams/ImageAttachments.tsx`
- Test `core-front/apps/shell/src/teams/ChatPane.test.tsx`, `core-front/apps/shell/src/teams/Composer.test.tsx`, `core-front/apps/shell/src/teams/Markdown.test.tsx`, `core-front/apps/shell/src/teams/ImageAttachments.test.tsx`, `core-front/apps/shell/src/components/SaveShortcut.test.tsx`

**Interfaces** Chat history, formatting and attachment viewer.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **conversations and composer**. Navigate a mention suggestion, type a multiline message and submit once with a mock. Confirm no outer Save, no duplicate render after reconnect, and focus restored after image dismissal.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/teams/ChatPane.test.tsx' 'src/teams/Composer.test.tsx' 'src/teams/Markdown.test.tsx' 'src/teams/ImageAttachments.test.tsx' 'src/components/SaveShortcut.test.tsx')
```

- [ ] Use 16/24 reading text, quiet timestamps, named actions and contained long code or URLs. Preserve ordering, scroll anchoring, mentions, attachments, safe rendering and composer shortcut priority.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align conversations and composer"`.

### Task 3: Teams files and shared links

**Files**

- Modify `core-front/apps/shell/src/teams/FilesPane.tsx`, `core-front/apps/shell/src/teams/SharedPane.tsx`, `core-front/apps/shell/src/teams/FolderMenu.tsx`, `core-front/apps/shell/src/teams/FolderPanel.tsx`, `core-front/apps/shell/src/teams/FolderPicker.tsx`, `core-front/apps/shell/src/teams/FileIcon.tsx`, `core-front/apps/shell/src/teams/LinkDownload.tsx`
- Test `core-front/apps/shell/src/teams/FilesPane.test.tsx`, `core-front/apps/shell/src/teams/SharedPane.test.tsx`, `core-front/apps/shell/src/teams/FolderMenu.test.tsx`, `core-front/apps/shell/src/teams/FolderPanel.test.tsx`, `core-front/apps/shell/src/teams/LinkDownload.test.tsx`

**Interfaces** File listing, picker, context menu and download state.

**Design** Data tables and trees.

- [ ] Reproduce and pin **teams files and shared links**. Use a long name, guest and owner fixtures, a disabled attachment service and a mocked expiring link. Verify role-specific commands, one download and no additional folder fetch on theme switch.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/teams/FilesPane.test.tsx' 'src/teams/SharedPane.test.tsx' 'src/teams/FolderMenu.test.tsx' 'src/teams/FolderPanel.test.tsx' 'src/teams/LinkDownload.test.tsx')
```

- [ ] Use local scrolling, accessible file type and full-name access. Preserve folder breadcrumbs, permission differences, temporary URL handling, selection and picker focus. Keep automatic downloads one-shot.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align teams files and shared links"`.

### Task 4: Teams permissions and tasks

**Files**

- Modify `core-front/apps/shell/src/teams/AccessDialog.tsx`, `core-front/apps/shell/src/teams/ShareDialog.tsx`, `core-front/apps/shell/src/teams/MembersDialog.tsx`, `core-front/apps/shell/src/teams/GroupsDialog.tsx`, `core-front/apps/shell/src/teams/TodoPane.tsx`
- Test `core-front/apps/shell/src/teams/AccessDialog.test.tsx`, `core-front/apps/shell/src/teams/ShareDialog.test.tsx`, `core-front/apps/shell/src/teams/MembersDialog.test.tsx`, `core-front/apps/shell/src/teams/GroupsDialog.test.tsx`, `core-front/apps/shell/src/teams/TodoPane.test.tsx`

**Interfaces** Team membership, sharing and lists.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **teams permissions and tasks**. Cancel and reopen a share, compare preselected IDs, test denied edits, check personal versus team list routes and overdue completion without relying on color.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/teams/AccessDialog.test.tsx' 'src/teams/ShareDialog.test.tsx' 'src/teams/MembersDialog.test.tsx' 'src/teams/GroupsDialog.test.tsx' 'src/teams/TodoPane.test.tsx')
```

- [ ] Group searchable choices with named checkboxes, localized count, selected states and dialog-local errors. Use text for overdue versus completed tasks. Keep role, group and personal/team distinctions.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align teams permissions and tasks"`.

### Task 5: Office and diagram integration

**Files**

- Modify `core-front/packages/core-front/src/views/office-file.tsx`, `core-front/packages/core-front/src/views/office-diagrams/picker.tsx`, `core-front/packages/core-front/src/views/office-diagrams/preview.tsx`, `core-front/packages/core-front/src/views/auto-hide-bar.tsx`
- Test `core-front/packages/core-front/src/views/office-file.test.tsx`, `core-front/packages/core-front/src/views/office-header.test.tsx`, `core-front/packages/core-front/src/views/office-diagrams/preview.test.tsx`, `core-front/packages/core-front/src/views/office-diagrams/bridge.test.ts`

**Interfaces** EERP-owned reader, toolbar and picker only.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **office and diagram integration**. Verify unpinned reveal by keyboard, restored focus on close and unchanged selected diagram payload. Check reader download and editor session with fixtures.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/office-file.test.tsx' 'src/views/office-header.test.tsx' 'src/views/office-diagrams/preview.test.tsx' 'src/views/office-diagrams/bridge.test.ts')
```

- [ ] Keep the embedded Office document and report content independent. Apply named controls and keyboard access to auto-hidden headers. Maintain pinned behavior, preview, permission guards, focus containment and full-screen exit.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align office and diagram integration"`.

### Task 6: Standalone diagram launcher

**Files**

- Modify `infra/euro-office/plugins/erp-diagrams/index.html`
- Test `core-front/packages/core-front/src/views/office-diagrams/bridge.test.ts`

**Interfaces** Only the existing static style block in the EERP-owned launcher.

**Design** Controls and keyboard.

- [ ] Reproduce and pin **standalone diagram launcher**. Preview both schemes with the existing plugin test host or static markup with scripts inert. Check visible status, 2 px focus, long French message and Cancel target. Verify only CSS changed.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/office-diagrams/bridge.test.ts')
```

- [ ] Use paired canvas, ink, outline and focus variables local to this independent document. Use prefers-color-scheme, system font, 16 px inset and 44 px Cancel target. Never alter script, IDs, origin checks, SDK, vendor files or external editor.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align standalone diagram launcher"`.
