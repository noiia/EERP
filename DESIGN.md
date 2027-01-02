---
version: "alpha"
name: EERP
description: "Internal ERP visual contract for light and dark workspaces. Proposed for review."
colors:
  light:
    canvas: "#F5F4F0"
    surface: "#FFFFFF"
    raised: "#FFFFFF"
    subtle: "#EEEDE8"
    ink: "#202622"
    secondary: "#505852"
    divider: "#DADBD4"
    outline: "#707972"
    primary: "#00665E"
    primary-hover: "#00554F"
    primary-pressed: "#00423E"
    on-primary: "#FFFFFF"
    hover: "#F3F4EF"
    selected: "#D9F0EA"
    on-selected: "#004E48"
    focus: "#005DAB"
    neutral: "#47514C"
    neutral-bg: "#ECEEEB"
    info: "#19577F"
    info-bg: "#E4F1FB"
    success: "#206334"
    success-bg: "#E3F3DF"
    warning: "#7A4900"
    warning-bg: "#FFF0CE"
    error: "#A12830"
    error-bg: "#FDE8E7"
    scrim: "#151D1C66"
    shadow: "#151D1C26"
  dark:
    canvas: "#191C1B"
    surface: "#222624"
    raised: "#2B302D"
    subtle: "#303531"
    ink: "#F5F4ED"
    secondary: "#C0C7BD"
    divider: "#414842"
    outline: "#959F96"
    primary: "#77D6C5"
    primary-hover: "#94E4D4"
    primary-pressed: "#5DC3B1"
    on-primary: "#092D2A"
    hover: "#2B312D"
    selected: "#164641"
    on-selected: "#B7F6E8"
    focus: "#92CAFF"
    neutral: "#D7DCD6"
    neutral-bg: "#383F3B"
    info: "#AAD9FF"
    info-bg: "#203D52"
    success: "#ACE5A4"
    success-bg: "#24442D"
    warning: "#FFD38A"
    warning-bg: "#4F3716"
    error: "#FFB9B7"
    error-bg: "#55292D"
    scrim: "#080D0CA6"
    shadow: "#080D0C66"
typography:
  h1: {fontFamily: system-ui, fontSize: 1.5rem, lineHeight: 2rem, fontWeight: 700, letterSpacing: -0.02em}
  h2: {fontFamily: system-ui, fontSize: 1.125rem, lineHeight: 1.5rem, fontWeight: 700, letterSpacing: -0.01em}
  h3: {fontFamily: system-ui, fontSize: 1rem, lineHeight: 1.5rem, fontWeight: 600, letterSpacing: 0em}
  body: {fontFamily: system-ui, fontSize: 0.875rem, lineHeight: 1.25rem, fontWeight: 400, letterSpacing: 0em}
  action: {fontFamily: system-ui, fontSize: 0.875rem, lineHeight: 1.25rem, fontWeight: 600, letterSpacing: 0em}
  label: {fontFamily: system-ui, fontSize: 0.8125rem, lineHeight: 1.125rem, fontWeight: 600, letterSpacing: 0em}
  helper: {fontFamily: system-ui, fontSize: 0.8125rem, lineHeight: 1.125rem, fontWeight: 400, letterSpacing: 0em}
  figure: {fontFamily: system-ui, fontSize: 0.875rem, lineHeight: 1.25rem, fontWeight: 400, fontFeature: '"tnum" 1, "lnum" 1'}
  touch: {fontFamily: system-ui, fontSize: 1rem, lineHeight: 1.5rem, fontWeight: 400}
  amount: {fontFamily: system-ui, fontSize: 1.75rem, lineHeight: 2.25rem, fontWeight: 700, fontFeature: '"tnum" 1, "lnum" 1'}
rounded:
  none: 0px
  sm: 4px
  md: 6px
  lg: 8px
  full: 9999px
spacing:
  hairline: 1px
  ring: 2px
  xs: 4px
  sm: 8px
  cell: 12px
  md: 16px
  lg: 24px
  xl: 32px
  icon-target: 32px
  control: 36px
  row: 40px
  touch: 44px
  bar: 48px
  till: 56px
  pay: 72px
motion:
  state: {duration: 120ms, timingFunction: ease-out}
  press: {duration: 100ms, timingFunction: "cubic-bezier(0.22, 1, 0.36, 1)"}
  enter: {duration: 160ms, timingFunction: ease-out}
  exit: {duration: 120ms, timingFunction: ease-in}
