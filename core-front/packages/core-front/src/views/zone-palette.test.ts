import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { erpColors } from './tokens'
import { contrastRatio, readableZoneColor, ZONE_PALETTE, ZONE_TEXT, ZONE_TOKEN_LABELS, zoneHex } from './zone-palette'

describe('zone palette', () => {
  it('keeps the dark title readable at WCAG AA on every pastel', () => {
    for (const [token, hex] of Object.entries(ZONE_PALETTE)) expect(contrastRatio(hex, ZONE_TEXT), token).toBeGreaterThanOrEqual(4.5)
    expect(Object.keys(ZONE_TOKEN_LABELS).sort()).toEqual(Object.keys(ZONE_PALETTE).sort())
  })

  it('is the palette Go validates against (core/modules/project/zone.go)', () => {
    // vitest runs from packages/core-front.
    const go = readFileSync(resolve(process.cwd(), '../../../core/modules/project/zone.go'), 'utf8')
    const body = /var ZonePalette = map\[string\]string\{([^}]*)\}/.exec(go)?.[1] ?? ''
    const parsed = Object.fromEntries([...body.matchAll(/"(\w+)":\s*"(#[0-9a-f]{6})"/g)].map((m) => [m[1], m[2]]))
    expect(parsed).toEqual(ZONE_PALETTE)
  })

  it('computes WCAG contrast ratios', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21)
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21)
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1)
  })

  it('keeps categorical pastels apart from workflow semantic colors', () => {
    const semantic = new Set(
      (Object.values(erpColors) as Record<string, string>[])
        .flatMap((roles) => [roles.primary, roles.info, roles.success, roles.warning, roles.error, roles.focus])
        .map((c) => c.toLowerCase()),
    )
    for (const hex of Object.values(ZONE_PALETTE)) expect(semantic.has(hex.toLowerCase())).toBe(false)
  })

  it('accepts only light custom hex colors', () => {
    expect(readableZoneColor('#FFE0B2')).toBe(true)
    expect(readableZoneColor('#202060')).toBe(false)
    expect(readableZoneColor('mint')).toBe(false)
    expect(readableZoneColor('#fff')).toBe(false)
  })

  it('resolves a token or a hex, anything else to sky', () => {
    expect(zoneHex('Mint')).toBe(ZONE_PALETTE.mint)
    expect(zoneHex('#FFE0B2')).toBe('#ffe0b2')
    expect(zoneHex('red')).toBe(ZONE_PALETTE.sky)
    expect(zoneHex(null)).toBe(ZONE_PALETTE.sky)
  })
})
