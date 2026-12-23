# EERP Settings, App Store and editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Cover settings, administrative operations and editor chrome while isolating public content.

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

- Custom color reset.
- Denied role edit.
- Purge timer.
- Published fields.
- Preview isolation.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 4 of 8.** Start from the reviewed result of 03-records.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Settings navigation and accounts

**Files**

- Modify `core-front/apps/shell/app/app/settings/SettingsHub.tsx`, `core-front/apps/shell/app/app/settings/page.tsx`, `core-front/apps/shell/app/app/settings/account/page.tsx`, `core-front/apps/shell/src/components/AccountSettings.tsx`, `core-front/apps/shell/src/components/AuthorizedApps.tsx`, `core-front/apps/shell/src/components/EventFeedSettings.tsx`, `core-front/apps/shell/src/components/FormatSettings.tsx`
- Test `core-front/apps/shell/app/app/settings/SettingsHub.test.tsx`, `core-front/apps/shell/src/components/AccountSettings.test.tsx`, `core-front/apps/shell/src/components/AuthorizedApps.test.tsx`, `core-front/apps/shell/src/components/EventFeedSettings.test.tsx`, `core-front/apps/shell/src/components/FormatSettings.test.tsx`

**Interfaces** SETTINGS_SECTIONS, user preferences and account controls.

**Design** App shell, navigation and dashboards.

- [ ] Reproduce and pin **settings navigation and accounts**. Check unavailable version, hidden sections, long language label and keyboard traversal. Mock feed creation and revocation without capturing a token.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/settings/SettingsHub.test.tsx' 'src/components/AccountSettings.test.tsx' 'src/components/AuthorizedApps.test.tsx' 'src/components/EventFeedSettings.test.tsx' 'src/components/FormatSettings.test.tsx')
```

- [ ] Use flat settings links, wrapping versions, one 720 px column for short groups, consistent accordion focus and action alignment. Preserve preference scope, token visibility, revocation permissions and locale preview.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align settings navigation and accounts"`.

### Task 2: Appearance and integrations

**Files**

- Modify `core-front/apps/shell/app/app/settings/appearance/page.tsx`, `core-front/apps/shell/app/app/settings/appearance/page-formats/[id]/page.tsx`, `core-front/apps/shell/src/components/AppearanceSettings.tsx`, `core-front/apps/shell/src/components/ReportsGlobalSettings.tsx`, `core-front/apps/shell/src/components/OSMConnectorSettings.tsx`, `core-front/apps/shell/src/components/StripeConnectorSettings.tsx`, `core-front/apps/shell/src/components/TaxSettings.tsx`, `core-front/apps/shell/src/components/UnitSettings.tsx`
- Test `core-front/apps/shell/src/components/AppearanceSettings.test.tsx`, `core-front/apps/shell/src/components/ReportsGlobalSettings.test.tsx`, `core-front/apps/shell/src/components/OSMConnectorSettings.test.tsx`, `core-front/apps/shell/src/components/StripeConnectorSettings.test.tsx`, `core-front/apps/shell/src/components/TaxSettings.test.tsx`, `core-front/apps/shell/src/components/UnitSettings.test.tsx`

**Interfaces** AppearanceSettings and its child panels.

**Design** Colors, Forms and validation.

- [ ] Reproduce and pin **appearance and integrations With #abcdef check that the stored value remains unchanged while the light action renders #00665E.**. Edit a short invalid hex, a low-contrast hex and a safe custom color. Reload, reset and compare stored versus effective colors. Confirm connector keys remain absent from markup.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/components/AppearanceSettings.test.tsx' 'src/components/ReportsGlobalSettings.test.tsx' 'src/components/OSMConnectorSettings.test.tsx' 'src/components/StripeConnectorSettings.test.tsx' 'src/components/TaxSettings.test.tsx' 'src/components/UnitSettings.test.tsx')
```

- [ ] Keep existing editable slots, live preview, reset, theme and performance toggles. Align labels, help, accordion spacing and pending controls. Preserve optional panels, write-only secrets and page-format links.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align appearance and integrations"`.

### Task 3: Identity and company settings

**Files**