components:
  workspace:
    backgroundColor: "{colors.light.canvas}"
    textColor: "{colors.light.ink}"
  divider:
    backgroundColor: "{colors.light.divider}"
    height: "{spacing.hairline}"
  control-border:
    backgroundColor: "{colors.light.outline}"
    width: "{spacing.hairline}"
  backdrop:
    backgroundColor: "{colors.light.scrim}"
  overlay-shadow:
    backgroundColor: "{colors.light.shadow}"
  app-bar:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    height: "{spacing.bar}"
    typography: "{typography.action}"
  nav-current:
    textColor: "{colors.light.on-selected}"
    backgroundColor: "{colors.light.selected}"
    typography: "{typography.action}"
    rounded: "{rounded.sm}"
  button-primary:
    backgroundColor: "{colors.light.primary}"
    textColor: "{colors.light.on-primary}"
    typography: "{typography.action}"
    height: "{spacing.control}"
    padding: "{spacing.md}"
    rounded: "{rounded.md}"
  button-primary-hover:
    backgroundColor: "{colors.light.primary-hover}"
    textColor: "{colors.light.on-primary}"
  button-primary-pressed:
    backgroundColor: "{colors.light.primary-pressed}"
    textColor: "{colors.light.on-primary}"
  button-secondary:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
    typography: "{typography.action}"
  button-disabled:
    backgroundColor: "{colors.light.subtle}"
    textColor: "{colors.light.secondary}"
  icon-button:
    size: "{spacing.icon-target}"
    rounded: "{rounded.md}"
    textColor: "{colors.light.ink}"
  grid-header:
    backgroundColor: "{colors.light.subtle}"
    textColor: "{colors.light.secondary}"
    typography: "{typography.label}"
    height: "{spacing.control}"
    padding: "{spacing.cell}"
  grid-row:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    typography: "{typography.body}"
    height: "{spacing.row}"
    padding: "{spacing.cell}"
  grid-row-hover:
    backgroundColor: "{colors.light.hover}"
  grid-row-selected:
    backgroundColor: "{colors.light.selected}"
    textColor: "{colors.light.on-selected}"
  search:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    height: "{spacing.control}"
    width: 450px
    rounded: "{rounded.md}"
  filter:
    backgroundColor: "{colors.light.selected}"
    textColor: "{colors.light.on-selected}"
    typography: "{typography.label}"
    height: "{spacing.xl}"
    rounded: "{rounded.md}"
  field:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    height: "{spacing.row}"
    padding: "{spacing.cell}"
    rounded: "{rounded.md}"
    typography: "{typography.body}"
  field-readonly:
    backgroundColor: "{colors.light.subtle}"
    textColor: "{colors.light.ink}"
  field-invalid-helper:
    textColor: "{colors.light.error}"
  focus-ring:
    backgroundColor: "{colors.light.focus}"
    width: "{spacing.ring}"
  field-invalid-border:
    backgroundColor: "{colors.light.error}"
    width: "{spacing.ring}"
  badge:
    height: "{spacing.lg}"
    padding: "{spacing.sm}"
    rounded: "{rounded.sm}"
    typography: "{typography.label}"
  badge-neutral:
    backgroundColor: "{colors.light.neutral-bg}"
    textColor: "{colors.light.neutral}"
  badge-info:
    backgroundColor: "{colors.light.info-bg}"
    textColor: "{colors.light.info}"
  badge-success:
    backgroundColor: "{colors.light.success-bg}"
    textColor: "{colors.light.success}"
  badge-warning:
    backgroundColor: "{colors.light.warning-bg}"
    textColor: "{colors.light.warning}"
  badge-error:
    backgroundColor: "{colors.light.error-bg}"
    textColor: "{colors.light.error}"
  banner:
    padding: "{spacing.cell}"
    rounded: "{rounded.md}"
    typography: "{typography.body}"
  banner-info:
    backgroundColor: "{colors.light.info-bg}"
    textColor: "{colors.light.info}"
  banner-warning:
    backgroundColor: "{colors.light.warning-bg}"
    textColor: "{colors.light.warning}"
  banner-error:
    backgroundColor: "{colors.light.error-bg}"
    textColor: "{colors.light.error}"
  empty:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    padding: "{spacing.xl}"
    typography: "{typography.h3}"
  drawer:
    backgroundColor: "{colors.light.raised}"
    textColor: "{colors.light.ink}"
    width: 360px
    rounded: "{rounded.none}"
    padding: "{spacing.md}"
  dialog:
    backgroundColor: "{colors.light.raised}"
    textColor: "{colors.light.ink}"
    width: 480px
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  till-key:
    size: "{spacing.till}"
    typography: "{typography.h3}"
    rounded: "{rounded.md}"
  till-pay:
    height: "{spacing.pay}"
    typography: "{typography.amount}"
    backgroundColor: "{colors.light.primary}"
    textColor: "{colors.light.on-primary}"
    rounded: "{rounded.md}"
  # Dark variants replace only the properties listed below.
  workspace-dark: {backgroundColor: "{colors.dark.canvas}", textColor: "{colors.dark.ink}"}
  divider-dark: {backgroundColor: "{colors.dark.divider}"}
  control-border-dark: {backgroundColor: "{colors.dark.outline}"}
  backdrop-dark: {backgroundColor: "{colors.dark.scrim}"}
  overlay-shadow-dark: {backgroundColor: "{colors.dark.shadow}"}
  app-bar-dark: {backgroundColor: "{colors.dark.surface}", textColor: "{colors.dark.ink}"}
  nav-current-dark: {textColor: "{colors.dark.on-selected}", backgroundColor: "{colors.dark.selected}"}
  button-primary-dark: {backgroundColor: "{colors.dark.primary}", textColor: "{colors.dark.on-primary}"}
  button-primary-hover-dark: {backgroundColor: "{colors.dark.primary-hover}", textColor: "{colors.dark.on-primary}"}
  button-primary-pressed-dark: {backgroundColor: "{colors.dark.primary-pressed}", textColor: "{colors.dark.on-primary}"}
  button-secondary-dark: {backgroundColor: "{colors.dark.surface}", textColor: "{colors.dark.ink}"}
  button-disabled-dark: {backgroundColor: "{colors.dark.subtle}", textColor: "{colors.dark.secondary}"}
  icon-button-dark: {textColor: "{colors.dark.ink}"}
  grid-header-dark: {backgroundColor: "{colors.dark.subtle}", textColor: "{colors.dark.secondary}"}
  grid-row-dark: {backgroundColor: "{colors.dark.surface}", textColor: "{colors.dark.ink}"}
  grid-row-hover-dark: {backgroundColor: "{colors.dark.hover}"}
  grid-row-selected-dark: {backgroundColor: "{colors.dark.selected}", textColor: "{colors.dark.on-selected}"}
  search-dark: {backgroundColor: "{colors.dark.surface}", textColor: "{colors.dark.ink}"}
  filter-dark: {backgroundColor: "{colors.dark.selected}", textColor: "{colors.dark.on-selected}"}
  field-dark: {backgroundColor: "{colors.dark.surface}", textColor: "{colors.dark.ink}"}
  field-readonly-dark: {backgroundColor: "{colors.dark.subtle}", textColor: "{colors.dark.ink}"}
  field-invalid-helper-dark: {textColor: "{colors.dark.error}"}
  focus-ring-dark: {backgroundColor: "{colors.dark.focus}"}
  field-invalid-border-dark: {backgroundColor: "{colors.dark.error}"}
  badge-neutral-dark: {backgroundColor: "{colors.dark.neutral-bg}", textColor: "{colors.dark.neutral}"}
  badge-info-dark: {backgroundColor: "{colors.dark.info-bg}", textColor: "{colors.dark.info}"}
  badge-success-dark: {backgroundColor: "{colors.dark.success-bg}", textColor: "{colors.dark.success}"}
  badge-warning-dark: {backgroundColor: "{colors.dark.warning-bg}", textColor: "{colors.dark.warning}"}
  badge-error-dark: {backgroundColor: "{colors.dark.error-bg}", textColor: "{colors.dark.error}"}
  banner-info-dark: {backgroundColor: "{colors.dark.info-bg}", textColor: "{colors.dark.info}"}
  banner-warning-dark: {backgroundColor: "{colors.dark.warning-bg}", textColor: "{colors.dark.warning}"}
  banner-error-dark: {backgroundColor: "{colors.dark.error-bg}", textColor: "{colors.dark.error}"}
  empty-dark: {backgroundColor: "{colors.dark.surface}", textColor: "{colors.dark.ink}"}
  drawer-dark: {backgroundColor: "{colors.dark.raised}", textColor: "{colors.dark.ink}"}
  dialog-dark: {backgroundColor: "{colors.dark.raised}", textColor: "{colors.dark.ink}"}
  till-pay-dark: {backgroundColor: "{colors.dark.primary}", textColor: "{colors.dark.on-primary}"}
