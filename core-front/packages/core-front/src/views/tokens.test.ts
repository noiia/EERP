import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PALETTE } from './palette'
import {
  elevation,
  erpColors,
  focusRing,
  fontFamily,
  layout,
  neutral,
  radius,
  status,
  tabularNums,
  typeScale,
  withAlpha,
} from './tokens'

describe('design tokens', () => {
  it('neutral ramp runs light to dark, and the success status is the default palette\'s', () => {
    expect(neutral[0]).toBe('#FFFFFF')
    expect(neutral[900]).toBe('#0F172A')
    expect(status.success).toBe(DEFAULT_PALETTE.successGreen)
    expect(status.success).toBe(erpColors.light.success)
    expect(status.success).toBe('#206334')
  })

  it('uses the ERP radius scale (sm/md/lg 4/6/8, pill full)', () => {
    expect(radius.sm).toBe(4)
    expect(radius.md).toBe(6)
    expect(radius.lg).toBe(8)
    expect(radius.pill).toBe(9999)
  })

  it('pins paired ERP roles: light and dark mirror, all 56 values verbatim from DESIGN.md', () => {
    expect(Object.keys(erpColors.dark).sort()).toEqual(Object.keys(erpColors.light).sort())
    expect(Object.keys(erpColors.light)).toHaveLength(28)
    expect(Object.keys(erpColors.dark)).toHaveLength(28)
    expect(erpColors.light).toEqual({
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
    })
    expect(erpColors.dark).toEqual({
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
    })
  })

  it('maps the DESIGN.md type metrics onto the existing MUI variant names', () => {
    expect(fontFamily).toBe('system-ui, -apple-system, "Segoe UI", Roboto, sans-serif')
    expect(typeScale.h1).toMatchObject({
      fontSize: '1.5rem',
      lineHeight: '2rem',
      fontWeight: 700,
      letterSpacing: '-0.02em',
    })
    expect(typeScale.h2).toMatchObject({
      fontSize: '1.125rem',
      lineHeight: '1.5rem',
      fontWeight: 700,
      letterSpacing: '-0.01em',
    })
    expect(typeScale.h3).toMatchObject({
      fontSize: '1rem',
      lineHeight: '1.5rem',
      fontWeight: 600,
      letterSpacing: '0em',
    })
    // h4 is the existing page-title slot: it renders at the h1 scale.
    expect(typeScale.h4).toEqual(typeScale.h1)
    // body -> body1, helper -> body2/caption, label -> subtitle2, action -> h6.
    expect(typeScale.body1).toMatchObject({
      fontSize: '0.875rem',
      lineHeight: '1.25rem',
      fontWeight: 400,
      letterSpacing: '0em',
    })
    expect(typeScale.body2).toMatchObject({
      fontSize: '0.8125rem',
      lineHeight: '1.125rem',
      fontWeight: 400,
      letterSpacing: '0em',
    })
    expect(typeScale.caption).toEqual(typeScale.body2)
    expect(typeScale.subtitle2).toMatchObject({
      fontSize: '0.8125rem',
      lineHeight: '1.125rem',
      fontWeight: 600,
      letterSpacing: '0em',
    })
    expect(tabularNums).toBe('tabular-nums')
  })

  it('ships a flat resting plane with only overlay and hairline elevations', () => {
    // DESIGN.md Elevation: no resting shadows. Cards sit flat on the divider.
    expect(elevation.card).toBe('none')
    expect(elevation.overlay).not.toBe('none')
    expect(elevation.overlay).not.toBe(elevation.card)
    expect(elevation.header).toContain('rgba(15,23,42')
  })

  it('exposes layout measures the renderers consume', () => {
    expect(layout.formMaxWidth).toBe(560)
    expect(layout.homeMaxWidth).toBe(920)
    expect(layout.hubMaxWidth).toBe(1080)
    expect(layout.simpleFormMaxWidth).toBe(820)
    expect(layout.contentMaxWidth).toBe(1280)
    expect(layout.gridRowHeight).toBeGreaterThan(0)
  })

  it('pins grid density: desktop 40/36, touch 48/44 (DESIGN.md Data tables and trees)', () => {
    expect(layout.gridRowHeight).toBe(40)
    expect(layout.gridHeaderHeight).toBe(36)
    expect(layout.gridTouchRowHeight).toBe(48)
    expect(layout.gridTouchHeaderHeight).toBe(44)
  })

  it('exposes a single page-content inset per breakpoint, in px', () => {
    // RootLayout applies these ONCE, around everything but the top bar — a view
    // (list/form/dashboard) must never re-derive its own width/margin constant.
    // 12px below 600, 16px from 600, 24px from 1200 (DESIGN.md Layout).
    expect(layout.pageInsetPhone).toBe('12px')
    expect(layout.pageInsetTablet).toBe('16px')
    expect(layout.pageInsetX).toBe('24px')
    expect(layout.pageInsetY).toBe('24px')
  })

  it('shell layout applies the inset via xs/sm/lg, once, for both axes', () => {
    const src = readFileSync(join(__dirname, '../../../../apps/shell/app/app/layout.tsx'), 'utf8')
    expect(src).toContain('px: { xs: layout.pageInsetPhone, sm: layout.pageInsetTablet, lg: layout.pageInsetX }')
    expect(src).toContain('py: { xs: layout.pageInsetPhone, sm: layout.pageInsetTablet, lg: layout.pageInsetY }')
  })

  it('withAlpha expands hex (incl. shorthand) to rgba', () => {
    expect(withAlpha('#1E293B', 0.5)).toBe('rgba(30, 41, 59, 0.5)')
    expect(withAlpha('#fff', 0.12)).toBe('rgba(255, 255, 255, 0.12)')
  })

  it('focusRing builds a 3px ring in the given color', () => {
    expect(focusRing('#00ADD8')).toBe('0 0 0 3px rgba(0, 173, 216, 0.4)')
  })

  it('has a 12px phone page inset', () => {
    expect(layout.pageInsetPhone).toBe('12px')
  })
})
