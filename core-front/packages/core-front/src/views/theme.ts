'use client'
import Grow from '@mui/material/Grow'
import { createTheme, type Theme } from '@mui/material/styles'
import { DEFAULT_PALETTE, isHexColor, type BrandColorKey, type ThemePalette } from './palette'
import type { ThemeMode } from './ui-store'
import {
  elevation,
  erpColors,
  focusRing,
  fontFamily,
  layout,
  motion,
  neutral,
  radius,
  typeScale,
  type ErpColors,
} from './tokens'
import { contrastRatio } from './zone-palette'

// ERP themes carry their resolved paired roles on `theme.erp`; plain MUI themes
// (tests, the public site, non-ERP contexts) have no such marker.
declare module '@mui/material/styles' {
  interface Theme {
    erp?: ErpColors
  }
  interface ThemeOptions {
    erp?: ErpColors
  }
}

// Turns a brand `ThemePalette` into a concrete MUI theme by composing the centralized
// design tokens (tokens.ts). This is the single place that maps brand colors + tokens
// onto MUI's semantic surface, so the rest of the app (and external modules) just consume
// `theme.*` and inherit the system automatically — change the engine, not the instances.
//
// Resolution (DESIGN.md, Colors): start from the active mode's paired roles and map
// only custom (edited away from DEFAULT_PALETTE) brand colors onto their roles.
// Surfaces are validated first, then foregrounds against the resolved surfaces; a
// failing role is restored alone to the mode default and the rest are rechecked.
// Corrections are render-only: the input palette is never mutated and never written
// back to preferences, so the server render, the hydration render and the settled
// theme all resolve the same stored palette identically.
// - goBlue → primary, deepOcean → light ink / dark surface anchor,
//   softWhite → light canvas, steelGrey → light secondary,
//   successGreen → success. Unmodified roles always use the active mode.
// - The focus ring uses the `focus` role, not the primary.

// The six backgrounds a foreground may sit on (DESIGN.md contrast budget).
const SURFACES = ['canvas', 'surface', 'raised', 'subtle', 'hover', 'selected'] as const

/** A valid hex color, shorthand expanded to six digits (contrastRatio needs six). */
function expandHex(value: string): string {
  const digits = value.slice(1)
  return digits.length === 3 ? `#${digits.split('').map((c) => c + c).join('')}` : value
}