---

# EERP visual contract

## Overview

**Proposal awaiting owner approval.** This is a target for the internal web ERP, in Impeccable Operate mode. Do not start implementation before approval. [Product constraints](PRODUCT.md) apply throughout. Light and dark have equal standing. A team member checking an invoice in daylight and a colleague working in low light should find every control in the same place.

Use a warm stone workspace, flat work surfaces, dark petrol actions in light mode and light petrol actions in dark mode. A continuous row tint ties the selected identifier to its amount. A separate blue outline shows exactly which cell receives the next keystroke. Use the same distinction between selection and focus in menus, tabs, trees and calendars. Keep the highest contrast on actual records, totals and actions.

### Authority for implementers

1. Preserve behavior at the target revision. Read the route, effective descriptor after extensions, permissions, translations and tests. The data determines which controls exist. A board cannot give a user permission or add a view.
2. Use the YAML for exact values, then the component rules for composition. Apply the base component, its state overrides, then the matching `-dark` overrides for both layers in dark mode. Variants only replace listed properties. Heights are minimum border-box sizes at default text size. Component padding is horizontal on single-line elements and all around on containers.
3. Reuse the shared implementation below. Change a shared rule once at its owner after approval. Keep public exports, prop contracts, module discovery and descriptor layout IDs stable. Never paste board geometry into a route. If a necessary role is missing, document it here before introducing it across screens.

