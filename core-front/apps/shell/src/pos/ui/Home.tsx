'use client'
import { useState, type ReactNode } from 'react'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { BannerScope, BannerSlot, ErrorAlert, T, useT } from '@eerp/core-front'
import type { PosStore } from '../store'
import type { SessionDraft } from '../types'
import { TOUCH } from './Collection'

/** "12,5" or "12.50" euros → 1250 cents; null when not a non-negative amount. */
export function parseCents(s: string): number | null {
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(s.trim())
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null
}

/** Home: New collection opens a session first (opening float) when none is open. */
export function Home({ store, marketId, title, header, onCollect, onLock }: { store: PosStore; marketId: string; title: string; header?: ReactNode; onCollect: (s: SessionDraft) => void; onLock: () => void }) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  const [float, setFloat] = useState('')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const big = { minHeight: 96, fontSize: 28 }

  const [refused, setRefused] = useState<{ code: string; message: string } | null>(null)
  async function start() {
    const cur = await store.currentSession()
    if (cur && cur.market_id !== marketId) setRefused({ code: 'OTHER_MARKET_SESSION', message: t('Close the session of the other market first') })
    else if (cur) onCollect(cur)
    else setAsking(true)
  }
  async function openSession() {
    const cents = parseCents(float)
    if (cents === null) return
    try {
      const s: SessionDraft = { id: crypto.randomUUID(), market_id: marketId, opened_at: new Date().toISOString(), opening_float: cents }
      await store.openSession(s)
      setAsking(false)
      onCollect(s)
      // Best-effort: the session is open either way, the event only records it.
      store.logEvent('session_open', { session: s.id, float: cents }).catch(() => undefined)
    } catch (e) {
      setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
    }
  }

  return (
    <Stack spacing={2} sx={{ p: 2, height: '100%' }}>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="h4" component="h1">{title}</Typography>
        {header}
      </Stack>
      <ErrorAlert error={refused} />
      <Button variant="contained" sx={big} onClick={() => void start()}><T text="New collection" /></Button>
      <Button variant="outlined" sx={big} onClick={onLock}><T text="Lock" /></Button>
      <Dialog open={asking} onClose={() => setAsking(false)} fullWidth maxWidth="xs">
        <DialogTitle><T text="Open a session" /></DialogTitle>
        <BannerScope>
        <DialogContent>
          <BannerSlot />
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField label={t('Opening float (€)')} value={float} autoFocus onChange={(e) => setFloat(e.target.value)} slotProps={{ htmlInput: { inputMode: 'decimal', style: { fontSize: 28 } } }} />
            <ErrorAlert error={error} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button sx={{ minHeight: TOUCH }} onClick={() => setAsking(false)}><T text="Cancel" /></Button>
          <Button variant="contained" sx={{ minHeight: TOUCH }} disabled={parseCents(float) === null} onClick={() => void openSession()}><T text="Open" /></Button>
        </DialogActions>
        </BannerScope>
      </Dialog>
    </Stack>
  )
}
