import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { render } from '@testing-library/react'
import { createTheme, getContrastRatio, ThemeProvider } from '@mui/material/styles'
import CssBaseline from '@mui/material/CssBaseline'
import Fade from '@mui/material/Fade'
import Grow from '@mui/material/Grow'
import Switch from '@mui/material/Switch'
import {
  DEFAULT_PALETTE,
  LEGACY_DEFAULT_PALETTE,
  PREVIOUS_DEFAULT_PALETTE,
  isHexColor,
  normalizePalette,
  type ThemePalette,
} from './palette'
import { buildAppTheme } from './theme'
import { erpColors, radius, type ErpColors } from './tokens'
import { contrastRatio } from './zone-palette'

describe('palette', () => {
  it('ships the five brand defaults', () => {
    expect(DEFAULT_PALETTE).toEqual({
      deepOcean: '#202622',
      goBlue: '#00665E',
      softWhite: '#F5F4F0',
      steelGrey: '#505852',
      successGreen: '#206334',
    })
  })

  it('sources all five defaults from the light ERP roles', () => {
    expect(DEFAULT_PALETTE).toEqual({
      deepOcean: erpColors.light.ink,
      goBlue: erpColors.light.primary,
      softWhite: erpColors.light.canvas,
      steelGrey: erpColors.light.secondary,
      successGreen: erpColors.light.success,
    })
  })

  it('retains both historical default palettes verbatim', () => {
    expect(LEGACY_DEFAULT_PALETTE).toEqual({
      deepOcean: '#1E293B',
      goBlue: '#00ADD8',
      softWhite: '#F8FAFC',
      steelGrey: '#64748B',
      successGreen: '#10B981',
    })
    expect(PREVIOUS_DEFAULT_PALETTE).toEqual({
      deepOcean: '#1A2238',
      goBlue: '#4F46E5',
      softWhite: '#F5F6FA',
      steelGrey: '#5E6B85',
      successGreen: '#0A7F5A',
    })
  })

  describe('normalizePalette', () => {
    const lowercased = (palette: ThemePalette): ThemePalette =>
      Object.fromEntries(Object.entries(palette).map(([k, v]) => [k, v.toLowerCase()])) as ThemePalette

    it.each([
      ['the slate/cyan legacy default', LEGACY_DEFAULT_PALETTE],
      ['the indigo previous default', PREVIOUS_DEFAULT_PALETTE],
    ])('upgrades a complete lowercase %s to the new default', (_label, old) => {
      expect(normalizePalette(lowercased(old))).toEqual(DEFAULT_PALETTE)
      expect(normalizePalette(old)).toEqual(DEFAULT_PALETTE)
    })

    it.each([
      ['the slate/cyan legacy default', LEGACY_DEFAULT_PALETTE],
      ['the indigo previous default', PREVIOUS_DEFAULT_PALETTE],
    ])('keeps one edited color (and every other stored color) on %s', (_label, old) => {
      const custom: ThemePalette = { ...old, goBlue: '#123456' }
      expect(normalizePalette(custom)).toEqual(custom)
    })

    it('fills missing keys with the new defaults and keeps provided colors verbatim', () => {
      expect(normalizePalette({ goBlue: '#123456' })).toEqual({ ...DEFAULT_PALETTE, goBlue: '#123456' })
      expect(normalizePalette()).toEqual(DEFAULT_PALETTE)
      expect(normalizePalette({})).toEqual(DEFAULT_PALETTE)
      expect(normalizePalette({ goBlue: '#abcdef' }).goBlue).toBe('#abcdef')
    })

    it('does not upgrade a historical palette missing a key: the gap takes the new default', () => {
      const { successGreen, ...partial } = LEGACY_DEFAULT_PALETTE
      expect(successGreen).toBe('#10B981')
      expect(normalizePalette(partial)).toEqual({ ...DEFAULT_PALETTE, ...partial })
    })

    it('falls back to the default for a non-hex slot instead of propagating it', () => {
      expect(normalizePalette({ ...DEFAULT_PALETTE, goBlue: 'not-a-color' }).goBlue).toBe(
        DEFAULT_PALETTE.goBlue,
      )
    })
  })

  it('keeps every default text color AA-readable on the page background', () => {
    const bg = DEFAULT_PALETTE.softWhite
    for (const color of [DEFAULT_PALETTE.deepOcean, DEFAULT_PALETTE.steelGrey, DEFAULT_PALETTE.goBlue]) {
      expect(getContrastRatio(color, bg)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('validates hex colors', () => {
    expect(isHexColor('#1E293B')).toBe(true)
    expect(isHexColor('#fff')).toBe(true)
    expect(isHexColor('1E293B')).toBe(false)
    expect(isHexColor('#12')).toBe(false)
    expect(isHexColor('blue')).toBe(false)
  })
})

describe('buildAppTheme', () => {
  it('falls back to the default for a cleared or half-typed color instead of throwing', () => {
    const theme = buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '', deepOcean: '#12' }, 'dark')
    expect(theme.palette.primary.main).toBe(erpColors.dark.primary)
    expect(theme.palette.background.paper).toBe(erpColors.dark.surface)
    expect(buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '' }).palette.primary.main).toBe(DEFAULT_PALETTE.goBlue)
  })

  it('falls back only in the rendered pair for an unsafe primary, keeping the stored color raw', () => {
    const input = Object.freeze({ ...DEFAULT_PALETTE, goBlue: '#abcdef' })
    const theme = buildAppTheme(input, 'light')
    expect(theme.palette.primary.main).toBe('#00665E')
    expect(theme.erp?.primary).toBe('#00665E')
    expect(input.goBlue).toBe('#abcdef')
  })

  it('uses the active-mode surface for a bare dark call', () => {
    const theme = buildAppTheme(undefined, 'dark')
    expect(theme.palette.background.paper).toBe('#222624')
    expect(theme.palette.background.default).toBe(erpColors.dark.canvas)
    expect(theme.palette.text.primary).toBe(erpColors.dark.ink)
    expect(theme.palette.text.secondary).toBe(erpColors.dark.secondary)
  })

  it('expands shorthand hex to six digits and never mutates its input', () => {
    const input = Object.freeze({ ...DEFAULT_PALETTE, goBlue: '#123' })
    expect(buildAppTheme(input, 'light').palette.primary.main).toBe('#112233')
    expect(input.goBlue).toBe('#123')
  })

  it('restores a failing custom surface first, then keeps safe foregrounds', () => {
    const theme = buildAppTheme(
      { ...DEFAULT_PALETTE, softWhite: '#000000', goBlue: '#123456' },
      'light',
    )
    expect(theme.palette.background.default).toBe(erpColors.light.canvas)
    expect(theme.palette.primary.main).toBe('#123456')
  })

  it('uses a passing custom dark surface anchor and restores a failing one', () => {
    expect(
      buildAppTheme({ ...DEFAULT_PALETTE, deepOcean: '#2B302D' }, 'dark').palette.background.paper,
    ).toBe('#2B302D')
    expect(
      buildAppTheme({ ...DEFAULT_PALETTE, deepOcean: '#abcdef' }, 'dark').palette.background.paper,
    ).toBe(erpColors.dark.surface)
  })

  it('restores only a failing foreground and keeps the other custom colors', () => {
    const theme = buildAppTheme(
      { ...DEFAULT_PALETTE, steelGrey: '#778899', goBlue: '#123456' },
      'light',
    )
    expect(theme.palette.text.secondary).toBe(erpColors.light.secondary)
    expect(theme.palette.primary.main).toBe('#123456')
  })

  it('maps a custom success in light and restores it in dark when it fails on dark surfaces', () => {
    expect(
      buildAppTheme({ ...DEFAULT_PALETTE, successGreen: '#123456' }, 'light').palette.success.main,
    ).toBe('#123456')
    expect(
      buildAppTheme({ ...DEFAULT_PALETTE, successGreen: '#123456' }, 'dark').palette.success.main,
    ).toBe(erpColors.dark.success)
  })

  it('lightens a dark primary in steps until it passes every check', () => {
    // #00ADD8 reads on the dark paper but not on the selected tint, so one
    // lightening step is kept; it now passes all six backgrounds.
    expect(buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '#00ADD8' }, 'dark').palette.primary.main).toBe(
      '#33bde0',
    )
    // A near-black primary needs all eight steps before it reads on the dark surfaces.
    expect(buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '#1a1a1a' }, 'dark').palette.primary.main).toBe(
      '#bababa',
    )
  })

  it('exposes resolved ERP roles on the theme and none on a plain theme', () => {
    const theme = buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '#123456' }, 'light')
    expect(theme.erp).toEqual({ ...erpColors.light, primary: '#123456' })
    expect(createTheme().erp).toBeUndefined()
  })

  it('maps resolved roles onto background, text, divider, action and contrastText', () => {
    const theme = buildAppTheme(DEFAULT_PALETTE, 'light')
    expect(theme.palette.background).toEqual({ default: erpColors.light.canvas, paper: erpColors.light.surface })
    expect(theme.palette.text.primary).toBe(erpColors.light.ink)
    expect(theme.palette.text.secondary).toBe(erpColors.light.secondary)
    expect(theme.palette.divider).toBe(erpColors.light.divider)
    expect(theme.palette.action?.hover).toBe(erpColors.light.hover)
    expect(theme.palette.action?.selected).toBe(erpColors.light.selected)
    expect(theme.palette.primary.contrastText).toBe(erpColors.light['on-primary'])
    expect(theme.palette.success.main).toBe(erpColors.light.success)
    expect(theme.palette.error.main).toBe(erpColors.light.error)
    expect(theme.palette.warning.main).toBe(erpColors.light.warning)
    expect(theme.palette.info.main).toBe(erpColors.light.info)
    const dark = buildAppTheme(DEFAULT_PALETTE, 'dark')
    expect(dark.palette.primary.contrastText).toBe(erpColors.dark['on-primary'])
    expect(dark.palette.success.main).toBe(erpColors.dark.success)
  })

  // The 45 DESIGN.md pairs per mode: 6 foregrounds x 6 backgrounds, 5 badge
  // pairs, 3 filled primary states and the selected text. Text needs 4.5:1;
  // outline and focus are meaningful non-text indicators and need 3:1.
  it.each(['light', 'dark'] as const)('satisfies all 45 contrast pairs in %s mode', (mode) => {
    const erp = buildAppTheme(DEFAULT_PALETTE, mode).erp as ErpColors
    const backgrounds = ['canvas', 'surface', 'raised', 'subtle', 'hover', 'selected'] as const
    const pairs: Array<[string, string, number]> = []
    for (const fg of ['ink', 'secondary', 'primary', 'error'] as const)
      for (const bg of backgrounds) pairs.push([fg, bg, 4.5])
    for (const fg of ['outline', 'focus'] as const)
      for (const bg of backgrounds) pairs.push([fg, bg, 3])
    for (const fg of ['neutral', 'info', 'success', 'warning', 'error'] as const)
      pairs.push([fg, `${fg}-bg`, 4.5])
    for (const bg of ['primary', 'primary-hover', 'primary-pressed'] as const)
      pairs.push(['on-primary', bg, 4.5])
    pairs.push(['on-selected', 'selected', 4.5])
    expect(pairs).toHaveLength(45)
    for (const [fg, bg, min] of pairs) {
      expect(contrastRatio(erp[fg as keyof ErpColors], erp[bg as keyof ErpColors]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(min)
    }
  })

  it('keeps all 45 pairs after a safe custom primary in light mode', () => {
    const erp = buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '#123456' }, 'light').erp as ErpColors
    expect(erp.primary).toBe('#123456')
    for (const bg of ['canvas', 'surface', 'raised', 'subtle', 'hover', 'selected'] as const) {
      expect(contrastRatio(erp.primary, erp[bg]), `primary on ${bg}`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrastRatio(erp['on-primary'], erp.primary)).toBeGreaterThanOrEqual(4.5)
  })

  it('maps brand colors onto the MUI palette (light)', () => {
    const theme = buildAppTheme(DEFAULT_PALETTE, 'light')
    expect(theme.palette.mode).toBe('light')
    expect(theme.palette.primary.main).toBe(DEFAULT_PALETTE.goBlue) // CTA / accent
    expect(theme.palette.secondary.main).toBe(DEFAULT_PALETTE.deepOcean) // structure
    expect(theme.palette.success.main).toBe(DEFAULT_PALETTE.successGreen)
    expect(theme.palette.background.default).toBe(DEFAULT_PALETTE.softWhite) // page surface
    expect(theme.palette.text.primary).toBe(DEFAULT_PALETTE.deepOcean) // headings + body
    expect(theme.palette.text.secondary).toBe(DEFAULT_PALETTE.steelGrey)
  })

  it('flips the reading surface in dark mode', () => {
    const theme = buildAppTheme(DEFAULT_PALETTE, 'dark')
    expect(theme.palette.mode).toBe('dark')
    expect(theme.palette.background.default).toBe(erpColors.dark.canvas)
    expect(theme.palette.background.paper).toBe(erpColors.dark.surface) // dark surface
    expect(theme.palette.text.primary).toBe(erpColors.dark.ink)
    expect(theme.palette.text.secondary).toBe(erpColors.dark.secondary)
  })

  it('reads read-only (disabled) field values in full ink in both modes, distinct from disabled actions', () => {
    for (const mode of ['light', 'dark'] as const) {
      const theme = buildAppTheme(DEFAULT_PALETTE, mode)
      const input = theme.components?.MuiInputBase?.styleOverrides?.root as Record<
        string,
        Record<string, string>
      >
      expect(input['&.Mui-disabled'].color).toBe(erpColors[mode].ink)
      expect(input['&.Mui-disabled'].backgroundColor).toBe(erpColors[mode].subtle)
      expect(input['& .MuiInputBase-input.Mui-disabled'].WebkitTextFillColor).toBe(
        erpColors[mode].ink,
      )
      const label = theme.components?.MuiFormLabel?.styleOverrides?.root as Record<
        string,
        Record<string, string>
      >
      expect(label['&.Mui-disabled'].color).toBe(theme.palette.text.secondary)
      // Readable on the mode surface (AA).
      expect(getContrastRatio(erpColors[mode].ink, erpColors[mode].surface)).toBeGreaterThanOrEqual(4.5)
    }
    // Disabled buttons stay distinct: subtle fill, secondary text, never full ink.
    const button = buildAppTheme(DEFAULT_PALETTE, 'light').components?.MuiButton?.styleOverrides
      ?.root as Record<string, Record<string, string>>
    expect(button['&.Mui-disabled'].backgroundColor).toBe(erpColors.light.subtle)
    expect(button['&.Mui-disabled'].color).toBe(erpColors.light.secondary)
  })

  it('uses the dark primary role for the default palette in dark mode', () => {
    const theme = buildAppTheme(DEFAULT_PALETTE, 'dark')
    expect(theme.palette.primary.main).toBe(erpColors.dark.primary)
    expect(getContrastRatio(theme.palette.primary.main, erpColors.dark.surface)).toBeGreaterThanOrEqual(4.5)
  })

  it('times every MUI transition from the DESIGN.md motion tokens (state 120, enter 160, exit 120)', () => {
    const { duration, easing } = buildAppTheme().transitions
    expect(duration.shortest).toBe(120)
    expect(duration.shorter).toBe(120)
    expect(duration.short).toBe(120)
    expect(duration.standard).toBe(120)
    expect(duration.complex).toBe(160)
    expect(duration.enteringScreen).toBe(160)
    expect(duration.leavingScreen).toBe(120)
    expect(easing.easeOut).toBe('ease-out')
    expect(easing.easeIn).toBe('ease-in')
    // Pretty mode (default) uses Grow for dialogs, popovers and menus, with
    // explicit enter/exit durations so Popover/Menu don't fall back to 'auto'.
    const prettyTheme = buildAppTheme()
    expect(prettyTheme.components?.MuiDialog?.defaultProps?.slots?.transition).toBe(Grow)
    expect(prettyTheme.components?.MuiPopover?.defaultProps?.slots?.transition).toBe(Grow)
    expect(prettyTheme.components?.MuiMenu?.defaultProps?.slots?.transition).toBe(Grow)
    expect(prettyTheme.components?.MuiPopover?.defaultProps?.transitionDuration).toEqual({
      enter: 160,
      exit: 120,
    })
    expect(prettyTheme.components?.MuiMenu?.defaultProps?.transitionDuration).toEqual({
      enter: 160,
      exit: 120,
    })
    // Performance mode falls back to opacity-only Fade on overlays.
    const perfTheme = buildAppTheme(DEFAULT_PALETTE, 'light', 'performance')
    expect(perfTheme.components?.MuiDialog?.defaultProps?.slots?.transition).toBe(Fade)
    expect(perfTheme.components?.MuiPopover?.defaultProps?.slots?.transition).toBe(Fade)
    expect(perfTheme.components?.MuiMenu?.defaultProps?.slots?.transition).toBe(Fade)
  })

  it('uses one scrim and one overlay shadow, a 480 px dialog and a 360 px drawer', () => {
    for (const mode of ['light', 'dark'] as const) {
      const theme = buildAppTheme(DEFAULT_PALETTE, mode)
      const shadow = `0 8px 24px 0 ${erpColors[mode].shadow}`
      const paper = (name: string): Record<string, unknown> | undefined => {
        const component = theme.components?.[name as keyof typeof theme.components] as
          | { styleOverrides?: { paper?: Record<string, unknown> } }
          | undefined
        return component?.styleOverrides?.paper
      }
      expect(paper('MuiMenu')).toMatchObject({ boxShadow: shadow })
      expect(paper('MuiPopover')).toMatchObject({ boxShadow: shadow })
      expect(paper('MuiDialog')).toMatchObject({ boxShadow: shadow })
      const drawerPaper = paper('MuiDrawer')
      expect(drawerPaper).toMatchObject({ boxShadow: shadow, maxWidth: 'calc(100vw - 32px)' })
      // No unconditional width: top/bottom drawers stretch full width.
      expect(drawerPaper?.width).toBeUndefined()
      // The 360 px width is scoped to side anchors only.
      expect(drawerPaper?.['.MuiDrawer-anchorLeft &']).toMatchObject({ width: 360 })
      expect(drawerPaper?.['.MuiDrawer-anchorRight &']).toMatchObject({ width: 360 })
      const backdrop = theme.components?.MuiBackdrop?.styleOverrides?.root as Record<string, unknown> | undefined
      expect(backdrop?.['&:not(.MuiBackdrop-invisible)']).toMatchObject({ backgroundColor: erpColors[mode].scrim })
      const dialog = theme.components?.MuiDialog?.styleOverrides as Record<string, unknown> | undefined
      expect(dialog?.paperWidthSm).toMatchObject({ maxWidth: 480 })
    }
  })

  it('does NOT cross-wire light-only role colors into dark text', () => {
    // Regression: editing "Page background" (Soft White) or "Secondary text" (Steel Grey)
    // must not recolor dark-mode fonts — those are light-only roles.
    const theme = buildAppTheme(
      { ...DEFAULT_PALETTE, softWhite: '#abcdef', steelGrey: '#fedcba' },
      'dark',
    )
    expect(theme.palette.text.primary).toBe(erpColors.dark.ink)
    expect(theme.palette.text.secondary).toBe(erpColors.dark.secondary)
    expect(theme.palette.background.default).toBe(erpColors.dark.canvas)
    expect(theme.palette.background.paper).toBe(erpColors.dark.surface)
  })

  it('restores a custom palette color that fails on the work surfaces', () => {
    const theme = buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '#ff0000' }, 'light')
    expect(theme.palette.primary.main).toBe(erpColors.light.primary)
  })

  it('threads every safe brand color through to its software role (palette edits take effect)', () => {
    // Regression: background/text/divider must follow the resolved palette, not a fixed ramp.
    const custom = {
      goBlue: '#112233', // primary / CTA
      deepOcean: '#445566', // headings + body text
      softWhite: '#fafbfc', // page background
      steelGrey: '#3F4A44', // secondary text
      successGreen: '#223344', // success
    }
    const theme = buildAppTheme(custom, 'light')
    expect(theme.palette.primary.main).toBe('#112233')
    expect(theme.palette.text.primary).toBe('#445566')
    expect(theme.palette.background.default).toBe('#fafbfc')
    expect(theme.palette.text.secondary).toBe('#3F4A44')
    expect(theme.palette.divider).toBe(erpColors.light.divider)
    expect(theme.palette.success.main).toBe('#223344')
  })

  it('falls back to defaults when called bare', () => {
    expect(buildAppTheme().palette.primary.main).toBe(DEFAULT_PALETTE.goBlue)
  })

  it('keeps an AA contrast text pair for a light brand accent', () => {
    // #00ADD8 fails AA as text on the work surfaces, so the rendered primary falls
    // back to the safe light role and its on-primary pair still clears 4.5:1.
    const theme = buildAppTheme({ ...DEFAULT_PALETTE, goBlue: '#00ADD8' }, 'light')
    expect(theme.palette.primary.main).toBe(erpColors.light.primary)
    expect(
      getContrastRatio(theme.palette.primary.main, theme.palette.primary.contrastText),
    ).toBeGreaterThanOrEqual(4.5)
  })

  it('applies the token-driven shape + typography', () => {
    const theme = buildAppTheme()
    expect(theme.shape.borderRadius).toBe(radius.md) // 6 (ERP md radius)
    expect(theme.typography.fontFamily).toBe(
      'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    )
    expect(theme.typography.fontFamily).not.toContain('Inter')
    expect(theme.typography.h1.fontSize).toBe('1.5rem')
    // h4 is the existing page-title slot, rendered at the h1 scale.
    expect(theme.typography.h4.fontSize).toBe(theme.typography.h1.fontSize)
    expect(theme.typography.body1.fontSize).toBe('0.875rem')
    expect(theme.typography.button.textTransform).toBe('none')
  })

  it('registers the system component layer (focus, reduced-motion, surfaces)', () => {
    const theme = buildAppTheme()
    expect(theme.components?.MuiCssBaseline).toBeDefined()
    expect(theme.components?.MuiCard).toBeDefined()
    expect(theme.components?.MuiButton).toBeDefined()
    expect(theme.components?.MuiAppBar?.defaultProps).toMatchObject({ color: 'secondary' })
  })

  // Shared control defaults (DESIGN.md Controls and keyboard / Shapes): explicit
  // px radii, 2 px focus outline with 2 px gap, responsive hit areas.
  type Overrides = Record<string, Record<string, unknown>>

  it('pins button geometry, rem type and an independent 2 px focus outline', () => {
    const root = buildAppTheme().components?.MuiButton?.styleOverrides?.root as Overrides['root'] &
      Record<string, unknown>
    expect(root).toMatchObject({ minHeight: 36, padding: '6px 16px', borderRadius: 6 })
    expect(root.height).toBeUndefined()
    expect((root as Record<string, Record<string, unknown>>)['&.Mui-focusVisible']).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
    })
    // Outline only: no legacy focusRing box-shadow ring.
    expect(
      (root as Record<string, Record<string, unknown>>)['&.Mui-focusVisible'].boxShadow,
    ).toBe('none')
    expect((root as Record<string, Record<string, unknown>>)['@media (pointer: coarse)']).toMatchObject(
      { minHeight: 44 },
    )
  })

  it('sizes icon buttons at 32 px, expanding to 44 px on coarse pointers', () => {
    const root = buildAppTheme().components?.MuiIconButton?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(root).toMatchObject({ width: 32, height: 32 })
    expect(root['&.Mui-focusVisible']).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
    })
    expect(root['@media (pointer: coarse)']).toMatchObject({ width: 44, height: 44 })
  })

  it('keeps a 40 px min-height outlined field with surface fill and both cues on a focused invalid control', () => {
    const theme = buildAppTheme()
    const field = theme.components?.MuiOutlinedInput?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(field).toMatchObject({ minHeight: 40, borderRadius: 6, backgroundColor: erpColors.light.surface })
    // Never pin fixed height so multiline textareas and wrapping multi-selects grow naturally.
    expect(field.height).toBeUndefined()
    expect(field['&.Mui-disabled']).toMatchObject({ backgroundColor: erpColors.light.subtle })
    expect(field['&.Mui-focused']).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
    })
    // Focused non-error fields keep a quiet 1 px outline rather than stacking
    // a 2 px primary border inside the 2 px focus outline.
    expect(field['&.Mui-focused:not(.Mui-error) .MuiOutlinedInput-notchedOutline']).toMatchObject({
      borderWidth: 1,
      borderColor: erpColors.light.outline,
    })
    // The error border is never replaced: the error+focused rule carries only
    // the outline, no borderColor override.
    const errorFocused = field['&.Mui-error.Mui-focused'] as Record<string, unknown>
    expect(errorFocused).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
    })
    expect(errorFocused.borderColor).toBeUndefined()
    const base = theme.components?.MuiInputBase?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(base['&.Mui-focused']).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
    })
    expect(base['& input:focus-visible, & textarea:focus-visible, & .MuiSelect-select:focus-visible']).toMatchObject({
      outline: 'none',
    })
    const inputLabel = theme.components?.MuiInputLabel?.styleOverrides?.outlined as Record<
      string,
      Record<string, unknown>
    >
    expect(inputLabel['&.MuiInputLabel-shrink']).toMatchObject({
      zIndex: 1,
      backgroundColor: erpColors.light.canvas,
    })
  })

  it('applies the modal scrim only to visible backdrops, never invisible menu click-aways', () => {
    const backdrop = buildAppTheme().components?.MuiBackdrop?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(backdrop.backgroundColor).toBeUndefined()
    expect(backdrop['&:not(.MuiBackdrop-invisible)']).toMatchObject({
      backgroundColor: erpColors.light.scrim,
    })
  })

  it('maps menu rows, switch, checkbox, radio, tabs, tooltip, chip and table cells', () => {
    const theme = buildAppTheme()
    const menuItem = theme.components?.MuiMenuItem?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(menuItem).toMatchObject({ minHeight: 36, padding: '6px 12px' })
    expect(menuItem['&.Mui-focusVisible']).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
    })
    expect(menuItem['@media (pointer: coarse)']).toMatchObject({ minHeight: 44 })
    expect((theme.components?.MuiMenu?.styleOverrides?.paper as Record<string, unknown>)?.borderRadius).toBe(6)

    expect(theme.components?.MuiSwitch?.defaultProps).toMatchObject({ size: 'small' })
    const switchRoot = theme.components?.MuiSwitch?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(switchRoot['& .MuiSwitch-thumb']).toMatchObject({ width: 16, height: 16 })
    expect(switchRoot['& input:focus-visible']).toMatchObject({ outline: 'none' })
    expect(switchRoot['&:has(.Mui-focusVisible), &:has(input:focus-visible)']).toMatchObject({
      outline: `2px solid ${erpColors.light.focus}`,
      outlineOffset: 2,
      borderRadius: 12,
    })

    for (const name of ['MuiCheckbox', 'MuiRadio'] as const) {
      const root = theme.components?.[name]?.styleOverrides?.root as Record<
        string,
        Record<string, unknown>
      >
      expect(root['& svg']).toMatchObject({ width: 18, height: 18 })
      expect(root['& input:focus-visible']).toMatchObject({ outline: 'none' })
      expect(root['&.Mui-focusVisible']).toMatchObject({
        outline: `2px solid ${erpColors.light.focus}`,
        outlineOffset: 2,
      })
    }

    expect((theme.components?.MuiTabs?.styleOverrides?.indicator as Record<string, unknown>)?.height).toBe(2)
    const tab = theme.components?.MuiTab?.styleOverrides?.root as Record<string, unknown>
    expect(tab.fontSize).toBe('0.875rem')
    expect(tab.minHeight).toBe(36)

    const tooltip = theme.components?.MuiTooltip?.styleOverrides?.tooltip as Record<string, unknown>
    expect(tooltip).toMatchObject({
      borderRadius: 4,
      padding: '8px',
      fontSize: '0.8125rem',
      backgroundColor: erpColors.light.ink,
    })

    const chip = theme.components?.MuiChip?.styleOverrides?.root as Record<string, unknown>
    expect(chip).toMatchObject({ height: 32, borderRadius: 4, fontSize: '0.8125rem' })

    const cell = theme.components?.MuiTableCell?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(cell).toMatchObject({ height: 40, padding: '6px 12px' })
    expect(theme.components?.MuiTableCell?.styleOverrides?.head).toMatchObject({ height: 36 })
    expect(cell['@media (pointer: coarse)']).toMatchObject({ height: 48 })
  })

  it('uses 8 px work surfaces, 6 px shape default and no resting card shadow', () => {
    const theme = buildAppTheme()
    expect(theme.shape.borderRadius).toBe(6)
    expect((theme.components?.MuiPaper?.styleOverrides?.rounded as Record<string, unknown>)?.borderRadius).toBe(8)
    const card = theme.components?.MuiCard?.styleOverrides?.root as Record<string, unknown>
    expect(card).toMatchObject({ borderRadius: 8, boxShadow: 'none' })
    expect((theme.components?.MuiDialog?.styleOverrides?.paper as Record<string, unknown>)?.borderRadius).toBe(8)
  })

  it('keeps system outlines in forced colors with a globally valid selector', () => {
    const baseline = buildAppTheme().components?.MuiCssBaseline?.styleOverrides as unknown as Record<
      string,
      Record<string, Record<string, unknown>>
    >
    const forced = baseline['@media (forced-colors: active)']
    expect(forced['*:focus-visible']).toMatchObject({
      outline: '2px solid Highlight',
      outlineOffset: 2,
    })
    // `&:` nested in a bare @media has no parent selector; the docs form is `*:focus-visible`.
    expect(forced['&:focus-visible']).toBeUndefined()
  })

  it('pins the switch to the 36 x 20 track / 16 px thumb contract with coarse expansion', () => {
    const theme = buildAppTheme()
    const root = theme.components?.MuiSwitch?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    // Root padding 2 + 36 x 20 track => 40 x 24 hit area; switchBase padding 4
    // insets the 16 px thumb 2 px inside the track; travel 36-16-2*2 = 16 px.
    expect(root.padding).toBe(2)
    expect(root['& .MuiSwitch-thumb']).toMatchObject({ width: 16, height: 16 })
    const switchBase = root['& .MuiSwitch-switchBase'] as Record<string, unknown>
    expect(switchBase.padding).toBe(4)
    expect(switchBase['&.Mui-checked']).toMatchObject({ transform: 'translateX(16px)' })
    expect(switchBase['@media (pointer: coarse)']).toMatchObject({ padding: 14 })
    // The small variant pins the root to 40 x 24, so coarse needs explicit
    // width/height too: 12 px padding around a 36 x 20 track is a 60 x 44 hit area.
    expect(root['@media (pointer: coarse)']).toMatchObject({ width: 60, height: 44, padding: 12 })
    expect(root['& .MuiSwitch-track']).toMatchObject({
      width: 36,
      height: 20,
      flexShrink: 0,
      boxSizing: 'border-box',
      border: `1px solid ${erpColors.light.outline}`,
      backgroundColor: erpColors.light.subtle,
      opacity: 1,
    })
    expect(root['& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track']).toMatchObject({
      backgroundColor: theme.palette.primary.main,
      borderColor: theme.palette.primary.main,
      opacity: 1,
    })
    expect(root['& .MuiSwitch-switchBase.Mui-checked .MuiSwitch-thumb']).toMatchObject({
      backgroundColor: theme.palette.primary.contrastText,
    })
    // Dark mode follows the same geometry with its own outline/subtle/primary roles.
    const dark = buildAppTheme(DEFAULT_PALETTE, 'dark')
    const darkRoot = dark.components?.MuiSwitch?.styleOverrides?.root as Record<
      string,
      Record<string, unknown>
    >
    expect(darkRoot['& .MuiSwitch-track']).toMatchObject({
      border: `1px solid ${erpColors.dark.outline}`,
      backgroundColor: erpColors.dark.subtle,
    })
    expect(darkRoot['& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track']).toMatchObject({
      backgroundColor: dark.palette.primary.main,
    })
    // Disabled FormControlLabel labels are labels, not read-only values: secondary, not full ink.
    const label = theme.components?.MuiFormControlLabel?.styleOverrides?.label as Record<
      string,
      Record<string, unknown>
    >
    expect(label['&.Mui-disabled']).toMatchObject({ color: theme.palette.text.secondary })
  })

  it('emits valid forced-colors and switch rules in the compiled CSS', () => {
    const theme = buildAppTheme()
    render(
      createElement(
        ThemeProvider,
        { theme },
        createElement(CssBaseline),
        createElement(Switch, { defaultChecked: true }),
        createElement(Switch),
      ),
    )
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n')
    // The forced-colors rule compiles to a real selector, not a literal `&`.
    expect(css).not.toContain('&:focus-visible')
    expect(css).toMatch(/@media \(forced-colors: active\)\{[^}]*\*:focus-visible\{[^}]*outline:2px solid Highlight/)
    // The switch override actually lands in the stylesheet: explicit track box,
    // 2 px-inset thumb travel, primary checked fill and coarse padding.
    expect(css).toMatch(/\.MuiSwitch-track\{[^}]*width:36px;height:20px/)
    expect(css).toMatch(/\.MuiSwitch-switchBase\{padding:4px/)
    expect(css).toMatch(/\.MuiSwitch-switchBase\.Mui-checked\{[^}]*translateX\(16px\)/)
    expect(css).toMatch(/\.MuiSwitch-switchBase\.Mui-checked\+?\.MuiSwitch-track\{[^}]*background-color:#00665E/)
    expect(css).toMatch(/@media \(pointer: coarse\)\{[^}]*\.MuiSwitch-switchBase\{padding:14px/)
  })
})