| Owner relative to repository root | Responsibility |
| --- | --- |
| `core-front/packages/core-front/src/views/` | Public `tokens.ts`, editable `palette.ts`, MUI mapping in `theme.ts` via `buildAppTheme`, persisted `ui-store.ts`. Shared renderers, widgets and banners live here. |
| `core-front/apps/shell/app/app/` | Next.js App Router, `layout.tsx`, home `Menu.tsx`, `[...module]/page.tsx`, settings and dedicated routes. |
| `core-front/apps/shell/src/components/` | `AppThemeProvider`, `AppTopBar`, `ErpUiStyle`, `SaveShortcut` and settings. Keep React 19, TypeScript, Next.js 16, MUI 9, MUI X, Emotion, Zustand and Font Awesome. |
| `core/modules/*/views/` | Fields, states, labels, actions, routes and extensions. See `sale/views/invoice_views.ts`, `warehouse/views/stock_move_views.ts` and `crm/views/crm_views.ts`. Keep business decisions here and in Go. |
| `core-front/apps/shell/src/` | Dedicated POS and Teams workspaces. Cover internal website editor controls. Keep the preview, public `(site)` and its `SiteTheme`, printed documents and `/print` independent. Check for leakage from the shared root provider. |

### Reference boards

Read both versions of the relevant board. Each is a static design specimen with synthetic records. Labels illustrate the English locale. The real screen uses its existing translations, company formats and configuration. The paired boards share geometry, content and state. Icons come from the project's [Font Awesome Free](https://fontawesome.com/license/free) set.

| Specimen | Light | Dark | What to compare |
| --- | --- | --- | --- |
| Invoice list | [Light](docs/design/list-light.png) | [Dark](docs/design/list-dark.png) | Selection across the row, blue cell focus, dates, status and total |
| Stock movement | [Light](docs/design/form-light.png) | [Dark](docs/design/form-dark.png) | Failed validation, editable and read-only values, workflow, notebook and lines |
| Phone layouts | [Light](docs/design/mobile-light.png) | [Dark](docs/design/mobile-dark.png) | Three 390 px views of list, form and till, separated by gutters outside the app |
| Component states | [Light](docs/design/states-light.png) | [Dark](docs/design/states-dark.png) | Control states, filters, feedback and dialog anatomy |

Use the invoice board for `/app/sale/list` with Kanban and Calendar enabled in view settings. Its title comes from the route segment. The movement board represents a dirty `/app/warehouse/moves/:id` record with type `restocking`. The phone list shows the first columns of the same scrollable grid. The phone basket overlays the collection at `/app/pos/till`. The component sheet compares independent states side by side. Only one element has keyboard focus in a real view.

## Colors

Use `colors.light` and `colors.dark` by role. Every role has a counterpart. Do not invert, blend or apply whole-element opacity to approximate the other theme.

| Pair or role | Required use |
| --- | --- |
| `canvas` / `surface` / `raised` | Page ground / data, forms and header / temporary panels and menus |
| `ink` / `secondary` | Values and headings / labels, help, secondary actions and placeholders |
| `subtle` / `divider` / `outline` | Header bands and read-only fill / incidental separators / meaningful control boundaries |
| `primary` / `on-primary` | Filled action and its content. Use `primary` on work surfaces for links and current tab rules. |
| `hover` / `selected` + `on-selected` | Pointer preview / persistent choice with checkmark or current indicator |
| `focus` | Keyboard outline only. Apply outside a surface-colored gap. |
| `neutral`, `info`, `success`, `warning`, `error` | Each foreground goes on its own `-bg`. Use `error` on the normal surface for invalid borders and help. |
| `scrim` / `shadow` | Modal backdrop / overlay shadow color only |

**Customization.** Preserve the five stored keys, their editor visibility, user overrides, reset behavior and `eerp_theme` cookie validation. Map `goBlue` to primary, `deepOcean` to light ink and navigation foreground and the custom dark surface anchor, `softWhite` to light canvas, `steelGrey` to light secondary, `successGreen` to success. Use the paired defaults for unmodified roles. Resolve custom colors in the theme, including SSR and hydration. Check the actual composite against every background where used. For a failing pair, use the matching safe default pair for rendering without overwriting stored colors. Keep data-owned colors such as project zones, tags, presence and graph series separate. Retain their labels, legends and existing palette logic. Add shape, pattern or direct labels wherever hue is the only cue.

**Contrast budget.** Require at least 4.5:1 for all text here, including help, placeholder and read-only values. Require 3:1 for meaningful non-text boundaries, graphics and focus against adjacent colors. A divider must never be the sole cue. Default checks cover `ink`, `secondary`, `primary`, `error`, `outline` and `focus` on canvas, surface, raised, subtle, hover and selected, plus all badge pairs, all filled primary states and selected text. Check overlays and custom palettes again in the browser.

## Typography

Use the local `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` stack. No downloaded type. Use rem units, retain the browser root size and allow text spacing overrides. The boards use Noto Sans as the Linux system face. Fall back to the closest available weight. Keep the same metrics in both themes.

