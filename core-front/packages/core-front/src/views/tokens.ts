// Design tokens — the centralized, framework-agnostic source of truth for the visual
// system (direction "B — Surfaced": subtle depth, 8px radius, compact density). Raw
// semantic scales with NO MUI dependency, consumed by buildAppTheme to produce the live
// theme. Explicit values only — renderers reference these, never magic numbers, and the
// brand palette (palette.ts, user-editable) supplies the accent + neutral anchors.
//
// PUBLIC CONTRACT: this module is re-exported from @eerp/core-front. External modules
// MAY read these tokens, but should prefer the theme (useTheme()) so user palette edits
// flow through. Treat the named token groups below as additive, stable surface.

/**
 * Neutral ramp (Slate) — the cool greys the default palette's off-white, blue-grey and
 * navy sit on, so the neutrals extend the palette rather than compete with it. Everything
 * structural the palette doesn't name (dark-mode surfaces, disabled text) comes from here.
 */
export const neutral = {
  0: '#FFFFFF',
  50: '#F8FAFC',
  100: '#F1F5F9',
  200: '#E2E8F0',
  300: '#CBD5E1',
  400: '#94A3B8',
  500: '#64748B',
  600: '#475569',
  700: '#334155',
  800: '#1E293B',
  900: '#0F172A',
} as const

/**
 * Paired ERP semantic roles (DESIGN.md `colors`), transcribed verbatim: every
 * role in `light` has a counterpart in `dark`, with hyphenated keys preserved
 * (`primary-hover`, `on-primary`, …). Light and dark are peers: never invert
 * or blend one into the other; resolve a role against the active mode.
 * The historical `neutral` ramp and `status` below stay exported for
 * compatibility; new ERP surfaces should use these roles.
 */
export const erpColors = {
  light: {
    canvas: '#F5F4F0',
    surface: '#FFFFFF',
    raised: '#FFFFFF',
    subtle: '#EEEDE8',
    ink: '#202622',
    secondary: '#505852',
    divider: '#DADBD4',
    outline: '#707972',
    primary: '#00665E',
    'primary-hover': '#00554F',
    'primary-pressed': '#00423E',
    'on-primary': '#FFFFFF',
    hover: '#F3F4EF',
    selected: '#D9F0EA',
    'on-selected': '#004E48',
    focus: '#005DAB',
    neutral: '#47514C',
    'neutral-bg': '#ECEEEB',
    info: '#19577F',
    'info-bg': '#E4F1FB',
    success: '#206334',
    'success-bg': '#E3F3DF',
    warning: '#7A4900',
    'warning-bg': '#FFF0CE',
    error: '#A12830',
    'error-bg': '#FDE8E7',
    scrim: '#151D1C66',
    shadow: '#151D1C26',
  },
  dark: {
    canvas: '#191C1B',
    surface: '#222624',
    raised: '#2B302D',
    subtle: '#303531',
    ink: '#F5F4ED',
    secondary: '#C0C7BD',
    divider: '#414842',
    outline: '#959F96',
    primary: '#77D6C5',
    'primary-hover': '#94E4D4',
    'primary-pressed': '#5DC3B1',
    'on-primary': '#092D2A',
    hover: '#2B312D',
    selected: '#164641',
    'on-selected': '#B7F6E8',
    focus: '#92CAFF',
    neutral: '#D7DCD6',
    'neutral-bg': '#383F3B',
    info: '#AAD9FF',
    'info-bg': '#203D52',
    success: '#ACE5A4',
    'success-bg': '#24442D',
    warning: '#FFD38A',
    'warning-bg': '#4F3716',
    error: '#FFB9B7',
    'error-bg': '#55292D',
    scrim: '#080D0CA6',
    shadow: '#080D0C66',
  },
} as const

export type ErpColors = Record<keyof typeof erpColors.light, string>

/**
 * Status colors. Kept distinct from the brand accent and tuned so MUI's auto-contrast
 * (contrastThreshold raised to 4.5 in the theme) picks an AA-compliant text color.
 * `success` is the light ERP success role (the default palette's successGreen).
 */
