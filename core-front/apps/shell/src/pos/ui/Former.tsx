'use client'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { Banner, BannerScope, BannerSlot, ErrorAlert, T, useT } from '@eerp/core-front'
import { ticketRef, type WireTicket } from '../chain'
import { posClient, type PosClient } from '../client'
import { dateTime, money, receiptOf, ticketText, zReportText } from '../printer/ticket'
import { cancelTicket, closeSession, PosRefusal, printLines, reprint } from '../session'
import { AlreadyCancelled, type LocalSession, type PosStore } from '../store'
import type { Bootstrap, ZReport } from '../types'
import { TOUCH } from './Collection'
import { parseCents } from './Home'
import { Lock } from './Lock'
import { printTicket, version } from './Payment'

type Err = { code: string; message: string } | null

/** Former collections: sessions → their tickets → a ticket (reprint, cancel), and closing the open session. */
export function Former({ store, boot, header, onBack, client = posClient, closeNow = false }: { store: PosStore; boot: Bootstrap; header?: ReactNode; onBack: () => void; client?: Pick<PosClient, 'sync' | 'closeSession'>; closeNow?: boolean }) {
  const t = useT()
  const m = (c: number) => money(c, boot.currency)
  const [sessions, setSessions] = useState<LocalSession[]>([])
  const [all, setAll] = useState<WireTicket[]>([])
  const [session, setSession] = useState<LocalSession | null>(null)
  const [ticket, setTicket] = useState<WireTicket | null>(null)
  const [gate, setGate] = useState(false)
  const [error, setError] = useState<Err>(null)
  const [closing, setClosing] = useState(false)
  const [count, setCount] = useState('')
  const [busy, setBusy] = useState(false)
  const [z, setZ] = useState<ZReport | null>(null)
  const [printAsk, setPrintAsk] = useState<WireTicket | null>(null)

  const fail = useCallback((e: unknown) => {
    if (e instanceof AlreadyCancelled) setError({ code: 'ALREADY_CANCELLED', message: t('This ticket is already cancelled') })
    else if (e instanceof PosRefusal) setError({ code: e.code, message: t(e.message) })
    else setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
  }, [t])

  const reload = useCallback(async () => {
    const [ss, ts] = await Promise.all([store.sessions(), store.tickets()])
    setSessions(ss); setAll(ts)
    return ss
  }, [store])
  useEffect(() => {
    reload().then((ss) => {
      // Opened from Home's Close session: straight to the open session's close dialog.
      const open = closeNow ? ss.find((x) => !x.closed_at) : undefined
      if (open) { setSession(open); setClosing(true) }
    }).catch(fail)
  }, [reload, fail, closeNow])

  const refOf = (x: WireTicket) => ticketRef(x.device_code, x.number)
  const cancelled = new Set(all.filter((x) => x.kind === 'cancel').map((x) => x.cancels_ref))

  async function doReprint(tk: WireTicket) {
    setError(null)
    try {
      const n = await reprint(store, tk)
      await printTicket(store, receiptOf(boot, tk, version(), n))
    } catch (e) { fail(e) }
  }

  async function doCancel(tk: WireTicket) {
    setGate(false); setError(null)
    try {
      const c = await cancelTicket(store, tk)
      await reload()
      setPrintAsk(c)
    } catch (e) { fail(e) }
  }

  async function doClose() {
    const cents = parseCents(count)
    if (cents === null) return
    setBusy(true); setError(null)
    try {
      const r = await closeSession(store, client, cents, boot.currency)
      setClosing(false); setCount('')
      const ss = await reload()
      setSession(ss.find((x) => x.id === session?.id) ?? null)
      setZ(r)
    } catch (e) {
      fail(e)
      const ss = await reload().catch(() => null) // the closing mark may have changed
      if (ss) setSession(ss.find((x) => x.id === session?.id) ?? null)
    } finally { setBusy(false) }
  }

  if (gate && ticket) {
    return <Lock marketId={boot.market.id} secret={boot.secret} title={t('Password to cancel this ticket')}
      onFailed={() => void store.logEvent('password_failed', { market: boot.market.id }).catch(() => undefined)}
      onCancel={() => setGate(false)} onUnlock={() => void doCancel(ticket)} />
  }

  const back = ticket ? () => setTicket(null) : session ? () => setSession(null) : onBack
  let body
  if (ticket) {
    const cards = ticket.payments.filter((p) => p.method === 'card').reduce((a, p) => a + p.amount, 0)
    const canCancel = ticket.kind === 'sale' && !cancelled.has(refOf(ticket))
    body = (
      <Stack spacing={2}>
        <Typography component="pre" sx={{ fontFamily: 'monospace', fontSize: 13, whiteSpace: 'pre', overflowX: 'auto', m: 0 }}>{ticketText(receiptOf(boot, ticket, version())).join('\n')}</Typography>
        {canCancel && cards > 0 && <Banner status="warning"><T text="Card part: refund it in the SumUp app" /> · {m(cards)}</Banner>}
        <Stack direction="row" spacing={1}>
          <Button variant="contained" sx={{ minHeight: TOUCH }} onClick={() => void doReprint(ticket)}><T text="Reprint" /></Button>
          {canCancel && <Button variant="outlined" color="error" sx={{ minHeight: TOUCH }} onClick={() => setGate(true)}><T text="Cancel ticket" /></Button>}
        </Stack>
      </Stack>
    )
  } else if (session) {
    const open = !session.closed_at
    const rows = all.filter((x) => x.session_id === session.id)
    body = (
      <Stack spacing={2}>
        <Stack direction="row" spacing={1}>
          {open && <Button variant="contained" sx={{ minHeight: TOUCH }} onClick={() => setClosing(true)}>{session.closing ? <T text="Retry close" /> : <T text="Close session" />}</Button>}
          {session.z && <Button variant="outlined" sx={{ minHeight: TOUCH }} onClick={() => setZ(session.z!)}><T text="Z report" /></Button>}
        </Stack>
        {rows.length === 0 && <Typography color="text.secondary"><T text="No ticket in this session." /></Typography>}
        <List>
          {rows.map((x) => (
            <ListItemButton key={x.number} sx={{ minHeight: TOUCH }} onClick={() => setTicket(x)}>
              <ListItemText primary={`${refOf(x)} · ${m(x.total_ttc)}`} secondary={dateTime(x.issued_at)} />
              {x.kind === 'cancel' && <Chip label={t('Cancellation')} />}
              {cancelled.has(refOf(x)) && <Chip color="error" label={t('Cancelled')} />}
            </ListItemButton>
          ))}
        </List>
      </Stack>
    )
  } else {
    body = (
      <List>
        {sessions.length === 0 && <Typography color="text.secondary"><T text="No session yet." /></Typography>}
        {sessions.map((s) => {
          // Closed sessions show their Z total; open ones show the net ticket total so far.
          const rows = all.filter((x) => x.session_id === s.id)
          const figure = s.z ? m(s.z.total_ttc) : rows.length ? m(rows.reduce((a, x) => a + x.total_ttc, 0)) : undefined
          return (
            <ListItemButton key={s.id} sx={{ minHeight: TOUCH }} onClick={() => setSession(s)}>
              <ListItemText primary={dateTime(s.opened_at)} secondary={figure} />
              <Chip color={s.closed_at ? 'default' : 'success'} label={s.closed_at ? t('Closed') : t('Open')} />
            </ListItemButton>
          )
        })}
      </List>
    )
  }

  return (
    <BannerScope>
      <Stack spacing={2} sx={{ p: 2, height: '100%', overflowY: 'auto' }}>
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <Button sx={{ minHeight: TOUCH }} onClick={back}><T text="Back" /></Button>
          <Typography variant="h5" component="h1"><T text="Former collections" /></Typography>
          {header}
        </Stack>
        <BannerSlot />
        <ErrorAlert error={closing ? null : error} />
        {body}
      </Stack>
      <Dialog open={closing} onClose={() => setClosing(false)} fullWidth maxWidth="xs">
        <DialogTitle><T text="Close session" /></DialogTitle>
        <BannerScope>
          <DialogContent>
            <BannerSlot />
            <Stack spacing={2} sx={{ pt: 1 }}>
              <TextField label={t('Cash counted (€)')} value={count} autoFocus onChange={(e) => setCount(e.target.value)} slotProps={{ htmlInput: { inputMode: 'decimal', style: { fontSize: 28 } } }} />
              <ErrorAlert error={closing ? error : null} />
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button sx={{ minHeight: TOUCH }} onClick={() => setClosing(false)}><T text="Cancel" /></Button>
            <Button variant="contained" sx={{ minHeight: TOUCH }} disabled={busy || parseCents(count) === null} onClick={() => void doClose()}><T text="Close" /></Button>
          </DialogActions>
        </BannerScope>
      </Dialog>
      <Dialog open={z !== null} onClose={() => setZ(null)}>
        <DialogTitle><T text="Z report" /></DialogTitle>
        <DialogContent>
          <Typography component="pre" sx={{ fontFamily: 'monospace', fontSize: 13, whiteSpace: 'pre', m: 0 }}>{z ? zReportText(z, boot.currency).join('\n') : ''}</Typography>
        </DialogContent>
        <DialogActions>
          <Button sx={{ minHeight: TOUCH }} onClick={() => { if (z) void printLines(store, zReportText(z, boot.currency)).catch(fail) }}><T text="Print" /></Button>
          <Button variant="contained" sx={{ minHeight: TOUCH }} onClick={() => setZ(null)}><T text="Done" /></Button>
        </DialogActions>
      </Dialog>
      <Dialog open={printAsk !== null} onClose={() => { setTicket(printAsk); setPrintAsk(null) }}>
        <DialogTitle><T text="Print ticket?" /></DialogTitle>
        <DialogActions>
          <Button sx={{ minHeight: TOUCH }} onClick={() => { setTicket(printAsk); setPrintAsk(null) }}><T text="No" /></Button>
          <Button variant="contained" sx={{ minHeight: TOUCH }} onClick={() => {
            const c = printAsk!
            setTicket(c); setPrintAsk(null)
            void printTicket(store, receiptOf(boot, c, version())).catch(fail)
          }}><T text="Yes" /></Button>
        </DialogActions>
      </Dialog>
    </BannerScope>
  )
}
