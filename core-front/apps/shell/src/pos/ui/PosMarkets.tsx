'use client'
import { useState } from 'react'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Container from '@mui/material/Container'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { ErrorAlert, IntentLink, erpPath, T, useT } from '@eerp/core-front'
import { posClient } from '../client'

export interface MarketRow { id: string; name: string }

// Go requires 4 to 64 characters; the market's password unlocks the till offline.
function PasswordDialog({ market, onClose }: { market: MarketRow | null; onClose: () => void }) {
  const t = useT()
  const [pw, setPw] = useState('')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const close = () => {
    setPw('')
    setError(null)
    onClose()
  }
  async function save() {
    setBusy(true)
    try {
      await posClient.setPassword(market!.id, pw)
      close()
    } catch (e) {
      setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={market !== null} onClose={close} fullWidth maxWidth="xs">
      <DialogTitle>{market?.name}: <T text="Set password" /></DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField type="password" label={t('New password')} value={pw} autoFocus autoComplete="new-password" onChange={(e) => setPw(e.target.value)} />
          <ErrorAlert error={error} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button sx={{ minHeight: 56 }} onClick={close}><T text="Cancel" /></Button>
        <Button variant="contained" sx={{ minHeight: 56 }} disabled={busy || pw.length < 4 || pw.length > 64} onClick={() => void save()}><T text="Save" /></Button>
      </DialogActions>
    </Dialog>
  )
}

export function PosMarkets({ markets, canSetPassword }: { markets: MarketRow[]; canSetPassword: boolean }) {
  const [target, setTarget] = useState<MarketRow | null>(null)
  return (
    <Container maxWidth="md" disableGutters>
      <Stack spacing={2}>
        <Typography variant="h4" component="h1"><T text="Point of Sale" /></Typography>
        {markets.length === 0 && <Typography color="text.secondary"><T text="No market yet. Create one in Markets." /></Typography>}
        {markets.map((m) => (
          <Card key={m.id} variant="outlined" sx={{ p: 2 }}>
            <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <Typography variant="h6" component="span">{m.name}</Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                {canSetPassword && <Button sx={{ minHeight: 56 }} onClick={() => setTarget(m)}><T text="Set password" /></Button>}
                <Button component={IntentLink} href={erpPath(`/pos/till?market=${m.id}`)} variant="contained" sx={{ minHeight: 56 }}>
                  <T text="Open the till" />
                </Button>
              </Stack>
            </Stack>
          </Card>
        ))}
      </Stack>
      <PasswordDialog market={target} onClose={() => setTarget(null)} />
    </Container>
  )
}