export const status = {
  success: erpColors.light.success,
  warning: '#B45309', // amber-700 — AA under white text, unlike amber-600
  error: '#DC2626', // red-600
  info: '#0369A1', // sky-700
} as const

/** Corner radii (DESIGN.md `rounded`). md (6) is the default control radius. */
export const radius = {
  sm: 4,
  md: 6,
  lg: 8,
  pill: 9999,
} as const

/**
 * Elevation tier. DESIGN.md Elevation: a flat working plane with no resting
 * shadows, so `card` is `none` and resting surfaces separate by divider.
 * `overlay` for floating menus/popovers/dialogs, `header` for the app-bar
 * hairline. Shadows are Deep-Ocean-tinted (not pure black).
 */
export const elevation = {
  none: 'none',
  card: 'none',
  // Light-mode form of the single DESIGN.md overlay shadow (0 8px 24px 0 with
  // the `shadow` role); buildAppTheme substitutes the active mode's shadow.
  overlay: '0 8px 24px 0 rgba(21, 29, 28, 0.15)',
  header: '0 1px 0 0 rgba(15,23,42,0.08)',
} as const

/** Font stack (DESIGN.md `typography`): local system UI only, no downloaded type. */
export const fontFamily = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
export const fontFamilyMono =
  "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

/**
 * Type scale (DESIGN.md `typography`), mapped onto the existing MUI variant
 * names so consumers keep their current variant values: h1/h2/h3 directly,
 * h4 is the existing page-title slot and renders at the h1 scale, body1 is
 * `body`, body2/caption are `helper`, subtitle2 is `label`, h5/subtitle1 are
 * `h3` and h6 is `action`. Semantic heading levels stay explicit at callers
 * (component prop), never inferred from the variant. `tabularNums` is applied
 * to numeric data surfaces (grid cells, number inputs) so figures align.
 */
export const typeScale = {
  h1: { fontSize: '1.5rem', lineHeight: '2rem', fontWeight: 700, letterSpacing: '-0.02em' },
  h2: { fontSize: '1.125rem', lineHeight: '1.5rem', fontWeight: 700, letterSpacing: '-0.01em' },
  h3: { fontSize: '1rem', lineHeight: '1.5rem', fontWeight: 600, letterSpacing: '0em' },
  h4: { fontSize: '1.5rem', lineHeight: '2rem', fontWeight: 700, letterSpacing: '-0.02em' },
  h5: { fontSize: '1rem', lineHeight: '1.5rem', fontWeight: 600, letterSpacing: '0em' },
  h6: { fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 600, letterSpacing: '0em' },
  subtitle1: { fontSize: '1rem', lineHeight: '1.5rem', fontWeight: 600, letterSpacing: '0em' },
  subtitle2: { fontSize: '0.8125rem', lineHeight: '1.125rem', fontWeight: 600, letterSpacing: '0em' },
  body1: { fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 400, letterSpacing: '0em' },
  body2: { fontSize: '0.8125rem', lineHeight: '1.125rem', fontWeight: 400, letterSpacing: '0em' },
  caption: { fontSize: '0.8125rem', lineHeight: '1.125rem', fontWeight: 400, letterSpacing: '0em' },
} as const

/** Numeric figures align in columns; used by grid cells + number inputs. */
export const tabularNums = 'tabular-nums' as const

/**
 * Layout constants (px). The base spacing UNIT stays MUI's 8px grid — use theme.spacing(n);
 * these are the few named, non-derivable measures the renderers need.
 */
