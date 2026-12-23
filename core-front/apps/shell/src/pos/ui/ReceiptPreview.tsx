'use client'
import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { ErrorAlert, T, useT } from '@eerp/core-front'
import type { WireTicket } from '../chain'
import { posClient, type PosClient } from '../client'
import { loadLogo, logoDataUrl, type Logo } from '../printer/logo'
import { receiptOf, ticketText } from '../printer/ticket'
import type { Bootstrap } from '../types'
import { version } from './Payment'
import type { MarketRow } from './PosMarkets'

/** A made-up sale, so the preview shows every part of a receipt. */
export const SAMPLE: WireTicket = {
  device_code: 'T01', number: 42, session_id: '', market_id: '', kind: 'sale', cancels_ref: null, issued_at: '2026-06-13T09:30:00Z',
  lines: [
    { product_id: '', variant_id: null, name: 'Miel de lavande 500 g', quantity: 2, unit_ttc: 850, total_ttc: 1700, tax: 89, rate_bp: 550 },
    { product_id: '', variant_id: null, name: 'Savon artisanal', quantity: 1, unit_ttc: 600, total_ttc: 600, tax: 100, rate_bp: 2000 },
  ],
  payments: [{ method: 'cash', amount: 2500, card_payment_id: null }], total_ttc: 2300, total_tax: 189, change: 200,
  grand_total: 0, prev_hash: '', hash: '3f9a1c7e00000000', signature: '',
}

/** Settings → Apps → Point of Sale: the receipt a market's till prints, from the same bootstrap the till reads. */
export function ReceiptPreview({ markets, client = posClient, getLogo = loadLogo }: { markets: MarketRow[]; client?: Pick<PosClient, 'bootstrap'>; getLogo?: typeof loadLogo }) {
  const t = useT()
  const [market, setMarket] = useState(markets[0]?.id ?? '')
  const [boot, setBoot] = useState<Bootstrap | null>(null)
  const [logo, setLogo] = useState<{ logo: Logo; url: string } | null>(null)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)

  useEffect(() => {
    if (!market) return
    let live = true
    setError(null); setBoot(null); setLogo(null)
    void (async () => {
      try {
        // since = now: the market and company without the catalog, which the preview doesn't need.
        const b = await client.bootstrap(market, new Date().toISOString())
        if (!live) return
        setBoot(b)
        const id = b.company.logo_id
        const l = id ? await getLogo(id, id) : null
        if (live && l) {
          const url = logoDataUrl(l)
          if (url) setLogo({ logo: l, url }) // an undrawable logo leaves no <img> at all
        }
      } catch (e) {
        if (live) setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
      }
    })()
    return () => { live = false }
  }, [market, client, getLogo])

  return (
    <Stack spacing={2}>
      <Typography variant="h5" component="h2"><T text="Receipt preview" /></Typography>
      {markets.length === 0 ? (
        <Typography color="text.secondary"><T text="Create a market to preview its receipt." /></Typography>
      ) : (
        <TextField select label={t('Market')} value={market} onChange={(e) => setMarket(e.target.value)} sx={{ maxWidth: 360, '& .MuiOutlinedInput-root': { minHeight: 56 } }}>
          {markets.map((m) => <MenuItem key={m.id} value={m.id}>{m.name}</MenuItem>)}
        </TextField>
      )}
      <ErrorAlert error={error} />
      {boot && (
        // 80 mm paper: 48 monospace columns, the logo in black and white as the printer draws it.
        <Paper variant="outlined" data-testid="receipt" sx={{ alignSelf: 'flex-start', p: 2, bgcolor: '#fff', color: '#000', maxWidth: '100%', overflowX: 'auto' }}>
          {logo && <Box component="img" src={logo.url} alt={t('Logo')} sx={{ display: 'block', mx: 'auto', mb: 1, maxWidth: '100%', imageRendering: 'pixelated' }} />}
          <Typography component="pre" sx={{ fontFamily: 'monospace', fontSize: 12, lineHeight: 1.3, whiteSpace: 'pre', m: 0 }}>
            {ticketText(receiptOf({ ...boot, logo: null }, SAMPLE, version())).join('\n')}
          </Typography>
        </Paper>
      )}
    </Stack>
  )
}
