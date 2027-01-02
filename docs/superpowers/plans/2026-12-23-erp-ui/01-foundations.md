# EERP Shared foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Map the paired roles, preferences, layout and interaction defaults once.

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

- Historical defaults and one-key edits.
- Dark hydration and unsafe pairs.
- Disabled versus read-only.
- Teams inset compensation.
- Public banner and print isolation.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 1 of 8.** Begin after the setup and baseline in the controller guide. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Paired roles and type

**Files**

- Modify `core-front/packages/core-front/src/views/tokens.ts`
- Test `core-front/packages/core-front/src/views/tokens.test.ts`, `core-front/packages/core-front/src/views/theme.test.ts`

**Interfaces** Add `erpColors` keyed by light and dark, `ErpColors = Record<keyof typeof erpColors.light, string>` and keep the public `typeScale`, `radius`, `fontFamily`, `tabularNums` exports. Exports in views/index.ts already include tokens.ts.

**Design** Colors, Typography, Shapes.

- [ ] Reproduce and pin **paired roles mirror the contract**. `expect(Object.keys(erpColors.dark).sort()).toEqual(Object.keys(erpColors.light).sort())`, `expect(radius.md).toBe(6)`, `expect(typeScale.h1.fontSize).toBe("1.5rem")`. Check all 56 values against YAML.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/tokens.test.ts' 'src/views/theme.test.ts')
```

- [ ] Transcribe both 28-role maps verbatim, retaining hyphenated keys. Map system-ui, h1 through h3, body, helper and label metrics. Preserve existing MUI variant names for consumers. Set sm/md/lg to 4/6/8 and pill to 9999. Keep legacy ramps available. Defer changing the stored defaults to the next task. Keep the historical neutral ramp exported for compatibility. Use the existing h4 page-title slot at the h1 scale when it renders a page heading. Keep semantic heading levels explicit at callers.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): add paired ERP roles and typography"`.

### Task 2: Upgrade historical defaults without erasing choices

**Files**

- Modify `core-front/packages/core-front/src/views/palette.ts`, `core-front/packages/core-front/src/views/ui-store.ts`, `core-front/packages/core-front/src/views/tokens.ts`, `core-front/apps/shell/src/lib/theme-cookie.ts`
- Test `core-front/packages/core-front/src/views/ui-store.test.ts`, `core-front/packages/core-front/src/views/theme.test.ts`, `core-front/packages/core-front/src/views/tokens.test.ts`, `core-front/apps/shell/src/lib/theme-cookie.test.ts`

**Interfaces** Export `normalizePalette(input?: Partial<ThemePalette>): ThemePalette` from palette.ts via the existing barrel. Keep `parseThemeCookie`, `isHexColor` and the Zustand v1 schema.

**Design** Colors, Customization.

- [ ] Reproduce and pin **one edited color survives both upgrades**. For both complete lowercase historical palettes assert `expect(normalizePalette(old)).toEqual(DEFAULT_PALETTE)`. Change just goBlue to #123456 and assert `expect(normalizePalette(custom)).toEqual(custom)`. Exercise store rehydration, cookie round-trip, missing keys, bad mode, malformed hex, reset and untouched view preferences.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/ui-store.test.ts' 'src/views/theme.test.ts' 'src/views/tokens.test.ts' &&
  pnpm --filter @eerp/shell exec vitest run 'src/lib/theme-cookie.test.ts')
```

- [ ] Keep LEGACY_DEFAULT_PALETTE and retain the former indigo palette as a second historical constant. Compare all five original keys case-insensitively before filling gaps. Share the helper between store merge and validated cookie reads. Reject invalid cookies before normalization. Set defaults deepOcean #202622, goBlue #00665E, softWhite #F5F4F0, steelGrey #505852, successGreen #206334 from light roles. Align status.success. Avoid a tokens/palette import cycle. At this step keep the existing theme mapping compatible until the next task. Verify all five defaults are sourced once.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): preserve stored colors across both legacy defaults"`.

### Task 3: Resolve theme and contrast consistently

**Files**

- Modify `core-front/packages/core-front/src/views/theme.ts`, `core-front/apps/shell/src/components/AppThemeProvider.tsx`
- Test `core-front/packages/core-front/src/views/theme.test.ts`, `core-front/apps/shell/src/components/AppThemeProvider.test.tsx`, `core-front/apps/shell/src/components/AppearanceSettings.test.tsx`

**Interfaces** Keep `buildAppTheme(editedPalette?: ThemePalette, mode?: ThemeMode): Theme`. Type an optional `theme.erp` for resolved `ErpColors` in theme.ts using MUI theme augmentation. Plain themes have no ERP marker. Export the augmentation in the built declarations and consume from @eerp/core-front without deep imports.

**Design** Colors, Contrast budget.