- Modify `core-front/apps/shell/app/app/settings/authentication/AuthSettingsForm.tsx`, `core-front/apps/shell/app/app/settings/authentication/PasswordPolicyForm.tsx`, `core-front/apps/shell/src/components/AccountsSettings.tsx`, `core-front/apps/shell/src/components/UsersSettingsButton.tsx`, `core-front/apps/shell/app/app/settings/company/page.tsx`, `core-front/apps/shell/app/app/settings/company/[id]/page.tsx`, `core-front/apps/shell/app/app/settings/users/page.tsx`, `core-front/apps/shell/app/app/settings/users/accounts/page.tsx`, `core-front/apps/shell/app/app/settings/users/accounts/[id]/page.tsx`, `core-front/apps/shell/app/app/settings/authentication/page.tsx`
- Test `core-front/apps/shell/app/app/settings/authentication/AuthSettingsForm.test.tsx`, `core-front/apps/shell/app/app/settings/authentication/PasswordPolicyForm.test.tsx`, `core-front/apps/shell/src/components/AccountsSettings.test.tsx`, `core-front/packages/core-front/src/views/renderers.test.tsx`

**Interfaces** Authentication and identity settings wrappers.

**Design** Forms and validation.

- [ ] Reproduce and pin **identity and company settings**. Test invalid policy, disabled provider and a company change with mocked actions. Check long translated hints, keyboard errors and no hidden permissions exposed.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/renderers.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'app/app/settings/authentication/AuthSettingsForm.test.tsx' 'app/app/settings/authentication/PasswordPolicyForm.test.tsx' 'src/components/AccountsSettings.test.tsx')
```

- [ ] Use the shared settings column for short forms and full-width engine surfaces for record lists. Remove redundant shell gutters. Align policy and provider assistance. Maintain permission filtering and account/company routes. Confirm /app/settings/users/accounts/:id and /app/settings/company/:id inherit record sizing.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align identity and company settings"`.

### Task 4: Roles and rights

**Files**

- Modify `core-front/apps/shell/app/app/settings/users/rights/page.tsx`, `core-front/apps/shell/app/app/settings/users/roles/page.tsx`, `core-front/apps/shell/app/app/settings/users/roles/[id]/page.tsx`, `core-front/apps/shell/app/app/settings/users/roles/rights/[id]/page.tsx`
- Test `core-front/apps/shell/src/components/SettingsUsersRegistryInit.test.tsx`, `core-front/packages/core-front/src/views/relation-widgets.test.tsx`, `core-front/packages/core-front/src/views/renderers.test.tsx`

**Interfaces** Role and rights wrappers around registered engine views.

**Design** Data tables and trees, Forms and validation.

- [ ] Reproduce and pin **roles and rights**. Check one role with multiple modules, one denied edit and a narrow multi-create wizard. Preserve selected IDs across navigation and show no write control to a reader.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/relation-widgets.test.tsx' 'src/views/renderers.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'src/components/SettingsUsersRegistryInit.test.tsx')
```

- [ ] Keep registered settings descriptors intact. Remove duplicate gutters and local maximums on wide tables. Keep checkbox scope, grouped role picker and disabled rules consistent with embedded relations.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align roles and rights"`.

### Task 5: Module and view preferences

**Files**

- Modify `core-front/apps/shell/app/app/settings/apps/page.tsx`, `core-front/apps/shell/app/app/settings/apps/[module]/page.tsx`, `core-front/apps/shell/src/components/AppsList.tsx`, `core-front/apps/shell/src/components/ViewsSettings.tsx`, `core-front/apps/shell/src/components/StatusBarSettings.tsx`, `core-front/apps/shell/src/components/ChatterSettings.tsx`, `core-front/apps/shell/src/components/PictureSizeSettings.tsx`
- Test `core-front/apps/shell/app/app/settings/apps/[module]/page.test.tsx`, `core-front/apps/shell/src/components/AppsList.test.tsx`, `core-front/apps/shell/src/components/ViewsSettings.test.tsx`, `core-front/apps/shell/src/components/StatusBarSettings.test.tsx`, `core-front/apps/shell/src/components/ChatterSettings.test.tsx`, `core-front/apps/shell/src/components/PictureSizeSettings.test.tsx`

**Interfaces** Installed modules, view preferences and per-entity overrides.

**Design** Forms and validation.