export const layout = {
  /** Max width of a single-column data-entry form. */
  formMaxWidth: 560,
  /** Max width of the home launcher grid. */
  homeMaxWidth: 920,
  /** Max width of hub, dashboard and catalog pages. */
  hubMaxWidth: 1080,
  /** Max width of a simple single-column form without chatter or wide widgets. */
  simpleFormMaxWidth: 820,
  /** Max readable width for centered page content. */
  contentMaxWidth: 1280,
  /** Compact grid row height (px) for data density. */
  gridRowHeight: 40,
  gridHeaderHeight: 36,
  /** Touch grid heights (px): phone width or a coarse pointer (DESIGN.md Data tables and trees). */
  gridTouchRowHeight: 48,
  gridTouchHeaderHeight: 44,
  /** Page-content inset — applied once, around everything except the fixed top bar
   * (RootLayout), so no view (list, form, dashboard, settings) ever touches or crosses
   * the screen edge. Fixed px per breakpoint (DESIGN.md Layout): `pageInsetPhone`
   * below 600, `pageInsetTablet` from 600, `pageInsetX`/`pageInsetY` from 1200.
   * Horizontal is the one an overflowing child (e.g. Graph's canvas) must never
   * be allowed to escape. */
  pageInsetX: '24px',
  pageInsetY: '24px',
  /** Page inset on a phone (below `phoneMaxWidth`). */
  pageInsetPhone: '12px',
  /** Page inset from `phoneMaxWidth` (600) up to the `lg` breakpoint (1200). */
  pageInsetTablet: '16px',
  /** "Phone" boundary (px), pinned to MUI's `sm` breakpoint (600) so the CSS side
   * (`sx` breakpoint values, which keep using `xs`/`sm` directly) and the JS side can
   * never drift apart. The ONE named number for JavaScript phone-width branches —
   * components that must change their render TREE below phone width (e.g. Graph's
   * single-column projection) compare their own measured container width against this;
   * anything expressible as pure CSS uses `sx` breakpoints instead
   * (docs/roadmaps/responsive-displays.md, Architecture decisions 1–2). */
  phoneMaxWidth: 600,
  /** Viewport threshold (px) for a cluster of small-screen simplifications
   * (docs/roadmaps/responsive-displays.md): the landing menu's tiles grow
   * instead of shrinking (Menu.tsx), the form Save button drops its label to
   * an icon, and a form's status breadcrumb (`status-bar.tsx`) shows only
   * the current step. All three are pure CSS (`sx`'s raw
   * `@media (min-width:${mobileBreakpoint}px)` key) — nothing here changes a
   * render TREE, so this is deliberately a second, independent number from
   * `phoneMaxWidth` (which IS a JS branch point, pinned to MUI's own `sm`)
   * rather than reusing it at a different value. Set to the same 768 as
   * `topBarCompactWidth` by design — both are "phone mode" starts to this
   * app's own responsive scale — but kept as its own token rather than
   * merged into one, the same posture `phoneMaxWidth` already takes: these
   * three simplifications and the top bar's own compact layout are free to
   * diverge again later without one changing the other. */
  mobileBreakpoint: 768,
  /** Container-query threshold (px) below which a form's two-column group
   * (`LayoutContainerNode.columns`) collapses to one. Deliberately a CSS
   * CONTAINER query keyed off this width, never a viewport media query: the
   * same `LayoutForm` renders both the full-width form page and the relation
   * wizard's dialog content, each measured against its own container rather
   * than the viewport (docs/roadmaps/responsive-displays.md, Architecture
   * decision 3) — a narrow wizard (small screens, or `wizardWideWidth` on a
   * viewport just past `wizardWideBreakpoint`) collapses to one column like
   * any other narrow container; a wide one gets the same two-up layout the
   * full page does. */
  formTwoColumnMinWidth: 640,
  /** Relation wizard dialog width (docs/roadmaps/field-widgets.md): 95% of the
   * viewport by default — a fixed `sm`/552px cap read as cramped for a real
   * search grid or creation form — narrowing to a more comfortable 75% once
   * the viewport is wide enough (`wizardWideBreakpoint`) that 95% would
   * otherwise stretch edge-to-edge. */
  wizardWidth: '95%',
  wizardWideWidth: '75%',
  wizardWideBreakpoint: 1200,
  /** List search bar (search-bar.tsx): capped at a comfortable reading width
   * on wide screens, widening to 95% of its own container once the screen
   * narrows past `searchBarNarrowBreakpoint` — the bar otherwise reads as
   * cramped on a phone-width screen. A plain viewport media query, not a
   * container query: TreeRenderer (where the bar lives) is always the full
   * page width, never re-embedded in a narrower container the way
   * `LayoutForm` is (the reason the wizard tokens above stay percentage-based
   * against their own Dialog rather than the viewport). */
  searchBarMaxWidth: 450,
  searchBarNarrowWidth: '95%',
  searchBarNarrowBreakpoint: 720,
  /** Viewport width (px) below which the top bar (`AppTopBar.tsx`) switches to
   * its compact "phone" layout — a plain viewport media query, like
   * `chatterBreakpoint`, since the fixed top bar always spans the full
   * viewport. Two independent pieces read this SAME threshold, so they
   * always flip together:
   *   - The breadcrumb collapses to ONE bare icon button — a trail-summary
   *     icon (opens every visited crumb as a vertical Menu, current page
   *     non-clickable, its own first line still the "Menu"/home entry) with
   *     no text label and no separate home button beside it, instead of MUI
   *     Breadcrumbs' own count-based collapse (which still lays the visible
   *     crumbs out horizontally) or the wide layout's "icon + current page
   *     title" pairing.
   *   - CompanySwitcher drops its company-name text, showing only the
   *     building icon.
   * Kept as its own token rather than read off `mobileBreakpoint` directly
   * (both are 768 — the iPad portrait boundary many responsive scales
   * already treat as the phone/tablet line, this app's own "phone mode"
   * start) — see `mobileBreakpoint`'s own doc comment for why they stay two
   * names sharing one value instead of one shared constant. */
  topBarCompactWidth: 768,
  /** Form chatter panel (chatter-panel.tsx): a resizable side panel to the
   * RIGHT of the form on a wide screen, stacked full-width BELOW it once the
   * viewport narrows past `chatterBreakpoint` — a plain viewport media query
   * (the panel sits beside the whole form page, never re-embedded in a
   * narrower container the way `LayoutForm` is). `chatterWidthDefault` seeds
   * `useUiStore.chatterWidth` the first time a user ever sees the panel;
   * `chatterWidthMin`/`Max` clamp its drag-resize handle.
   */
  chatterBreakpoint: 1500,
  chatterWidthDefault: 360,
  chatterWidthMin: 280,
  chatterWidthMax: 640,
} as const

