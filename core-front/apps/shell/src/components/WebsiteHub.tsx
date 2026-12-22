'use client'
import Box from '@mui/material/Box'
import Card from '@mui/material/Card'
import CardActionArea from '@mui/material/CardActionArea'
import Container from '@mui/material/Container'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { erpPath, IntentLink, useT } from '@eerp/core-front'
import { WEBSITE_HUB_GROUPS as GROUPS } from './website-hub-groups'

// Client Component: `CardActionArea component={IntentLink}` can't cross the Server/Client
// boundary as a prop from the page (Next: "Functions cannot be passed directly to
// Client Components"), same reason as AppsList. Same card grid as the Settings hub,
// grouped by what an admin is doing.

export default function WebsiteHub() {
  const t = useT()
  return (
    <Container maxWidth={false} sx={{ py: 6 }}>
      <Typography variant="h4" component="h1" sx={{ mb: 4 }}>{t('Website')}</Typography>
      <Stack spacing={4}>
        {GROUPS.map((g, gi) => (
          <Box component="section" key={g.title} aria-labelledby={`website-hub-${gi}`}>
            <Typography id={`website-hub-${gi}`} variant="subtitle2" component="h2" color="text.secondary" sx={{ mb: 1.5 }}>{t(g.title)}</Typography>
            <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(3, 1fr)' } }}>
              {g.pages.map((p) => (
                <Card key={p.path} variant="outlined">
                  <CardActionArea component={IntentLink} href={erpPath(p.path)} sx={{ p: 2, height: '100%' }}>
                    <Stack spacing={1}>
                      <Typography variant="subtitle1">{t(p.title)}</Typography>
                      <Typography variant="body2" color="text.secondary">{t(p.description)}</Typography>
                    </Stack>
                  </CardActionArea>
                </Card>
              ))}
            </Box>
          </Box>
        ))}
      </Stack>
    </Container>
  )
}