- [ ] Reproduce and pin **module and view preferences**. Change and reset a status subset, inherited picture size and a mode mapping with fixtures. Verify the default state and the actual rendered list respect the same values.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/settings/apps/[module]/page.test.tsx' 'src/components/AppsList.test.tsx' 'src/components/ViewsSettings.test.tsx' 'src/components/StatusBarSettings.test.tsx' 'src/components/ChatterSettings.test.tsx' 'src/components/PictureSizeSettings.test.tsx')
```

- [ ] Group settings by existing entity, retain long labels, inheritance indicators, visible selected columns and scrollable field matrices. Keep the existing override payloads and available choices.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align module and view preferences"`.

### Task 6: Operational settings

**Files**

- Modify `core-front/apps/shell/src/components/EventSettings.tsx`, `core-front/apps/shell/src/components/PropertyManagementSettings.tsx`, `core-front/apps/shell/src/components/WarehouseSettings.tsx`, `core-front/apps/shell/src/components/CronLimitsSettings.tsx`, `core-front/apps/shell/src/components/FaviconSettings.tsx`, `core-front/apps/shell/app/app/settings/email-templates/EmailTemplatesForm.tsx`, `core-front/apps/shell/app/app/settings/email-templates/page.tsx`, `core-front/apps/shell/app/app/settings/translations/page.tsx`, `core-front/apps/shell/src/components/TranslationSettings.tsx`
- Test `core-front/apps/shell/src/components/EventSettings.test.tsx`, `core-front/apps/shell/src/components/PropertyManagementSettings.test.tsx`, `core-front/apps/shell/src/components/WarehouseSettings.test.tsx`, `core-front/apps/shell/src/components/CronLimitsSettings.test.tsx`, `core-front/apps/shell/src/components/AppearanceSettings.test.tsx`, `core-front/apps/shell/app/app/settings/email-templates/EmailTemplatesForm.test.tsx`, `core-front/apps/shell/src/components/TranslationSettings.test.tsx`

**Interfaces** Module-specific settings panels and localized editors.

**Design** Forms and validation.

- [ ] Reproduce and pin **operational settings Check the favicon uploader only in a mocked tenant or as a read-only user. Its coverage here is a visual check.**. Verify zero and blank values, long translated text, a failed fixture save and a successful retry. Compare emitted units, reminder values and template content.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/components/EventSettings.test.tsx' 'src/components/PropertyManagementSettings.test.tsx' 'src/components/WarehouseSettings.test.tsx' 'src/components/CronLimitsSettings.test.tsx' 'src/components/AppearanceSettings.test.tsx' 'app/app/settings/email-templates/EmailTemplatesForm.test.tsx' 'src/components/TranslationSettings.test.tsx')
```

- [ ] Use shared fields and validation groups. Keep numeric units, inherited settings, image state, template text and translation coverage visible. Retain all existing switches and guards.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align operational settings"`.

### Task 7: Developer tools and backups

**Files**

- Modify `core-front/apps/shell/app/app/settings/developer/page.tsx`, `core-front/apps/shell/src/components/DeveloperSettings.tsx`, `core-front/apps/shell/src/components/BackupSettings.tsx`, `core-front/apps/shell/src/components/CacheStats.tsx`, `core-front/apps/shell/src/components/ModulePurgeSettings.tsx`
- Test `core-front/apps/shell/src/components/DeveloperSettings.test.tsx`, `core-front/apps/shell/src/components/BackupSettings.test.tsx`, `core-front/apps/shell/src/components/CacheStats.test.tsx`, `core-front/apps/shell/src/components/ModulePurgeSettings.test.tsx`

**Interfaces** Developer settings tables and guarded operations.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **developer tools and backups**. Mock Redis unavailable, no backup directory and pending purge. Check cancellation and expiry remain distinct. Do not execute real backup, purge or restore.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/components/DeveloperSettings.test.tsx' 'src/components/BackupSettings.test.tsx' 'src/components/CacheStats.test.tsx' 'src/components/ModulePurgeSettings.test.tsx')
```

- [ ] Contain long paths, use aligned figures, explicit disabled and pending states, labeled destructive actions and scoped messages. Retain polling, countdowns and existing confirmations.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align developer tools and backups"`.

### Task 8: App Store

**Files**

