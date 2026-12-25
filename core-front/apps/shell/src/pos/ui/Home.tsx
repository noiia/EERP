'use client'
import { useEffect, useState, type ReactNode } from 'react'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { BannerScope, BannerSlot, ErrorAlert, T, useT } from '@eerp/core-front'
import { checkOpenSession, openSession as openTodaySession, PosRefusal } from '../session'
import type { PosStore } from '../store'
import type { SessionDraft } from '../types'
import { TOUCH } from './Collection'

/** "12,5" or "12.50" euros → 1250 cents; null when not a non-negative amount. */
export function parseCents(s: string): number | null {
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(s.trim())
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null
}

/** Home: New collection opens a session first (opening float) when none is open; Close session ends the open one. */
export function Home({ store, marketId, title, header, onCollect, onLock, onFormer, onSettings, onCloseSession }: { store: PosStore; marketId: string; title: string; header?: ReactNode; onCollect: (s: SessionDraft) => void; onLock: () => void; onFormer?: () => void; onSettings?: () => void; onCloseSession?: () => void }) {
  const t = useT()
  const [current, setCurrent] = useState<SessionDraft | null>(null)
  useEffect(() => { store.currentSession().then(setCurrent).catch(() => setCurrent(null)) }, [store])
  const [asking, setAsking] = useState(false)
  const [float, setFloat] = useState('')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const big = { minHeight: 96, fontSize: 28 }

  const [refused, setRefused] = useState<{ code: string; message: string } | null>(null)
  async function start() {
    setRefused(null)
    const cur = await store.currentSession()
    if (!cur) { setAsking(true); return }
    try { checkOpenSession(cur, marketId); onCollect(cur) } catch (e) {
      if (e instanceof PosRefusal) setRefused({ code: e.code, message: t(e.message) }); else throw e
    }
  }
  async function openSession() {
    const cents = parseCents(float)
    if (cents === null) return
    try {
      const s = await openTodaySession(store, marketId, cents)
      setAsking(false)
      onCollect(s)
    } catch (e) {
      setError(e instanceof PosRefusal ? { code: e.code, message: t(e.message) } : { code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
    }
  }

  return (
    <Stack spacing={2} useFlexGap sx={{ p: 2, height: '100%', overflowY: 'auto' }}>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <Typography variant="h4" component="h1">{title}</Typography>
        {header}
      </Stack>
      <Stack spacing={2} sx={{ maxWidth: 560, width: '100%', mx: 'auto', my: 'auto' }}>
        <ErrorAlert error={refused} />
        <Button variant="contained" sx={big} onClick={() => void start()}><T text="New collection" /></Button>
        {onCloseSession && current && (
          <Button variant="outlined" color="warning" sx={big} onClick={onCloseSession}>{current.closing ? <T text="Retry close" /> : <T text="Close session" />}</Button>
        )}
        {onFormer && <Button variant="outlined" sx={big} onClick={onFormer}><T text="Former collections" /></Button>}
        {onSettings && <Button variant="outlined" sx={big} onClick={onSettings}><T text="Settings" /></Button>}
        <Button variant="outlined" sx={big} onClick={onLock}><T text="Lock" /></Button>
      </Stack>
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
