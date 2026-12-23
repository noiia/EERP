// The application's brand palette: five named colors with the roles they play in an
// ERP UI. This module is intentionally dependency-free (no MUI) so the persisted
// `useUiStore` can hold the palette without dragging the theming engine into the
// store bundle. `buildAppTheme` (theme.ts) turns a palette into an MUI theme; the
// settings UI reads `BRAND_COLORS` to render an editor with human labels. The
// defaults are sourced once from the light roles in `tokens.ts` (`erpColors`);
// `tokens.ts` does not import this module, so there is no cycle.

import { erpColors } from './tokens'

/** The five brand color slots. Each maps to a role in the MUI theme. */
export type BrandColorKey =
  | 'deepOcean'
  | 'goBlue'
  | 'softWhite'
  | 'steelGrey'
  | 'successGreen'

/** A concrete palette: a hex color per brand slot. */
export type ThemePalette = Record<BrandColorKey, string>

/** Editor metadata for a brand color — its human label and why it exists. */
export interface BrandColorInfo {
  key: BrandColorKey
  label: string
  /** Where the color is used and why, shown next to the picker in settings. */
  description: string
}

/**
 * Default palette — the light ERP roles (DESIGN.md `colors.light`) under the
 * historical slot keys. The slot keys are persisted and edited by name; what
 * matters is the role each drives (see BRAND_COLORS): deepOcean is the light
 * `ink`, goBlue the light `primary`, softWhite the light `canvas`, steelGrey
 * the light `secondary` and successGreen the light `success`. Every
 * text-bearing color clears WCAG AA on the page background. In dark mode the
 * theme lightens the primary until it reads on the dark surfaces.
 */
export const DEFAULT_PALETTE: ThemePalette = {
  deepOcean: erpColors.light.ink,
  goBlue: erpColors.light.primary,
  softWhite: erpColors.light.canvas,
  steelGrey: erpColors.light.secondary,
  successGreen: erpColors.light.success,
}

/** The oldest default (slate + Go cyan). A browser that still holds exactly this
 * palette never chose it, so `normalizePalette` upgrades it to DEFAULT_PALETTE. */
export const LEGACY_DEFAULT_PALETTE: ThemePalette = {
  deepOcean: '#1E293B',
  goBlue: '#00ADD8',
  softWhite: '#F8FAFC',
  steelGrey: '#64748B',
  successGreen: '#10B981',
}

/** The former indigo-on-navy default, replaced by the stone-and-petrol roles.
 * Like the older default, a browser holding exactly this palette never chose
 * it, so `normalizePalette` upgrades it to DEFAULT_PALETTE. */
export const PREVIOUS_DEFAULT_PALETTE: ThemePalette = {
  deepOcean: '#1A2238',
  goBlue: '#4F46E5',
  softWhite: '#F5F6FA',
  steelGrey: '#5E6B85',
  successGreen: '#0A7F5A',
}

/**
 * Editor metadata for the settings color manager. Each `label` names the color's ROLE in
 * the software (what it actually drives in the theme), not a marketing color name — so the
 * person editing it knows exactly what will change. Order follows visual prominence.
 */
export const BRAND_COLORS: readonly BrandColorInfo[] = [
  {
    key: 'goBlue',
    label: 'Primary action',
    description: 'Buttons, links and the keyboard focus ring — the main call-to-action accent.',
  },
  {
    key: 'deepOcean',
    label: 'Headings & navigation bar',
    description: 'Primary text, headings and the top navigation bar.',
  },
  // {
  //   key: 'softWhite',
  //   label: 'Page background',
  //   description: 'The main reading surface behind content.',
  // },
  {
    key: 'steelGrey',
    label: 'Secondary text & borders',
    description: 'Muted/secondary text, dividers and table borders.',
  },
  {
    key: 'successGreen',
    label: 'Success & positive values',
    description: 'Success states and positive financial indicators.',
  },
] as const

/** A 6-digit (or 3-digit) hex color, e.g. `#1E293B` or `#fff`. */
export function isHexColor(value: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)
}

/**
 * Resolve a stored palette (persisted store state or a validated theme cookie)
 * into a complete one. A complete, case-insensitive match of either historical
 * default is upgraded to DEFAULT_PALETTE: holding one verbatim means it was
 * only ever the default. Any other stored palette is kept as-is, one edited
 * color included, with missing or non-hex slots filled from DEFAULT_PALETTE.
 * Callers validate untrusted input (cookie colors) before calling this; it
 * never repairs a malformed value into a historical match.
 */
export function normalizePalette(input?: Partial<ThemePalette>): ThemePalette {
  if (!input || typeof input !== 'object') return { ...DEFAULT_PALETTE }
  const matchesHistorical = (historical: ThemePalette): boolean =>
    (Object.keys(historical) as BrandColorKey[]).every(
      (key) =>
        typeof input[key] === 'string' &&
        (input[key] as string).toUpperCase() === historical[key].toUpperCase(),
    )
  if (matchesHistorical(LEGACY_DEFAULT_PALETTE) || matchesHistorical(PREVIOUS_DEFAULT_PALETTE)) {
    return { ...DEFAULT_PALETTE }
  }
  const palette: ThemePalette = { ...DEFAULT_PALETTE }
  for (const key of Object.keys(DEFAULT_PALETTE) as BrandColorKey[]) {
    const value = input[key]
    if (typeof value === 'string' && isHexColor(value)) palette[key] = value
  }
  return palette
}