- Modify `core-front/apps/shell/app/app/appstore/page.tsx`, `core-front/apps/shell/app/app/appstore/AppStoreCatalog.tsx`, `core-front/apps/shell/app/app/appstore/[id]/page.tsx`, `core-front/apps/shell/app/app/appstore/[id]/ActivateButton.tsx`, `core-front/apps/shell/app/app/appstore/[id]/ReloadButton.tsx`, `core-front/apps/shell/app/app/appstore/[id]/DeleteDataButton.tsx`, `core-front/apps/shell/app/app/appstore/[id]/LogsButton.tsx`
- Test `core-front/apps/shell/app/app/appstore/page.test.tsx`, `core-front/apps/shell/app/app/appstore/AppStoreCatalog.test.tsx`, `core-front/apps/shell/app/app/appstore/[id]/ActivateButton.test.tsx`, `core-front/apps/shell/app/app/appstore/[id]/ReloadButton.test.tsx`, `core-front/apps/shell/app/app/appstore/[id]/DeleteDataButton.test.tsx`, `core-front/apps/shell/app/app/appstore/[id]/LogsButton.test.tsx`

**Interfaces** App Store catalog, details and logs.

**Design** App shell, Drawers, dialogs and feedback.

- [ ] Reproduce and pin **app store**. Mock unavailable module, failure in logs and denied deletion. Confirm actions do not navigate or bypass confirmation. Never change live module state.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/appstore/page.test.tsx' 'app/app/appstore/AppStoreCatalog.test.tsx' 'app/app/appstore/[id]/ActivateButton.test.tsx' 'app/app/appstore/[id]/ReloadButton.test.tsx' 'app/app/appstore/[id]/DeleteDataButton.test.tsx' 'app/app/appstore/[id]/LogsButton.test.tsx')
```

- [ ] Use flat catalog rows and shared status typography. Keep navigation separate from activation, reload and delete. Make logs selectable, scrollable and accessible within the existing dialog scope.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align app store"`.

### Task 9: Website administration

**Files**

- Modify `core-front/apps/shell/src/components/WebsiteHub.tsx`, `core-front/apps/shell/app/app/settings/website/page.tsx`, `core-front/apps/shell/app/app/settings/website/legal/LegalForm.tsx`, `core-front/apps/shell/app/app/settings/website/localization/LocalizationForm.tsx`, `core-front/apps/shell/app/app/settings/website/robots-txt/RobotsTxtForm.tsx`, `core-front/apps/shell/app/app/settings/website/routing/RoutingForm.tsx`, `core-front/apps/shell/app/app/settings/website/security-txt/SecurityTxtForm.tsx`, `core-front/apps/shell/app/app/settings/website/legal/page.tsx`, `core-front/apps/shell/app/app/settings/website/localization/page.tsx`, `core-front/apps/shell/app/app/settings/website/robots-txt/page.tsx`, `core-front/apps/shell/app/app/settings/website/routing/page.tsx`, `core-front/apps/shell/app/app/settings/website/security-txt/page.tsx`
- Test `core-front/apps/shell/app/app/settings/website/legal/LegalForm.test.tsx`, `core-front/apps/shell/app/app/settings/website/localization/LocalizationForm.test.tsx`, `core-front/apps/shell/app/app/settings/website/robots-txt/RobotsTxtForm.test.tsx`, `core-front/apps/shell/app/app/settings/website/routing/RoutingForm.test.tsx`, `core-front/apps/shell/app/app/settings/website/security-txt/SecurityTxtForm.test.tsx`

**Interfaces** Internal website settings and their page wrappers.

**Design** Forms and validation.

- [ ] Reproduce and pin **website administration**. Check multiline text, long host and locale labels, rejected route and keyboard correction. No edits to public website rendering.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/settings/website/legal/LegalForm.test.tsx' 'app/app/settings/website/localization/LocalizationForm.test.tsx' 'app/app/settings/website/robots-txt/RobotsTxtForm.test.tsx' 'app/app/settings/website/routing/RoutingForm.test.tsx' 'app/app/settings/website/security-txt/SecurityTxtForm.test.tsx')
```

- [ ] Apply settings link rhythm, 720 px form measure, long-text fields and visible validation. Preserve route checks, defaults, localized values and exact text content.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align website administration"`.

### Task 10: Publishing, outbox and visitor tables

**Files**

- Modify `core-front/apps/shell/app/app/settings/website/published/PublishedDataForm.tsx`, `core-front/apps/shell/app/app/settings/website/users/WebsiteUsersTable.tsx`, `core-front/apps/shell/app/app/settings/website/outbox/OutboxTable.tsx`, `core-front/apps/shell/app/app/settings/website/published/page.tsx`, `core-front/apps/shell/app/app/settings/website/users/page.tsx`, `core-front/apps/shell/app/app/settings/website/outbox/page.tsx`
- Test `core-front/apps/shell/app/app/settings/website/settings-tables.test.tsx`

