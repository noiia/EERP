'use client'
import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { byPrefixAndName, erpPath, FontAwesomeIcon, IntentLink, layout, useT } from '@eerp/core-front'
import { WEBSITE_HUB_GROUPS as GROUPS } from './website-hub-groups'
import SettingsPage from './SettingsPage'

// Client Component: `Link component={IntentLink}` can't cross the Server/Client
// boundary as a prop from the page (Next: "Functions cannot be passed directly to
// Client Components"), same reason as AppsList. Flat link rows like SettingsHub,
// grouped by what an admin is doing.

const mobileMediaQuery = `@media (min-width:${layout.mobileBreakpoint}px)` as const

export default function WebsiteHub() {
  const t = useT()
  return (
    <SettingsPage variant="hub">
      <Typography variant="h4" component="h1" sx={{ mb: 4 }}>
        {t('Website')}
      </Typography>
      <Stack spacing={4}>
        {GROUPS.map((g, gi) => (
          <Box component="section" key={g.title} aria-labelledby={`website-hub-${gi}`}>
            <Typography
              id={`website-hub-${gi}`}
              variant="subtitle2"
              component="h2"
              color="text.secondary"
              sx={{ mb: 1.5 }}
            >
              {t(g.title)}
            </Typography>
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
              {g.pages.map((p) => (
                <Link
                  key={p.path}
                  component={IntentLink}
                  href={erpPath(p.path)}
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
                        (Object.hasOwn(byPrefixAndName.fas, p.icon)
                          ? byPrefixAndName.fas[p.icon]
                          : undefined) ?? byPrefixAndName.fas['gear']
                      }
                    />
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="subtitle1" sx={{ overflowWrap: 'anywhere' }}>
                      {t(p.title)}
                    </Typography>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      sx={{ overflowWrap: 'anywhere' }}
                    >
                      {t(p.description)}
                    </Typography>
                  </Box>
                </Link>
              ))}
            </Box>
          </Box>
        ))}
      </Stack>
    </SettingsPage>
  )
}