/**
 * Motion (DESIGN.md Motion and micro-interaction): foreground/fill state
 * changes (120 ms, ease-out), overlay enter (160 ms, ease-out) / exit
 * (120 ms, ease-in), and snappy tactile press/icon cues (100 ms / 160 ms,
 * cubic-bezier(0.22, 1, 0.36, 1)) in pretty mode only. No staggered entrance,
 * looping decoration or hover displacement; focus, typing, selection and
 * validation respond immediately. The theme collapses it under
 * prefers-reduced-motion and the "performance" UI style collapses it to
 * 0.01 ms with Fade overlays while keeping status text, final positions and
 * completion handlers. `short`/`standard` alias state and `page` aliases enter.
 */
export const motion = {
  duration: { state: 120, press: 100, short: 120, standard: 120, enter: 160, exit: 120, page: 160 },
  easing: 'ease-out',
  easingEnter: 'ease-out',
  easingExit: 'ease-in',
  easingSnappy: 'cubic-bezier(0.22, 1, 0.36, 1)',
} as const

/** Convert a hex color to an rgba() string (used for focus rings / tints). */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '')
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h
  const r = parseInt(full.slice(0, 2), 16)
  const g = parseInt(full.slice(2, 4), 16)
  const b = parseInt(full.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** A 3px focus ring in the given color — the centralized visible-focus indicator. */
export function focusRing(color: string): string {
  return `0 0 0 3px ${withAlpha(color, 0.4)}`
}