- [ ] Reproduce and pin **unsafe primary falls back only in the rendered pair**. `expect(buildAppTheme({...DEFAULT_PALETTE,goBlue:"#abcdef"}).palette.primary.main).toBe("#00665E")` and `expect(buildAppTheme(undefined,"dark").palette.background.paper).toBe("#222624")`. Test SSR and hydration, malformed edits, and 45 pairs per mode from DESIGN.md including all 3 filled states with 4.5 text and 3 controls.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/theme.test.ts' &&
  pnpm --filter @eerp/shell exec vitest run 'src/components/AppThemeProvider.test.tsx' 'src/components/AppearanceSettings.test.tsx')
```

- [ ] Start with active-mode roles. Map safe custom roles per spec, expand shorthand to six digits for the existing zone-palette.ts `contrastRatio`, validate surfaces first and foregrounds again after fallback. Never mutate input or persist corrected values. Set palette background, text, divider, action, contrastText and semantic slots. Keep initial cookie render and hydration order. Change the old #abcdef provider test to prove raw storage plus safe rendering. Keep valid #123456 live edits. Keep the existing dark primary lightening only where the resulting role passes all checks, otherwise use dark.primary.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): resolve accessible ERP colors on server and client"`.

### Task 4: Shared controls and keyboard focus

**Files**

- Modify `core-front/packages/core-front/src/views/theme.ts`, `core-front/packages/core-front/src/views/tokens.ts`
- Test `core-front/packages/core-front/src/views/theme.test.ts`, `core-front/packages/core-front/src/views/tokens.test.ts`

**Interfaces** Keep `focusRing(color: string): string` for existing callers. Use `theme.erp` and MUI overrides local to the ERP theme.

**Design** Controls and keyboard, Shapes.

- [ ] Reproduce and pin **focused invalid control retains both cues**. In the real states comparison, verify 36 px button, 40 px input, 32 px icon target, 18 px checkbox and 44 px coarse targets. Check `expect(buildAppTheme().shape.borderRadius).toBe(6)` and keyboard outlines in forced colors.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/theme.test.ts' 'src/views/tokens.test.ts')
```

- [ ] Map action, field, menu row, switch, checkbox, radio, tab, tooltip, chip, TableCell and IconButton defaults. Use explicit px radii. Apply 2 px focus and 2 px gap without replacing an error border. Give read-only values full ink including WebkitTextFillColor. Keep disabled actions distinct, typography rem-based and hit areas responsive. Remove resting card shadows. Update tests for superseded radius, dark disabled and shadow semantics. Retain the focusRing export as a compatibility helper, applying the visible two-pixel outline independently in component styles.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): standardize control states and focus"`.

### Task 5: Motion, overlays and isolation

**Files**

- Modify `core-front/packages/core-front/src/views/theme.ts`, `core-front/packages/core-front/src/views/tokens.ts`, `core-front/apps/shell/src/components/ErpUiStyle.tsx`, `core-front/apps/shell/src/components/NotificationBell.tsx`, `core-front/CLAUDE.md`
- Test `core-front/packages/core-front/src/views/theme.test.ts`, `core-front/apps/shell/src/components/ErpUiStyle.test.tsx`, `core-front/apps/shell/src/components/NotificationBell.test.tsx`, `core-front/apps/shell/src/website/site-components.test.tsx`, `core-front/apps/shell/app/print/report/[name]/[id]/page.test.tsx`

**Interfaces** Keep `ErpUiStyle`, preference values pretty/performance, role-based overlay styles and the existing portal hierarchy.

**Design** Elevation & Depth, Motion and micro-interaction.

- [ ] Reproduce and pin **reduced motion preserves feedback and dismissals Replace the dot animation assertion with `expect(screen.getByTestId("notification-dot")).not.toHaveClass("erp-breathe")` and keep its existing disappearance assertion.**. `expect(css()).not.toContain("erp-enter")` in pretty and performance. Check the bell clears only after opening, Escape restores trigger focus, menu survives overflow, and before/after site, editor canvas and print match.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/theme.test.ts' &&
  pnpm --filter @eerp/shell exec vitest run 'src/components/ErpUiStyle.test.tsx' 'src/components/NotificationBell.test.tsx' 'src/website/site-components.test.tsx' 'app/print/report/[name]/[id]/page.test.tsx')
```

- [ ] Replace stagger, rise, pulse, hover transforms and Grow with immediate focus and 120/160/120 ms state/enter/exit. Use one scrim and 0 8px 24px overlay shadow, 480 px standard dialog, 360 px temporary drawer, keeping specialized sizes. Make performance and reduced motion suppress animation while preserving completion. Keep unread count and static new indicator. Scope globals so portal styling cannot change SiteTheme or report CSS. Update the visual defaults paragraphs in core-front/CLAUDE.md to reference DESIGN.md and the revised motion behavior, preserving technical instructions.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): remove decorative motion and isolate overlays"`.

### Task 6: Single inset owner and Teams compensation

**Files**