| Token | Size / line at 16 px root | Use |
| --- | --- | --- |
| `h1` | 24 / 32 | Page title or record identity, once per work area |
| `h2` / `h3` | 18 / 24 and 16 / 24 | Dialog title, section / group, empty title, total label |
| `body` / `action` | 14 / 20 | Values, normal fields, messages / actions and emphasized identifiers |
| `label` / `helper` | 13 / 18 | Column and field labels, badge / help, pagination and timestamps |
| `figure` / `amount` | 14 / 20 and 28 / 36 | Numeric cells / till amount and pay action only |
| `touch` | 16 / 24 | Editable text on phones and touch, long reading and chat |

Use tabular lining figures on IDs, dates, amounts, quantities, percentages and their inputs. Align numeric headings and numbers to the end. Keep sign, precision, unit and currency together. Use existing formatters and distinguish zero from missing data. Preserve leading zeros in identifiers. Limit explanatory text to 70ch. Allow long names and translations to wrap. Never shrink a number or truncate a total.

### Voice and content

Use sentence case and existing localized terms. Keep customer names, codes and user-defined titles verbatim. Name the action with a verb. State what failed, where and what can be done. For example, “Select a destination location.” Use existing translation keys and catalogs. Do not invent a successful save, a permission, an exact count or a recovery action.

## Layout

Use the existing MUI 8 px spacing unit with half steps. 4 px links label and value, 8 px separates related controls, 12 px pads cells, 16 px separates field rows, 24 px separates groups and 32 px pads empty content. Apply page insets once. Use a 3-tier adaptive width strategy: keep tables, multi-column records, chatter-backed forms, and dedicated workspaces full width; cap hub, dashboard, and catalog pages (`SettingsHub`, `WebsiteHub`, `Settings → Apps`, `AppStore`, `Users`) at 1080 px centered (`layout.hubMaxWidth`); cap simple single-column forms without chatter or wide widgets at 820 px centered (`layout.simpleFormMaxWidth`), single settings columns at 720 px centered (`SettingsPage variant="column"`), the home launcher at 920 px centered (`layout.homeMaxWidth`), and a short wizard form at 560 px (`layout.formMaxWidth`). Align the toolbar, message slot and work surface to the same start and end.

| Trigger in CSS px | Mandatory behavior |
| --- | --- |
| Viewport ≥1200 | Page inset 24 each side and 24 top. Relation wizard width 75% of viewport. |
| 600 to <1200 | Inset 16. Wizard width 95%. Toolbars wrap in reading order before any control collides. |
| Viewport <600 | Inset 12. Wizard width 95%. Title and Create first, search and selection next, active filters, banner, full-width mode menu, then data. Wrap selection onto its own row if needed. |
| Viewport <768 | Compact breadcrumb menu and company control, icon Save with accessible name, current step only, two-column centered square home launcher (`minmax(0, 140px)`). Keep this independent of the 600 px phone switch. |
| Form container <640 | Collapse two columns to one in descriptor order, including dialogs. Header picture and title stay together. At ≥640 use equal columns with a 24 px gap when requested. |
| Viewport <1500 | Chatter follows the form. At ≥1500 keep its resizable right column, 360 px initial, 280 to 640 px, 16 px gap. Reflow the remaining form by its actual width. |
| Phone or coarse pointer | Minimum 44 × 44 targets and 48 px interactive data rows. Preserve larger POS targets. Keep compact graphics centered inside their hit areas. |

Test at 320 CSS px without page-level horizontal scrolling. Only intrinsically two-dimensional work, such as a grid, map or schedule, may scroll locally. Keep surrounding search, validation and paging reachable without panning that content. Account for the fixed header, software keyboard, safe areas and zoom when scrolling to focus. Use logical start/end properties.

## Elevation & Depth

Use a flat working plane. Separate adjacent rows with a single 1 px divider. Use one perimeter divider around a work surface and none around its internal groups. The app bar uses a bottom divider. No resting shadows. Keep the MUI layer order with permanent panels below the fixed app bar and temporary overlays above it. Portal menus, dialogs and tooltips outside clipping ancestors.

Only floating menus, temporary drawers and dialogs use `0 8px 24px 0` with `shadow`, without a second perimeter. Modal surfaces add one `scrim`. In performance mode replace the shadow with a 1 px outline. Never blur data behind an overlay.

### Motion and micro-interaction

Apply `motion.state` (`120 ms ease-out`) to foreground and fill changes. In `pretty` mode (default), overlays (`MuiDialog`, `MuiPopover`, `MuiMenu`) use `Grow` with `enter`/`exit` (`160 ms ease-out` / `120 ms ease-in`), and `@media (prefers-reduced-motion: no-preference)` enables GPU-composited tactile feedback using `motion.easingSnappy` (`cubic-bezier(0.22, 1, 0.36, 1)`): active press `scale(0.97)` (`100 ms`) on buttons, icon buttons, chips and launcher/hub tiles; subtle hover icon growth (`scale(1.08)` on `.erp-launcher-tile` / `.erp-hub-tile` `.erp-tile-icon` and `scale(1.06)` on icon button SVGs); smooth accordion expand icon rotation (`200 ms`); and a single-shot `360 ms` bell nudge (`erp-bell-nudge`, `iteration-count: 1`) on `.erp-bell-has-new`. No staggered entrances, looping decoration or hover displacement. Focus, typing, selection and validation respond immediately. In `performance` mode or `prefers-reduced-motion: reduce`, overlays fall back to opacity-only `Fade`, all durations collapse to `0.01 ms !important`, decorative `transform`/keyframe rules and touch ripples are suppressed, while focus outlines, visibility, status text, final positions and completion handlers remain intact.

