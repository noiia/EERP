// The Settings hub's sections, in a plain module (not 'use client') so the server-built
// home search index can read the same list the hub renders.

export interface SettingsSection {
  path: string
  title: string
  description: string
  /** Font Awesome 7 Solid icon name in `byPrefixAndName.fas`. */
  icon?: string
}

/** The installed settings sections. Appearance ships first; more land here later. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    path: '/settings/account',
    title: 'Account',
    description: 'Your personal preferences, like the display language.',
    icon: 'user',
  },
  {
    path: '/settings/company',
    title: 'Company',
    description: 'The companies hosted on this workspace and their profiles.',
    icon: 'building',
  },
  {
    path: '/settings/appearance',
    title: 'Global settings',
    description: 'Colors, PDF report layout, and more.',
    icon: 'sliders',
  },
  {
    path: '/settings/translations',
    title: 'Translations',
    description: 'Workspace default language, plus the translations modules provide.',
    icon: 'language',
  },
  {
    path: '/settings/apps',
    title: 'Apps',
    description: 'Installed applications and their settings.',
    icon: 'cubes',
  },
  {
    path: '/settings/users',
    title: 'Users',
    description: 'User accounts and roles of the workspace.',
    icon: 'users',
  },
  {
    path: '/settings/authentication',
    title: 'Authentication',
    description: 'Sign-in methods: password, company directory (LDAP), single sign-on (OIDC).',
    icon: 'key',
  },
  {
    path: '/settings/website',
    title: 'Website',
    description: 'Published data, routing and website accounts.',
    icon: 'globe',
  },
  {
    path: '/legal-notice',
    title: 'Legal notice',
    description: 'The publisher and host of this workspace and its website.',
    icon: 'scale-balanced',
  },
  {
    path: '/settings/email-templates',
    title: 'Email templates',
    description: 'The emails the workspace sends, reworded and translated.',
    icon: 'envelope',
  },
  {
    path: '/settings/developer',
    title: 'Developer',
    description: 'Seed the workspace with fake data for testing.',
    icon: 'code',
  },
] as const
