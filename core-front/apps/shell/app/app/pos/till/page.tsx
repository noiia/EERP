'use client'
import { use } from 'react'
import { Button, Card, Stack, Typography } from '@mui/material'
import { IntentLink, T, erpPath } from '@eerp/core-front'
import { Till } from '@/pos/ui/Till'

// Client-only on purpose: no server requireAuth, so the till renders offline from its cache.
export default function TillPage({ searchParams }: { searchParams: Promise<{ market?: string | string[] }> }) {
  const m = use(searchParams).market
  const market = Array.isArray(m) ? m[0] : m
  if (!market) {
    // Inside the layout's .erp-page inset: a structured empty state, not a bare line,
    // with the market picker as its action.
    return (
      <Card variant="outlined" sx={{ p: 4, maxWidth: 560, mx: 'auto', mt: 4 }}>
        <Stack spacing={2}>
          <Typography variant="h5" component="h1">
            <T text="Point of Sale" />
          </Typography>
          <Typography color="text.secondary">
            <T text="Pick a market first." />
          </Typography>
          <Button
            component={IntentLink}
            href={erpPath('/pos')}
            variant="contained"
            sx={{ minHeight: 44, alignSelf: 'flex-start' }}
          >
            <T text="Choose a market" />
          </Button>
        </Stack>
      </Card>
    )
  }
  return <Till marketId={market} />
}
