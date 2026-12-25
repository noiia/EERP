'use client'
import Fade from '@mui/material/Fade'
import Grow from '@mui/material/Grow'
import { createTheme, type Theme } from '@mui/material/styles'
import { DEFAULT_PALETTE, isHexColor, type BrandColorKey, type ThemePalette } from './palette'
import type { ThemeMode, UiStyle } from './ui-store'
import {
  elevation,
  erpColors,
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
  uiStyle: UiStyle = 'pretty',
): Theme {
  const isLight = mode === 'light'
  const overlayTransition = uiStyle === 'performance' ? Fade : Grow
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
    // Every MUI transition takes its timing from the DESIGN.md motion tokens:
    // state changes 120 ms ease-out, overlays enter 160 ms ease-out and exit
    // 120 ms ease-in (Grow in pretty mode, opacity-only Fade in performance).
    transitions: {
      duration: {
        shortest: motion.duration.state,
        shorter: motion.duration.state,
        short: motion.duration.state,
        standard: motion.duration.state,
        complex: motion.duration.enter,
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
  // The one overlay shadow (DESIGN.md Elevation): 0 8px 24px 0 with the
  // active mode's `shadow` role, on floating menus, temporary drawers and
  // dialogs only. Modal surfaces add the single `scrim` backdrop below.
  const overlayShadow = `0 8px 24px 0 ${resolved.shadow}`
  // The one keyboard-focus treatment (DESIGN.md Controls and keyboard): a 2 px
  // solid focus outline with a 2 px surface gap, drawn independently of any
  // border or shadow so a focused invalid control keeps its error border.
  const focusOutline = { outline: `2px solid ${focusColor}`, outlineOffset: 2 }

  // Component layer: defaults + overrides that express the system. Renderers stay dumb;
  // these make stock MUI surfaces consistent (surface, focus, density) without per-screen CSS.
  // Radii are explicit px per DESIGN.md Shapes: 4 badges/checks, 6 fields/buttons/menus,
  // 8 work surfaces and dialogs. Focus uses the outline above, never `focusRing`
  // (kept in tokens.ts as a compatibility helper for existing callers).
  theme.components = {
    MuiCssBaseline: {
      styleOverrides: {
        // Visible focus for keyboard users everywhere (WCAG 2.4.7).
        ':focus-visible': {
          outline: `2px solid ${focusColor}`,
          outlineOffset: 2,
          borderRadius: radius.sm,
        },
        // Forced colors: keep the system's own outline instead of the theme color.
        // A bare `*:focus-visible` key is the globally valid form here (MUI docs):
        // `&:` nested in a bare @media has no parent selector to resolve against.
        '@media (forced-colors: active)': {
          '*:focus-visible': {
            outline: '2px solid Highlight',
            outlineOffset: 2,
          },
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
        rounded: { borderRadius: 8 },
        outlined: { borderColor: theme.palette.divider },
      },
    },
    MuiCard: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: {
          border: surfaceBorder,
          borderRadius: 8,
          // Flat resting plane: no resting shadow (DESIGN.md Elevation).
          boxShadow: elevation.card,
        },
      },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: {
          minHeight: 36,
          padding: '6px 16px',
          borderRadius: 6,
          fontSize: '0.875rem',
          '&.Mui-focusVisible': { ...focusOutline, boxShadow: 'none' },
          // Disabled actions stay distinct from read-only data (full ink):
          // subtle fill, secondary text, no active border or pointer response.
          '&.Mui-disabled': {
            backgroundColor: resolved.subtle,
            color: theme.palette.text.secondary,
            boxShadow: 'none',
            borderColor: 'transparent',
          },
          '@media (pointer: coarse)': { minHeight: 44 },
        },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: {
          width: 32,
          height: 32,
          padding: 4,
          '&.Mui-focusVisible': focusOutline,
          '@media (pointer: coarse)': { width: 44, height: 44 },
        },
      },
    },
    MuiTextField: {
      defaultProps: { size: 'small', variant: 'outlined' },
    },
    // Read-only form fields render as MUI "disabled". In both modes a read-only
    // value (a line's unit price, a computed total) reads in the full ink role
    // on a subtle fill, including WebkitTextFillColor, with its label in the
    // normal label color. Disabled BUTTONS use the distinct disabled treatment
    // above, so they don't look clickable or read-only.
    MuiInputBase: {
      styleOverrides: {
        root: {
          '&.Mui-focused': focusOutline,
          // The wrapper owns the keyboard focus outline; suppress the global
          // :focus-visible outline on inner native inputs so borders never double up.
          '& input:focus-visible, & textarea:focus-visible, & .MuiSelect-select:focus-visible': {
            outline: 'none',
          },
          '&.Mui-disabled': { color: resolved.ink, backgroundColor: resolved.subtle },
          '& .MuiInputBase-input.Mui-disabled': {
            color: resolved.ink,
            WebkitTextFillColor: resolved.ink,
          },
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          minHeight: 40,
          borderRadius: 6,
          backgroundColor: resolved.surface,
          '&.Mui-disabled': { backgroundColor: resolved.subtle },
          '&.Mui-focused': focusOutline,
          // Keep the resting outline subtle when focused (non-error) so MUI's
          // 2 px primary border never stacks inside the 2 px focus outline.
          '&.Mui-focused:not(.Mui-error) .MuiOutlinedInput-notchedOutline': {
            borderWidth: 1,
            borderColor: resolved.outline,
          },
          // Focus is drawn last and independently: the error border (set by
          // MUI from palette.error) is never replaced by the focus outline.
          '&.Mui-error.Mui-focused': focusOutline,
        },
      },
    },
    MuiFormLabel: {
      styleOverrides: { root: { '&.Mui-disabled': { color: theme.palette.text.secondary } } },
    },
    // Floating outlined labels sit directly across the top border where the
    // 2 px outer focus outline passes; mask behind the shrunk label with the
    // active plane so the focus line breaks cleanly around the label text.
    MuiInputLabel: {
      styleOverrides: {
        outlined: {
          '&.MuiInputLabel-shrink': {
            zIndex: 1,
            padding: '0 4px',
            marginLeft: '-4px',
            backgroundColor: resolved.canvas,
            '.MuiPaper-root &, .MuiTableContainer-root &': {
              backgroundColor: resolved.surface,
            },
          },
        },
      },
    },
    // A disabled FormControlLabel is a label, not a read-only value: full ink
    // is reserved for disabled input values (MuiInputBase above), so the
    // label keeps the secondary disabled treatment like MuiFormLabel.
    // Switches shrunk their root padding to 2 px, so add an 8 px gap before
    // the label text so the track and label never collide.
    MuiFormControlLabel: {
      styleOverrides: {
        root: { '& .MuiSwitch-root': { marginRight: 8 } },
        label: { '&.Mui-disabled': { color: theme.palette.text.secondary } },
      },
    },
    MuiMenu: {
      // Menus delegate their transition to Popover; pin both explicitly so
      // pretty uses Grow and performance uses Fade.
      defaultProps: {
        slots: { transition: overlayTransition },
        transitionDuration: { enter: motion.duration.enter, exit: motion.duration.exit },
      },
      styleOverrides: {
        paper: { borderRadius: 6, boxShadow: overlayShadow },
      },
    },
    MuiPopover: {
      // Pretty mode grows overlays subtly; performance falls back to Fade.
      defaultProps: {
        slots: { transition: overlayTransition },
        transitionDuration: { enter: motion.duration.enter, exit: motion.duration.exit },
      },
      styleOverrides: {
        paper: { borderRadius: 6, boxShadow: overlayShadow },
      },
    },
    MuiBackdrop: {
      styleOverrides: {
        // Non-modal menus and popovers render an invisible click-away backdrop:
        // only visible modal scrims take the scrim tint (DESIGN.md Elevation).
        root: {
          '&:not(.MuiBackdrop-invisible)': { backgroundColor: resolved.scrim },
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        // The 360 px temporary-drawer width applies only to side anchors.
        // Top/bottom papers stretch full width (left: 0; right: 0 in MUI's
        // anchor variants), so an unconditional width would shrink them.
        paper: {
          maxWidth: 'calc(100vw - 32px)',
          boxShadow: overlayShadow,
          '.MuiDrawer-anchorLeft &': { width: 360 },
          '.MuiDrawer-anchorRight &': { width: 360 },
        },
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          minHeight: 36,
          padding: '6px 12px',
          fontSize: '0.875rem',
          '&.Mui-focusVisible': focusOutline,
          '@media (pointer: coarse)': { minHeight: 44 },
        },
      },
    },
    MuiSwitch: {
      defaultProps: { size: 'small' },
      styleOverrides: {
        // DESIGN.md Controls and keyboard: 36 x 20 px track, 16 px thumb,
        // primary fill when on, outlined track when off. MUI's `small`
        // variant is 26 x 10 px (root padding 7, switchBase padding 4,
        // travel 16 px), so the track box is set explicitly instead of
        // inheriting it: root padding 2 puts the 36 x 20 track at (2, 2),
        // switchBase padding 4 puts the thumb 2 px inside the track, and
        // travel is 36 - 16 - 2 * 2 = 16 px, ending 2 px from the far edge.
        // On coarse pointers the root padding grows to 12 (60 x 44 px hit
        // area) and switchBase padding to 14, keeping the same 2 px insets.
        root: {
          padding: 2,
          // Keep the focus outline on the switch root (never clipped by its
          // overflow: hidden) and suppress the hidden native input's outline.
          '&:has(.Mui-focusVisible), &:has(input:focus-visible)': {
            ...focusOutline,
            borderRadius: 12,
          },
          '& input:focus-visible': { outline: 'none' },
          '& .MuiSwitch-switchBase': {
            padding: 4,
            '&.Mui-checked': { transform: 'translateX(16px)' },
            '@media (pointer: coarse)': { padding: 14 },
          },
          '& .MuiSwitch-thumb': { width: 16, height: 16 },
          '& .MuiSwitch-switchBase.Mui-checked .MuiSwitch-thumb': {
            backgroundColor: theme.palette.primary.contrastText,
          },
          '& .MuiSwitch-track': {
            width: 36,
            height: 20,
            // The track is the root's only in-flow flex item: never let it
            // shrink below the contract when the root padding grows.
            flexShrink: 0,
            boxSizing: 'border-box',
            borderRadius: 10,
            border: `1px solid ${resolved.outline}`,
            backgroundColor: resolved.subtle,
            opacity: 1,
          },
          '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': {
            backgroundColor: theme.palette.primary.main,
            borderColor: theme.palette.primary.main,
            opacity: 1,
          },
          // The small variant pins the root to 40 x 24, so the coarse hit
          // area needs explicit width/height as well as padding: 60 x 44.
          '@media (pointer: coarse)': { width: 60, height: 44, padding: 12 },
        },
      },
    },
    MuiCheckbox: {
      styleOverrides: {
        root: {
          '& svg': { width: 18, height: 18 },
          '& input:focus-visible': { outline: 'none' },
          '&.Mui-focusVisible': focusOutline,
          '@media (pointer: coarse)': { padding: 13 },
        },
      },
    },
    MuiRadio: {
      styleOverrides: {
        root: {
          '& svg': { width: 18, height: 18 },
          '& input:focus-visible': { outline: 'none' },
          '&.Mui-focusVisible': focusOutline,
          '@media (pointer: coarse)': { padding: 13 },
        },
      },
    },
    MuiTabs: {
      styleOverrides: {
        indicator: { height: 2, backgroundColor: theme.palette.primary.main },
      },
    },
    MuiTab: {
      styleOverrides: {
        root: {
          minHeight: 36,
          padding: '0 12px',
          fontSize: '0.875rem',
          textTransform: 'none',
          '&.Mui-focusVisible': focusOutline,
          '&.Mui-selected': { color: theme.palette.primary.main },
        },
      },
    },
    MuiAlert: {
      styleOverrides: { root: { borderRadius: 6 } },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          height: 32,
          borderRadius: 4,
          fontSize: '0.8125rem',
          '&.Mui-focusVisible': focusOutline,
        },
        sizeSmall: {
          height: 24,
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: {
          height: 40,
          padding: '6px 12px',
          fontSize: '0.875rem',
          '@media (pointer: coarse)': { height: 48 },
        },
        head: { height: 36, fontSize: '0.8125rem', fontWeight: 600 },
      },
    },
    MuiAppBar: {
      // The top bar carries the structural secondary tone (ink in light, surface in dark), hairline shadow.
      defaultProps: { color: 'secondary', elevation: 0 },
      styleOverrides: { root: { boxShadow: elevation.header } },
    },
    MuiDialog: {
      // Pretty mode grows dialogs subtly; performance falls back to Fade.
      defaultProps: { slots: { transition: overlayTransition } },
      styleOverrides: {
        paper: { borderRadius: 8, boxShadow: overlayShadow },
        // The default (sm) width is the 480 px standard dialog; explicit
        // maxWidth props (xs/md/lg, maxWidth={false} wizards) keep theirs.
        paperWidthSm: { maxWidth: 480 },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        // Surface text on ink, helper type, 8 px padding, 4 px radius.
        tooltip: {
          borderRadius: 4,
          padding: '8px',
          fontSize: '0.8125rem',
          backgroundColor: resolved.ink,
          color: resolved.canvas,
        },
      },
    },
  }

  return theme
}

// Re-export the layout tokens renderers reach for, so a renderer importing the theme
// module gets both in one place.
export { layout as themeLayout }