- Modify `core-front/packages/core-front/src/views/tokens.ts`, `core-front/apps/shell/app/app/layout.tsx`, `core-front/apps/shell/app/app/[...module]/page.tsx`, `core-front/apps/shell/src/teams/TeamsWorkspace.tsx`, `core-front/packages/core-front/src/views/use-phone.ts`
- Test `core-front/packages/core-front/src/views/tokens.test.ts`, `core-front/apps/shell/app/app/[...module]/page.test.tsx`, `core-front/apps/shell/src/teams/TeamsWorkspace.test.tsx`, `core-front/packages/core-front/src/views/use-phone.test.tsx`

**Interfaces** Retain public string `layout.pageInsetPhone`, `pageInsetX`, `pageInsetY`. Add `layout.pageInsetTablet`. Apply xs/sm/lg consistently in shell and the inverse Teams margins.

**Design** Layout.

- [ ] Reproduce and pin **a tablet gets exactly one 16 px inset For a 320 px viewport verify `document.documentElement.scrollWidth <= document.documentElement.clientWidth`.**. `expect(layout.pageInsetTablet).toBe("16px")`. Measure content start at 599/600 and 1199/1200, no document overflow at 320, and Teams workspace height equal to viewport minus 48.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/tokens.test.ts' 'src/views/use-phone.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'app/app/[...module]/page.test.tsx' 'src/teams/TeamsWorkspace.test.tsx')
```

- [ ] Set 12px phone, 16px tablet and 24px desktop. Remove redundant catch-all gutters, form margin cancellation and double top padding. Adjust phone fill-height bottom allowance. Keep Teams full bleed with its 48 px bar offset. Replace the test expecting calc(20px - 5vh) with the single-inset condition.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align page insets and full-bleed workspaces"`.

### Task 7: Navigation and account controls

**Files**

- Modify `core-front/apps/shell/src/components/AppTopBar.tsx`, `core-front/apps/shell/src/components/CompanyLogo.tsx`, `core-front/packages/core-front/src/views/header-menu-bar.tsx`, `core-front/packages/core-front/src/views/presence-bubble.tsx`
- Test `core-front/apps/shell/src/components/AppTopBar.test.tsx`, `core-front/apps/shell/src/components/CompanyLogo.test.tsx`, `core-front/packages/core-front/src/views/header-menu-bar.test.tsx`, `core-front/packages/core-front/src/views/presence-bubble.test.tsx`

**Interfaces** Keep AppTopBar, AppHeaderMenuBar, company, identity and presence contracts.

**Design** App shell, navigation and dashboards.

- [ ] Reproduce and pin **long module menus never cover notifications**. At 767/768 and 1280 with long French labels verify bell and company remain reachable, previous path and Back work and unauthorized destinations are absent. Compare list and form boards.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/header-menu-bar.test.tsx' 'src/views/presence-bubble.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'src/components/AppTopBar.test.tsx' 'src/components/CompanyLogo.test.tsx')
```

- [ ] Use surface bar and equal 48 px spacer, current breadcrumb weight, selected destination fill, real logo and localized icon names. Retain active-module filtering, company gating, avatar, presence label, measured menu drilldown and Back. Compact breadcrumb and company below 768, independently of phone layout.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align ERP navigation with the shared shell"`.

### Task 8: Banners, errors and recovery

**Files**

- Modify `core-front/packages/core-front/src/views/banner.tsx`, `core-front/packages/core-front/src/views/error-alert.tsx`, `core-front/packages/core-front/src/views/undo-toast.tsx`
- Test `core-front/packages/core-front/src/views/banner.test.tsx`, `core-front/packages/core-front/src/views/error-alert.test.tsx`, `core-front/packages/core-front/src/views/undo-toast.test.tsx`, `core-front/apps/shell/src/website/SiteAuthForm.test.tsx`

**Interfaces** Keep `bannerColors(theme: Theme, status: BannerStatus, color?: string): { bg: string; fg: string }`, nearest BannerScope, BannerSlot and existing undo store.

**Design** Drawers, dialogs and feedback.

- [ ] Reproduce and pin **dialog alert stays in the dialog**. `expect(within(dialog).getByRole("alert")).toHaveTextContent("Required fields are missing")`. Verify a single announcement, Copy details and existing recovery timing. Render the public banner under SiteTheme and compare its baseline.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/core-front exec vitest run 'src/views/banner.test.tsx' 'src/views/error-alert.test.tsx' 'src/views/undo-toast.test.tsx' &&
  pnpm --filter @eerp/shell exec vitest run 'src/website/SiteAuthForm.test.tsx')
```

- [ ] Use paired status colors for ERP themes. Preserve explicit overrides and current public/plain theme behavior. Set 12 px padding and 16 px icons with wrapping actions. Preserve status versus alert semantics, request details and expiry callbacks. Keep undo reachable above the keyboard. Never give a plain createTheme() or a public banner ERP defaults. Check the real public nested theme for inherited ERP marker leakage.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): scope feedback and preserve recovery"`.
