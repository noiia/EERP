'use client'
import Box from '@mui/material/Box'
import Card from '@mui/material/Card'
import CardActionArea from '@mui/material/CardActionArea'
import Container from '@mui/material/Container'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { erpPath, useT, IntentLink } from '@eerp/core-front'
import { SETTINGS_SECTIONS, type SettingsSection } from './sections'

// The main settings page: the catalog of setting sections, rendered as navigable
// cards (the same shape as the application menu). Purely presentational — the page
// (a Server Component) gates auth and feeds the sections here — so it stays trivially
// unit-testable. New setting areas are one entry in SETTINGS_SECTIONS.

export { SETTINGS_SECTIONS, type SettingsSection } from './sections'

/** One deployed service's build version; `version` null = it didn't answer. */
export interface ServiceVersion {
  name: string
  /** English msgid, translated here. */
  label: string
  version: string | null
}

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
    // maxWidth={false}: matches Menu.tsx (the same card-grid shape) — the page's
    // width bound is RootLayout's pageInsetX/pageInsetY inset, not MUI's own "lg" cap.
    <Container maxWidth={false} sx={{ py: 6 }}>
      <Stack spacing={1} sx={{ mb: 4 }}>
        <Typography variant="h4" component="h1">
          {t('Settings')}
        </Typography>
        <Typography color="text.secondary">{t('Manage your workspace preferences.')}</Typography>
      </Stack>

      <Box
        sx={{
          display: 'grid',
          gap: 2,
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(3, 1fr)' },
        }}
      >
        {sections.map((section) => (
          <Card key={section.path} variant="outlined">
            <CardActionArea component={IntentLink} href={erpPath(section.path)} sx={{ p: 2, height: '100%' }}>
              <Stack spacing={1}>
                <Typography variant="subtitle1">{t(section.title)}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {t(section.description)}
                </Typography>
              </Stack>
            </CardActionArea>
          </Card>
        ))}
      </Box>
      {versions.length ? (
        <Stack
          direction="row"
          data-testid="app-versions"
          sx={{ mt: 6, justifyContent: 'center', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}
        >
          {versions.map((s) => (
            <Typography key={s.name} variant="caption" color="text.secondary" data-testid={`version-${s.name}`}>
              {t(s.label)} {s.version ?? t('unavailable')}
            </Typography>
          ))}
        </Stack>
      ) : null}
    </Container>
  )
}