## Shapes

Use square rows and flush drawer edges, 4 px badges, checks and selected navigation, 6 px fields, buttons, filters, menus and 36 px icon badges, 8 px work surfaces, home launcher tiles and dialogs. Full rounding is reserved for circular avatars, radio controls and presence marks. Use literal radius tokens when mapping to MUI, where numeric `sx.borderRadius` multiplies the theme radius. Use Font Awesome 7 Solid as the sole icon pack (zero new icon dependencies): resolve module `menu_icon` names on the server via `solidIcon()` (with FA5 aliases) so the full `fas` set never enters client bundles, and look up shell/UI icons from the client `byPrefixAndName.fas` registry. Icons are 16 px in actions and 36 px hub/catalog badges, 12 px for inline chevrons and 28 px in square home launcher tiles. Fall back to FA7 `cubes` (apps/modules) or `gear` (settings sections) instead of single-letter monograms or emoji icons. Keep functional icons consistent, hide redundant glyphs from assistive technology and give every icon-only button a localized accessible name and tooltip.

## Components

### App shell, navigation and dashboards

- Keep `AppTopBar` fixed at 48 px with an equal flow spacer, 24 px horizontal padding on desktop and the page inset below 1200. Preserve the conditional company logo, path from Menu, module menus, notification bell, company and user menu in that order. Give the current crumb stronger weight and current destination a selected fill. Keep the existing breadcrumb collapse and measured menu overflow with Back. Never introduce a second global navigation rail.
- Home stays a searchable, reorderable launcher centered in a 920 px container (`layout.homeMaxWidth`). Represent each installed application as a flat 1:1 square tile (`116 px` on desktop, targeting `112–116 px`; two centered columns capped at `140 px` below 768 px) with `8 px` radius, hairline border, `28 px` FA7 icon (defaulting to `cubes`), `10 px` gap and centered wrapping label. Retain the saved order, module colors and Settings entry. The dashboard uses `layout.hubMaxWidth` (1080 px) with actual counts at the end; failed counts retain the warning and unavailable state.
- Settings, Website, Apps and App Store hubs center at `layout.hubMaxWidth` (1080 px) and use flat link rows with a 36 × 36 px subtle-tinted, 6 px rounded FA7 icon badge (`16 px` glyph, `gear` fallback for settings sections and `cubes` for apps/modules). Group related settings in existing accordions, with the control after its label and help. Authentication and consent use a single 440 px maximum surface. Preserve providers, scope descriptions and password manager support.

### Controls and keyboard

Resolve a control from its base and apply disabled or busy before pointer states. When enabled, pressed takes priority over hover. Selection persists independently. Apply validation to the border and helper, then draw focus last. Example in dark mode, a selected invoice row uses `dark.selected` with `dark.on-selected`, its identifier stays `dark.primary`, its badge keeps its semantic pair and only its focused cell receives the inset `dark.focus` outline.

| State | Required presentation and behavior |
| --- | --- |
| Rest | Primary filled, secondary 1 px outline on surface, tertiary text with no chrome. Buttons have 16 px horizontal padding, 8 px icon gap and 36 px height. Icon buttons occupy 32 px square before touch expansion. Inline links are underlined. |
| Hover / press | Primary uses the named variants. Secondary and tertiary use hover then selected fill. Show no pointer affordance on static content. |
| Selected | Use the selected pair plus a check, underline or explicit current state. Preserve selection during hover. Checkboxes use an 18 px glyph, outline at rest, primary fill and on-primary check or indeterminate bar when set. |
| Keyboard focus | 2 px solid focus outline, 2 px surface gap. Inside a clipped grid cell, inset the outline 2 px. Never recolor the selected row to indicate focus. Keep invalid borders visible. In forced colors keep system outlines, checks and current indicators. |
| Disabled / read-only | Disabled controls use subtle fill, secondary text, no active border or pointer response. Read-only data uses full ink, subtle fill and divider. Preserve existing ability to inspect values. Missing permission follows the existing visibility gate. |
| Busy | Preserve size and label space. Use the existing localized pending label, 16 px progress indicator where applicable and busy semantics. Keep current submission guards. Do not shift adjacent controls or show completion early. |
| Destructive | Text action in error color, separated from common actions. Keep original confirmation, undo and expiry behavior. Never turn Reset into Delete. |

Follow visual reading order in the DOM. Keep visible focus on Tab and Shift+Tab. Respect native Enter, Space, arrow and Escape behavior in each widget. Preserve roving focus for composite widgets, skip redundant tab stops and avoid hover-only actions. Support keyboard and single-pointer equivalents for dragging. Flag a missing equivalent as an accessibility defect requiring review before release. Never invent a business command to fill the gap.