/** Mix a six-digit hex toward white by `factor` (MUI `lighten`, which returns rgb()). */
function lightenHex(hex: string, factor: number): string {
  const channel = (index: number) =>
    Math.round(parseInt(hex.slice(1 + 2 * index, 3 + 2 * index), 16) + (255 - parseInt(hex.slice(1 + 2 * index, 3 + 2 * index), 16)) * factor)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(0)}${channel(1)}${channel(2)}`
}

function passesOnSurfaces(color: string, resolved: ErpColors): boolean {
  return SURFACES.every((bg) => contrastRatio(color, resolved[bg]) >= 4.5)
}

/** A surface candidate is safe when the mode's default text and non-text roles pass on it. */
function passesAsSurface(candidate: string, base: ErpColors): boolean {
  return (
    (['ink', 'secondary', 'primary', 'error'] as const).every(
      (fg) => contrastRatio(base[fg], candidate) >= 4.5,
    ) && (['outline', 'focus'] as const).every((fg) => contrastRatio(base[fg], candidate) >= 3)
  )
}

function resolveErpColors(editedPalette: ThemePalette, mode: ThemeMode): ErpColors {
  const isLight = mode === 'light'
  const base = erpColors[mode]
  const resolved: ErpColors = { ...base }

  const custom = (key: BrandColorKey): string | undefined => {
    const value = editedPalette?.[key]
    if (typeof value !== 'string' || !isHexColor(value)) return undefined
    const expanded = expandHex(value)
    // A value equal (case-insensitively) to the shipped default was never chosen:
    // the active mode's paired role applies, not the light default in dark mode.
    return expanded.toLowerCase() === DEFAULT_PALETTE[key].toLowerCase() ? undefined : expanded
  }

  // Surfaces first: the light canvas, then the dark surface anchor. A failing
  // surface falls back to the mode default before any foreground is judged.
  if (isLight) {
    const canvas = custom('softWhite')
    if (canvas && passesAsSurface(canvas, base)) resolved.canvas = canvas
  } else {
    const surface = custom('deepOcean')
    if (surface && passesAsSurface(surface, base)) resolved.surface = surface
  }

  // Foregrounds, rechecked against the resolved surfaces. Only a failing role
  // is restored; safe custom colors survive beside a restored neighbour.
  if (isLight) {
    const ink = custom('deepOcean')
    if (ink && passesOnSurfaces(ink, resolved)) resolved.ink = ink
    const secondary = custom('steelGrey')
    if (secondary && passesOnSurfaces(secondary, resolved)) resolved.secondary = secondary
  }
  const success = custom('successGreen')
  if (
    success &&
    passesOnSurfaces(success, resolved) &&
    contrastRatio(success, resolved['success-bg']) >= 4.5
  ) {
    resolved.success = success
  }

  const primary = custom('goBlue')
  if (primary) {
    if (isLight) {
      if (passesOnSurfaces(primary, resolved) && contrastRatio(resolved['on-primary'], primary) >= 4.5) {
        resolved.primary = primary
      }
    } else {
      // Keep the historical lightening, but only when a step passes every check;
      // otherwise the dark primary role is the safe pair.
      for (let step = 0; step <= 8; step++) {
        const candidate = step === 0 ? primary : lightenHex(primary, step * 0.1)
        if (passesOnSurfaces(candidate, resolved) && contrastRatio(resolved['on-primary'], candidate) >= 4.5) {
          resolved.primary = candidate
          break
        }
      }
    }
  }
  return resolved
}

export function buildAppTheme(
  editedPalette: ThemePalette = DEFAULT_PALETTE,
  mode: ThemeMode = 'light',
): Theme {
  const isLight = mode === 'light'
  // A slot being typed in Settings (empty, "#12"…) would make createTheme throw and
  // take every page down: resolveErpColors treats it as unmodified, never as a color.
  const resolved = resolveErpColors(editedPalette, mode)

  const theme = createTheme({
    // Raise the contrast threshold so MUI picks the higher-contrast text on each palette
    // color — this is the centralized AA fix for the semantic slots.
    palette: {
      mode,
      contrastThreshold: 4.5,
      primary: { main: resolved.primary, contrastText: resolved['on-primary'] },
      secondary: { main: isLight ? resolved.ink : resolved.surface, contrastText: '#FFFFFF' },
      success: { main: resolved.success },
      error: { main: resolved.error },
      warning: { main: resolved.warning },
      info: { main: resolved.info },
      background: { default: resolved.canvas, paper: resolved.surface },
      text: {
        primary: resolved.ink,
        secondary: resolved.secondary,
        disabled: isLight ? neutral[400] : neutral[600],
      },
      divider: resolved.divider,
      action: {
        hover: resolved.hover,
        selected: resolved.selected,
        disabled: isLight ? neutral[400] : neutral[600],
        disabledBackground: resolved.subtle,
        active: resolved.ink,
      },
    },
    shape: { borderRadius: radius.md },
    typography: {
      fontFamily,
      fontSize: 14,
      ...typeScale,
      button: { fontSize: '0.875rem', lineHeight: 1.5, fontWeight: 600, textTransform: 'none' },
    },
    // Every MUI transition (dialogs, menus, popovers, snackbars, collapses, tooltips)
    // takes its timing from the motion tokens, so appearing/disappearing feels the same
    // everywhere: decelerate in, accelerate out.
    transitions: {
      duration: {
        shortest: motion.duration.short,
        shorter: motion.duration.short + 30,
        short: motion.duration.standard - 20,
        standard: motion.duration.standard,
        complex: motion.duration.page,
        enteringScreen: motion.duration.enter,
        leavingScreen: motion.duration.exit,
      },
      easing: {
        easeInOut: motion.easing,
        easeOut: motion.easingEnter,
        easeIn: motion.easingExit,
        sharp: motion.easing,
      },
    },
  })

  theme.erp = resolved

  const focusColor = resolved.focus
  const surfaceBorder = `1px solid ${theme.palette.divider}`

  // Component layer: defaults + overrides that express the system. Renderers stay dumb;
  // these make stock MUI surfaces consistent (surface, focus, density) without per-screen CSS.
  theme.components = {
    MuiCssBaseline: {
      styleOverrides: {
        // Visible focus for keyboard users everywhere (WCAG 2.4.7).
        ':focus-visible': {
          outline: `2px solid ${focusColor}`,
          outlineOffset: 2,
          borderRadius: radius.sm,
        },
        // Honor reduced-motion: collapse animations/transitions/smooth-scroll.
        '@media (prefers-reduced-motion: reduce)': {
          '*, *::before, *::after': {
            animationDuration: '0.01ms !important',
            animationIterationCount: '1 !important',
            transitionDuration: '0.01ms !important',
            scrollBehavior: 'auto !important',
          },
        },
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        rounded: { borderRadius: radius.md },
        outlined: { borderColor: theme.palette.divider },
      },
    },
    MuiCard: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: {
          border: surfaceBorder,
          borderRadius: radius.md,
          boxShadow: elevation.card,
        },
      },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: {
          borderRadius: radius.sm,
          '&.Mui-focusVisible': { boxShadow: focusRing(focusColor) },
        },
      },
    },
    MuiTextField: {
      defaultProps: { size: 'small', variant: 'outlined' },
    },
    // Read-only form fields render as MUI "disabled". In dark mode text.disabled
    // (neutral[600]) all but vanishes on the dark surfaces, so a read-only value
    // (a line's unit price, a computed total) reads in the dark ink role instead
    // and its label in the normal label color. Light mode keeps MUI's own. Disabled
    // BUTTONS still use text.disabled, so they don't look clickable.
    ...(isLight
      ? {}
      : {
          MuiInputBase: {
            styleOverrides: {
              root: {
                '&.Mui-disabled': { color: resolved.ink },
                '& .MuiInputBase-input.Mui-disabled': { WebkitTextFillColor: resolved.ink },
              },
            },
          },
          MuiFormLabel: {
            styleOverrides: { root: { '&.Mui-disabled': { color: theme.palette.text.secondary } } },
          },
          MuiFormControlLabel: {
            styleOverrides: { label: { '&.Mui-disabled': { color: resolved.ink } } },
          },
        }),
    MuiAlert: {
      styleOverrides: { root: { borderRadius: radius.sm } },
    },
    MuiAppBar: {
      // The top bar carries the structural secondary tone (ink in light, surface in dark), hairline shadow.
      defaultProps: { color: 'secondary', elevation: 0 },
      styleOverrides: { root: { boxShadow: elevation.header } },
    },
    MuiDialog: {
      // A dialog grows out of the page instead of only fading (and shrinks back on close).
      defaultProps: { slots: { transition: Grow } },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: { borderRadius: radius.sm, fontSize: '0.75rem' },
      },
    },
  }

  return theme
}

// Re-export the layout tokens renderers reach for, so a renderer importing the theme
// module gets both in one place.
export { layout as themeLayout }
