// The pastel colors of project zones (ADR-050), the same tokens as Go's
// project.ZonePalette. A zone's color is one of these tokens, or a custom
// "#rrggbb" that keeps ZONE_TEXT readable at WCAG AA (4.5:1) — the title is
// always drawn in ZONE_TEXT on the solid color, in light and dark mode alike.

export const ZONE_PALETTE = {
  rose: '#f8c8d4',
  peach: '#fbd5b5',
  sand: '#f3e3a6',
  mint: '#c4ead2',
  sky: '#c3defa',
  lavender: '#d6cff5',
  lilac: '#ecc9ef',
  sage: '#d7e3c4',
  aqua: '#bfe8e8',
  stone: '#e0dcd5',
} as const

export type ZoneToken = keyof typeof ZONE_PALETTE

/** Each token's display name (a msgid). */
export const ZONE_TOKEN_LABELS: Record<ZoneToken, string> = {
  rose: 'Rose',
  peach: 'Peach',
  sand: 'Sand',
  mint: 'Mint',
  sky: 'Sky',
  lavender: 'Lavender',
  lilac: 'Lilac',
  sage: 'Sage',
  aqua: 'Aqua',
  stone: 'Stone',
}

export const ZONE_TEXT = '#1f1f1f'
const HEX = /^#[0-9a-f]{6}$/

function luminance(hex: string): number {
  return [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
    const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255
    return sum + w * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)
}

/** The WCAG contrast ratio of two "#rrggbb" colors. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a.toLowerCase()), luminance(b.toLowerCase())].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** A custom color a zone may take: a "#rrggbb" under which ZONE_TEXT reads at AA. */
export function readableZoneColor(value: string): boolean {
  const v = value.toLowerCase()
  return HEX.test(v) && contrastRatio(v, ZONE_TEXT) >= 4.5
}

/** A zone color value (token or hex) as "#rrggbb"; anything else falls back to sky. */
export function zoneHex(value: unknown): string {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (v in ZONE_PALETTE) return ZONE_PALETTE[v as ZoneToken]
  return HEX.test(v) ? v : ZONE_PALETTE.sky
}