**Interfaces** Existing website administration tables.

**Design** Data tables and trees.

- [ ] Reproduce and pin **publishing, outbox and visitor tables**. Check empty published fields, long email, denied update and retry failure in mocks. Confirm no public field list or real email is changed.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/settings/website/settings-tables.test.tsx')
```

- [ ] Use the shared table states, local scrolling, visible checkboxes and scoped feedback. Keep field publication gates, recipient visibility, retry eligibility and restrictions unchanged.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align publishing, outbox and visitor tables"`.

### Task 11: Page editor shell

**Files**

- Modify `core-front/apps/shell/app/app/website/pages/[id]/design/page.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/PageEditor.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/BlockPalette.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/Inspector.tsx`
- Test `core-front/apps/shell/app/app/website/pages/[id]/design/PageEditor.test.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/BlockPalette.test.tsx`, `core-front/apps/shell/src/website/site-components.test.tsx`

**Interfaces** PageEditor chrome surrounds a separate SiteTheme preview.

**Design** App shell, Specialized workspaces.

- [ ] Reproduce and pin **page editor shell**. Select, move and undo a block in an isolated draft. Compare desktop and phone preview before and after toggling the ERP mode, including a public form banner.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/website/pages/[id]/design/PageEditor.test.tsx' 'app/app/website/pages/[id]/design/BlockPalette.test.tsx' 'src/website/site-components.test.tsx')
```

- [ ] Align panels below the 48 px bar. Reflow the inspector when space runs out. Keep the editor canvas, saved coordinates, drag/drop, responsive previews and editing controls independent. Keep focus after selecting a block.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align page editor shell"`.

### Task 12: Editor controls and pickers

**Files**

- Modify `core-front/apps/shell/app/app/website/pages/[id]/design/BlockSettings.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/FieldDisplaySettings.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/FormSettings.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/SearchSettings.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/LinkPicker.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/RecordPicker.tsx`
- Test `core-front/apps/shell/app/app/website/pages/[id]/design/FieldDisplaySettings.test.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/FormSettings.test.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/SearchSettings.test.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/LinkPicker.test.tsx`, `core-front/apps/shell/app/app/website/pages/[id]/design/RecordPicker.test.tsx`

**Interfaces** Existing inspector forms and modal pickers.

**Design** Forms and validation, Drawers, dialogs and feedback.

- [ ] Reproduce and pin **editor controls and pickers**. Try a rejected link and unavailable field. Verify selected record, saved field display settings and cancel-without-save using existing fixtures.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/website/pages/[id]/design/FieldDisplaySettings.test.tsx' 'app/app/website/pages/[id]/design/FormSettings.test.tsx' 'app/app/website/pages/[id]/design/SearchSettings.test.tsx' 'app/app/website/pages/[id]/design/LinkPicker.test.tsx' 'app/app/website/pages/[id]/design/RecordPicker.test.tsx')
```

- [ ] Use consistent label and group spacing, local errors, keyboard picker navigation and return focus. Preserve field choices, validation, safe links and publication checks.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align editor controls and pickers"`.

### Task 13: Website workflow map

**Files**

- Modify `core-front/apps/shell/app/app/website/workflows/page.tsx`, `core-front/apps/shell/app/app/website/workflows/WorkflowMap.tsx`, `core-front/apps/shell/app/app/website/workflows/WorkflowDialogs.tsx`
- Test `core-front/apps/shell/app/app/website/workflows/WorkflowMap.test.tsx`, `core-front/apps/shell/app/app/website/workflows/WorkflowDialogs.test.tsx`

**Interfaces** LazyWorkflowMap remains lazy. Preserve node and edge semantics.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **website workflow map**. Verify a long node label, keyboard selection, dialog return and measured nodes after resize. Compare unchanged workflow edges and target URLs.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'app/app/website/workflows/WorkflowMap.test.tsx' 'app/app/website/workflows/WorkflowDialogs.test.tsx')
```

- [ ] Style labels, focused nodes, toolbar, legend and local dialogs. Keep measured positioning, pan, zoom and current selected-page behavior, using shape or text alongside color.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align website workflow map"`.