Keep native MUI semantics for checkbox groups, radio groups and switches. Use the same 18 px glyph box for radios, a visible inner dot when selected and an associated clickable label. Switches keep a 36 × 20 px track and a 16 px thumb, primary fill when on, outlined track when off. Mirror the thumb position in RTL. Menu rows are 36 px minimum with 12 px inline padding. All touch targets expand per Layout. Tooltips use surface text on ink, helper type, 8 px padding and 4 px radius. Keep them dismissible, hoverable and available on keyboard focus.

### Data tables and trees

1. `TreeRenderer` places title, `SearchBar`, `SelectionBar` and authorized Create on the first line with 16 px gaps. Place active chips beneath search. Keep `BannerSlot` above the enabled view modes. Align mode controls to the end, 8 px above the grid. Mark the selected mode by weight and a 2 px primary bottom rule. Keep the existing mode availability, per-entity persistence and fallbacks.
2. Keep MUI X DataGrid for flat lists and RichTreeView for hierarchy. Follow normalized field order, configured visibility, formatting, sorting and pagination. Default header 36 px, row 40 px, 12 px inline cell inset, 48 px selection column. The row height includes the bottom rule. Use one uninterrupted surface, no zebra bands. At increased text size expand the row and its measured grid height together.
3. Give descriptive text the remaining space. Reserve measured width for complete dates, status and totals. On phones keep data columns at least 140 px wide and show horizontal overflow inside the grid. Only truncate descriptive text if the full value is available to keyboard and touch users. Keep sorted direction and accessible sort state. Tree indentation is 16 px per level with independent expansion controls.
4. Only navigable rows open a record. Give the identifying cell an underlined primary link treatment and keyboard activation to the same destination. Checkbox selection stays independent. Keep the selected count and bulk menu next to Select all. Preserve loaded-record scope, estimated totals, the existing 1 to 100 main-grid page size input, and previous/next guards. Never treat a partial page as the full dataset.
5. Embedded relation grids follow the same density with their own footer rules. Respect row navigation, edit wizard, creation line, deletion rights and unsaved-parent hints. Align recap values below the numeric edge. Never add list checkboxes or inline edits to a relation that lacks them.

### Search and filters

Use the single existing search field, 450 px maximum with a leading search icon and persistent accessible name. At narrow widths let it shrink to its slot. Use the existing anchored menu with Filters, Group by and saved filters. Keep a 16 px viewport margin on phones. Wrap field, operator, value and add control in that order. Keep geo, relation and multi-value editors intact.

Applied filters use 32 px removable chips with 8 px gaps. Show the translated field, operator and value, or the applied saved name. Keep the distinction between removing a criterion, unapplying another user's saved filter and deleting one's own. Name each action accordingly. Preserve route constraints, debounce, view consistency and saved-filter recovery. Never hide active criteria inside the closed menu.

### Forms and validation

- `FormRenderer` orders Reset, Save, options, workflow buttons, `StatusBar` and list navigation. Keep 8 px gaps. Wrap whole groups, with workflow actions still visible. Place the nearest banner between toolbar and form. Pad the form 24 px on desktop, 16 px below 1200 and 12 px on phones.
- Use one filled priority action per group of competing commands. Create leads lists. On a dirty writable record Save leads. On a clean persisted record show disabled Save and emphasize the first visible primary workflow action. Other enabled commands remain reachable as outlined or text actions. Keep each descriptor's actual conditions, busy handling and confirmation. Never hide Send or Accept in overflow to simplify a layout.
- Keep the synthesized or explicit header, group order, relationship fields and notebook. Use 40 px single-line outlined fields with persistent labels 4 px above. Add a visible required marker and programmatic required state. Respect intentional hidden labels with an accessible equivalent. Differentiate disabled actions from read-only data, including fields implemented as disabled. Keep hidden values hidden.
- Keep field-specific feedback directly below the control with 4 px gap. Invalid means a 2 px error border, explicit correction, `aria-invalid` and linked helper. Preserve entry and focus context. On failed submission reveal the affected tab and focus the first fixable error, or the scoped summary if no field is reachable. Keep off-form configuration problems and Copy details available in `ErrorAlert`. No new validations or changed save timing.
- Preserve `Ctrl/Cmd+Enter` for the focused form or top dialog, including existing composer exceptions. Notebook tabs keep panels mounted, selected underline 2 px, and horizontal tab scrolling. Preserve user pages, permissions and their independent saves.

### Status badges and workflow steps

Use the badge base plus a semantic variant. Show the localized value in text, optionally preceded by a 12 px meaningful icon with a 4 px gap. Static badges have no caret or hover effect. These are presentation mappings for known entity values only.

| Variant | Invoice | Quote | Stock move | CRM |
| --- | --- | --- | --- | --- |
| Neutral | draft, cancelled | draft, declined | cancelled | closed, lost |
| Info | confirmed, sent | confirmed, sent | planned | incoming, running |
| Success | paid | accepted | done | won |
| Warning | overdue | expired | | |
| Error | Reserved for actual failures or invalid input across modules | | | |

