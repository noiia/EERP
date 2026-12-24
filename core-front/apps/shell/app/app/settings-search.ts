import { WEBSITE_HUB_GROUPS } from '@/components/website-hub-groups'
import type { HomeSearchEntry } from './home-search'
import { SETTINGS_SECTIONS } from './settings/sections'

// Every settings destination the home search offers: the hub's sections, the pages
// under them, and the named panels inside a page (each opening the page it sits on).
// Labels are English msgids, translated at search time. A new settings page or panel
// is one line here.

interface SettingsSpot {
  label: string
  /** Where it sits, shown under the label (a msgid). */
  context: string
  href: string
  /** Extra text the search matches (a msgid), e.g. a description. */
  keywords?: string
}

const PANELS: SettingsSpot[] = [
  { label: 'User accounts', context: 'Users', href: '/settings/users/accounts' },
  { label: 'Roles', context: 'Users', href: '/settings/users/roles' },
  { label: 'Rights', context: 'Users', href: '/settings/users/rights' },
  { label: 'Base', context: 'Apps', href: '/settings/apps/base', keywords: 'Default settings every app inherits unless it overrides them.' },
  { label: 'Display language', context: 'Account', href: '/settings/account' },
  ...['Colors', 'Dark mode', 'Performance mode', 'Reports', 'Page formats', 'Integrations', 'Tax', 'Units', 'Favicon', 'Accounts'].map(
    (label) => ({ label, context: 'Global settings', href: '/settings/appearance' }),
  ),
  ...['Password policy', 'Company directory (LDAP)', 'Single sign-on (OIDC)', 'Role mapping'].map((label) => ({
    label,
    context: 'Authentication',
    href: '/settings/authentication',
  })),
  ...['Crons', 'Databases', 'Automated backups', 'Read cache', 'Data deletion', 'Demo data'].map((label) => ({
    label,
    context: 'Developer',
    href: '/settings/developer',
  })),
]

const SPOTS: SettingsSpot[] = [
  ...SETTINGS_SECTIONS.map((s) => ({ label: s.title, context: 'Settings', href: s.path, keywords: s.description })),
  ...WEBSITE_HUB_GROUPS.flatMap((g) =>
    g.pages.map((p) => ({ label: p.title, context: 'Website', href: p.path, keywords: p.description })),
  ),
  ...PANELS,
]

export const settingsSearchEntries = (): HomeSearchEntry[] =>
  SPOTS.map((spot) => ({
    id: `setting:${spot.href}:${spot.label}`,
    kind: 'setting',
    label: spot.label,
    moduleName: 'settings',
    moduleLabel: spot.context,
    href: spot.href,
    keywords: spot.keywords,
  }))
