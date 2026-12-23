import Box from '@mui/material/Box'
import Container from '@mui/material/Container'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { T } from '@eerp/core-front'
import { requireAuth } from '@/lib/session'
import { getLegalNotice } from '@/website/public-api'
import { LegalNoticeView } from '@/website/LegalNoticeView'

// The workspace's legal notice, readable by every ERP user (it is public anyway,
// so it is read from the public route — no settings permission needed).
// The internal wrapper owns the ERP reading typography: a single 720 px column
// (DESIGN.md Layout) with the page insets. The shared LegalNoticeView body is
// left untouched so the public site renders exactly as before.
export default async function ErpLegalNoticePage() {
  await requireAuth('/legal-notice')
  const legal = await getLegalNotice()
  return (
    <Container sx={{ px: { xs: 1.5, sm: 2, lg: 3 }, py: { xs: 1.5, sm: 2, lg: 3 } }}>
      <Box sx={{ maxWidth: 720, width: '100%', mx: 'auto' }}>
        <Stack spacing={3}>
          <Typography variant="h4" component="h1">
            <T text="Legal notice" />
          </Typography>
          {legal ? (
            <LegalNoticeView legal={legal} />
          ) : (
            <Typography color="text.secondary">
              <T text="No legal notice has been set yet." />
            </Typography>
          )}
        </Stack>
      </Box>
    </Container>
  )
}