For other values retain the domain label with neutral styling unless explicitly mapped. Never infer lateness from the clock, success from option order or failure from cancellation. In `status-bar.tsx` preserve configured steps, current value and `aria-current="step"`. Give the current step a selected fill and bold text. Keep other steps quiet and separated by chevrons. Only editable steps are controls. Retain the current-step menu on compact editable forms. A CRM step can commit a change. The invoice and movement step trails are read-only.

### Drawers, dialogs and feedback

Temporary side drawers are 360 px wide, capped at viewport width minus 32 px, with 16 px padding. Keep dedicated workspace exceptions below. Use the existing MUI dialog for blocking decisions and relation wizards. Standard dialog width is at most 480 px with 16 px viewport margins. Relation wizards use the Layout widths. Put title, local banner slot, scrolling content and end-aligned actions in order. Separate actions by 8 px and keep them reachable at zoom. Associate the title, contain modal focus, honor dismiss guards and return focus to the opener or nearest surviving control.

| Situation | Render inside the affected scope |
| --- | --- |
| Initial local load | Reserve final geometry with static neutral placeholders, busy semantics and a short accessible label. Keep existing server navigation free of route loading screens. |
| Refresh | Keep still-valid data and filters visible with a local busy indication. Never replace a failed refresh with a zero count. |
| Empty collection | Keep headers and a short entity-specific message. Point to existing Create only when allowed. |
| No matches | Keep query and chips visible, explain that the filters match nothing and how to remove one. |
| Read or write error | Use `ViewBanner` or `ErrorAlert` through the nearest `BannerScope` and `BannerSlot`. Retain request details, draft and existing retry action. Keep dialog errors in the dialog. |
| Warning / success | Use warning for a partial result. Existing success notices use info. Preserve `role="status"` for info and `role="alert"` for warnings and errors. Keep `UndoToastHost` reserved for the existing recovery flow. |

Banners use the matching badge pair, 16 px leading icon, 12 px padding and visible text. Allow actions to wrap below. Keep failures visible while unresolved. Announce state changes once.

### Specialized workspaces

| Area | Apply the same rules with these exceptions |
| --- | --- |
| Kanban and calendar | Flat lane headers with counts, 12 px record padding and 8 px gaps. Retain quick create, move, scheduling, failed-move recovery and permission gates. On phones keep snapping lanes and existing Move or Schedule alternatives, calendar days with counts and selected-day list. |
| Graph, planning, maps and matrices | Keep data colors, labels, units, legends, zoom, full screen and existing canvas controls. Mark series by label plus shape or pattern. Preserve stored layouts. Graph's narrow projection uses container width below 600 px and leaves desktop geometry untouched. |
| Teams and chatter | Keep Teams' 260 px sidebar and its existing temporary drawer below 600 px. Preserve channel context, unread counts, presence, attachments, sharing permissions and composer shortcuts. Use body text for metadata-rich rows, touch text for reading messages. Chatter follows the Layout rules. |
| POS | Keep 56 px touch controls, 4:3 product images and 380 px basket at ≥900 px. Below 900 keep the bottom summary, 56 px Pay target and 70dvh basket drawer. Inside the basket use 72 px Pay. Keep quantity, tax-inclusive total, connectivity, waiting, cancellation and payment results explicit. Preserve offline cash, card status checks, numpad and lock behavior. |

## Do's and Don'ts

**Do** use the smallest shared owner, real labels, paired themes, full numeric precision, visible focus, stable hit areas and descriptor-driven actions. Treat a missing state as a design gap. Check another module using the same renderer before accepting a change.

**Don't** introduce a new UI library, font service, per-screen color constants, role-specific density switches, global CSS leaks, decorative metrics, card stacks, gradients, glass, neon, emoji icons, pill-shaped buttons, hover-only tools, color-only states or animated row entrances. Never copy demo values into application data. Never modify routes, permissions, filters, workflow, saved preferences, business logic or public APIs for a visual match.

### Acceptance after approval

- [ ] Compare real screenshots at 390, 768, 1280 and 1536 px in both modes. Check reflow at 320 px, text at 200%, browser zoom at 400%, English and French labels, long records, forced colors and reduced motion.
- [ ] Exercise list search, selection, pagination, form navigation, validation, relation dialog, saving and return. Test keyboard only, touch and screen reader feedback. Check denied permissions, empty, busy, offline where supported, and request failure.
- [ ] Test custom palette, persisted mode on reload, SSR, performance style and relevant POS or Teams exceptions. Check public preview and print isolation when changing the shared theme.
- [ ] Check the relevant existing tests, browser console and network, inspect desktop and mobile captures and run `impeccable detect <url>` against the local app. Resolve regressions before handoff.
- [ ] Validate design changes with `npx @google/design.md lint DESIGN.md`. Follow the [DESIGN.md specification](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md) and [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/). A token contrast check covers only part of conformance.
