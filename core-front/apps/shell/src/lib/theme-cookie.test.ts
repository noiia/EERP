import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PALETTE,
  LEGACY_DEFAULT_PALETTE,
  PREVIOUS_DEFAULT_PALETTE,
} from '@eerp/core-front'
import { parseThemeCookie, serializeThemeCookie } from './theme-cookie'

describe('theme cookie', () => {
  it('round-trips the mode and palette', () => {
    const palette = { ...DEFAULT_PALETTE, goBlue: '#123456' }
    expect(parseThemeCookie(serializeThemeCookie('dark', palette))).toEqual({ mode: 'dark', palette })
  })

  it.each([
    ['absent', undefined],
    ['not JSON', 'nope'],
    ['unknown mode', JSON.stringify({ mode: 'sepia', palette: DEFAULT_PALETTE })],
    ['a palette color that is not a hex color', JSON.stringify({ mode: 'dark', palette: { ...DEFAULT_PALETTE, goBlue: 'red;}' } })],
  ])('ignores a cookie that is %s', (_label, raw) => {
    expect(parseThemeCookie(raw)).toBeNull()
  })

  it('fills palette slots an older cookie lacks with the defaults', () => {
    expect(parseThemeCookie(JSON.stringify({ mode: 'dark', palette: { goBlue: '#123456' } }))).toEqual({
      mode: 'dark',
      palette: { ...DEFAULT_PALETTE, goBlue: '#123456' },
    })
  })

  it('defaults the palette when a cookie carries no palette at all', () => {
    expect(parseThemeCookie(JSON.stringify({ mode: 'dark' }))).toEqual({
      mode: 'dark',
      palette: DEFAULT_PALETTE,
    })
  })

  it.each([
    ['the slate/cyan legacy default', LEGACY_DEFAULT_PALETTE],
    ['the indigo previous default', PREVIOUS_DEFAULT_PALETTE],
  ])('upgrades a complete lowercase %s in a cookie to the new defaults', (_label, old) => {
    const lowercase = Object.fromEntries(Object.entries(old).map(([k, v]) => [k, v.toLowerCase()]))
    expect(parseThemeCookie(JSON.stringify({ mode: 'dark', palette: lowercase }))).toEqual({
      mode: 'dark',
      palette: DEFAULT_PALETTE,
    })
  })

  it.each([
    ['the slate/cyan legacy default', LEGACY_DEFAULT_PALETTE],
    ['the indigo previous default', PREVIOUS_DEFAULT_PALETTE],
  ])('keeps one edited color in a cookie on %s instead of upgrading the whole palette', (_label, old) => {
    const custom = { ...old, goBlue: '#123456' }
    expect(parseThemeCookie(serializeThemeCookie('dark', custom))).toEqual({ mode: 'dark', palette: custom })
  })

  it('rejects a cookie holding a historical palette with a malformed color instead of upgrading it', () => {
    expect(
      parseThemeCookie(
        JSON.stringify({ mode: 'dark', palette: { ...LEGACY_DEFAULT_PALETTE, goBlue: 'red;}' } }),
      ),
    ).toBeNull()
    expect(
      parseThemeCookie(JSON.stringify({ mode: 'dark', palette: { ...LEGACY_DEFAULT_PALETTE, goBlue: 42 } })),
    ).toBeNull()
  })
})
