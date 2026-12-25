'use client'
import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { byPrefixAndName, erpPath, FontAwesomeIcon, IntentLink, layout, useT } from '@eerp/core-front'
import SettingsPage from '@/components/SettingsPage'
import { SETTINGS_SECTIONS, type SettingsSection } from './sections'

// The main settings page: the catalog of setting sections, rendered as flat
// link rows (the same shape as the home launcher in Menu.tsx). Purely
// presentational — the page (a Server Component) gates auth and feeds the
// sections here — so it stays trivially unit-testable. New setting areas are
// one entry in SETTINGS_SECTIONS.

export { SETTINGS_SECTIONS, type SettingsSection } from './sections'

/** One deployed service's build version; `version` null = it didn't answer. */
export interface ServiceVersion {
  name: string
  /** English msgid, translated here. */
  label: string
  version: string | null
}

const mobileMediaQuery = `@media (min-width:${layout.mobileBreakpoint}px)` as const

export default function SettingsHub({
  sections = SETTINGS_SECTIONS,
  versions = [],
}: {
  sections?: readonly SettingsSection[]
  /** Which build of each service is running, shown centered under the sections. */
  versions?: readonly ServiceVersion[]
}) {
  // Section titles/descriptions are gettext msgids — the shell ships their catalogs
  // in apps/shell/i18n/*.po, so the hub localizes without touching SETTINGS_SECTIONS.
  const t = useT()
  return (
    // Hub: centered 1080px grid cap inside the layout's single .erp-page inset.
    <SettingsPage variant="hub">
      <Stack spacing={1} sx={{ mb: 4 }}>
        <Typography variant="h4" component="h1">
          {t('Settings')}
        </Typography>
        <Typography color="text.secondary">{t('Manage your workspace preferences.')}</Typography>
      </Stack>

      <Box
        sx={{
          display: 'grid',
          gap: 1,
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          [mobileMediaQuery]: {
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          },
        }}
      >
        {sections.map((section) => (
          <Link
            key={section.path}
            component={IntentLink}
            href={erpPath(section.path)}
            underline="none"
            className="erp-hub-tile"
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1.5,
              minHeight: 56,
              boxSizing: 'border-box',
              px: 1.5,
              py: 1,
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: '6px',
              backgroundColor: 'background.paper',
              color: 'text.primary',
              textDecoration: 'none',
              '&:hover': { backgroundColor: 'action.hover' },
            }}
          >
            <Box
              aria-hidden
              component="span"
              className="erp-tile-icon"
              sx={{
                width: 36,
                height: 36,
                borderRadius: '6px',
                backgroundColor: (theme) => theme.erp?.subtle ?? theme.palette.action.hover,
                color: 'primary.main',
                fontSize: 16,
                lineHeight: 1,
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <FontAwesomeIcon
                icon={
                  (section.icon && Object.hasOwn(byPrefixAndName.fas, section.icon)
                    ? byPrefixAndName.fas[section.icon]
                    : undefined) ?? byPrefixAndName.fas['gear']
                }
              />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle1" sx={{ overflowWrap: 'anywhere' }}>
                {t(section.title)}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {t(section.description)}
              </Typography>
            </Box>
          </Link>
        ))}
      </Box>
      {versions.length ? (
        <Stack
          direction="row"
          data-testid="app-versions"
          sx={{ mt: 6, justifyContent: 'center', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}
        >
          {versions.map((s) => (
            <Typography
              key={s.name}
              variant="caption"
              color="text.secondary"
              data-testid={`version-${s.name}`}
              sx={{ overflowWrap: 'anywhere' }}
            >
              {t(s.label)} {s.version ?? t('unavailable')}
            </Typography>
          ))}
        </Stack>
      ) : null}
    </SettingsPage>
  )
}
