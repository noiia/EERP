'use client'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { Banner, ErrorAlert, T, useT } from '@eerp/core-front'
import { ticketRef, type WireLine, type WireTicket } from '../chain'
import { posClient, type CardPayment, type PosClient } from '../client'
import { addCash, addCheck, canAddCard, change, isComplete, overpaid, remaining, removeAt, settleCard, startCard, type PaymentState } from '../payment'
import { money, printHtml, ticketEscPos, type TicketPrint } from '../printer/ticket'
import { reconnectPrinter } from '../printer/transports'
import type { DeviceState, PosStore } from '../store'
import { PosApiError, type Bootstrap, type SessionDraft } from '../types'
import { TOUCH } from './Collection'

export const POLL_MS = 2000
/** After this long still pending, the cashier is asked what to do; the till never assumes a failure. */
export const UNKNOWN_MS = 120_000
const NOTES = [500, 1000, 2000, 5000]

export const version = () => process.env.EERP_VERSION || 'dev'

/** ESC/POS to the saved printer; the browser's print dialog when none is saved or it fails. */
export async function printTicket(store: PosStore, p: TicketPrint): Promise<void> {
  const saved = await store.printer()
  if (saved) {
    try {
      const tr = await reconnectPrinter(saved)
      if (tr) { await tr.write(ticketEscPos(p)); return }
    } catch { /* fall back to HTML below */ }
  }
  printHtml(p)
}

export interface PaymentProps {
  store: PosStore
  boot: Bootstrap
  device: DeviceState
  session: SessionDraft
  lines: WireLine[]
  online: boolean
  onBack: () => void
  onDone: () => void
  client?: Pick<PosClient, 'startCard' | 'cardStatus' | 'cancelCard'>
  pollMs?: number
  unknownMs?: number
  header?: ReactNode
}

export function Payment({ store, boot, device, session, lines, online, onBack, onDone, client = posClient, pollMs = POLL_MS, unknownMs = UNKNOWN_MS, header }: PaymentProps) {
  const t = useT()
  const m = (c: number) => money(c, boot.currency)
  const total = lines.reduce((a, l) => a + l.total_ttc, 0)
  const [st, setSt] = useState<PaymentState>({ total, payments: [], pendingCard: null })
  const [ready, setReady] = useState(false)
  const [entry, setEntry] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [unknown, setUnknown] = useState(false)
  const [waitKey, setWaitKey] = useState(0)
  const [ticket, setTicket] = useState<WireTicket | null>(null)
  const starting = useRef(false)
  const issuing = useRef(false)

  // Review Focus 2: a card left pending (reload, crash) is resumed, never started again.
  useEffect(() => {
    let live = true
    void (async () => {
      let id = await store.pendingCard()
      // Crash between issuing a ticket and clearing the id: that card is already on a ticket.
      if (id && (await store.pending()).tickets.some((tk) => tk.payments.some((p) => p.card_payment_id === id))) {
        await store.setPendingCard(null)
        id = null
      }
      if (!live) return
      if (id) setSt((s) => startCard(s, id, 0)) // amount comes from the first poll
      setReady(true)
    })()
    return () => { live = false }
  }, [store])

  const apply = useCallback(async (r: CardPayment) => {
    // The pending id stays stored until the ticket is issued, so a successful card survives a crash.
    if (r.status === 'failed' || r.status === 'cancelled') {
      await store.setPendingCard(null)
      setNotice(t('The card payment did not go through. Pick another method.'))
    }
    if (r.status !== 'pending') setUnknown(false)
    setSt((s) => settleCard(s, r))
  }, [store, t])

  const applyRef = useRef(apply)
  applyRef.current = apply
  const pendingId = st.pendingCard?.id
  useEffect(() => {
    if (!pendingId) return
    let stop = false
    const since = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const r = await client.cardStatus(pendingId)
        if (!stop) await applyRef.current(r)
      } catch { /* offline or transient: keep polling */ }
      if (stop) return
      if (Date.now() - since >= unknownMs) setUnknown(true)
      timer = setTimeout(() => void tick(), pollMs)
    }
    void tick()
    return () => { stop = true; clearTimeout(timer) }
  }, [pendingId, waitKey, client, pollMs, unknownMs])

  const amount = entry ? Number(entry) : remaining(st)
  const cardReady = online && !!boot.market.reader_id && boot.market.allow_card

  async function card() {
    if (starting.current || !cardReady || !canAddCard(st, amount)) return
    starting.current = true
    setNotice(null)
    setError(null)
    try {
      const r = await client.startCard({ device_id: device.id, market_id: boot.market.id, amount })
      await store.setPendingCard(r.id)
      setSt((s) => startCard(s, r.id, amount))
      setEntry('')
    } catch (e) {
      if (e instanceof PosApiError && e.code === 'CARD_PENDING') setNotice(t('A card payment is still in progress on this reader'))
      else if (e instanceof PosApiError) setError({ code: e.code ?? 'ERROR', message: e.message })
      else setError({ code: 'OFFLINE', message: t('Could not reach the server. Check the reader before trying again.') })
    } finally {
      starting.current = false
    }
  }

  async function cancelCard() {
    if (!pendingId) return
    try { await apply(await client.cancelCard(pendingId)) } catch (e) { setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) }) }
  }

  const issue = useCallback(async (s: PaymentState) => {
    if (issuing.current) return
    issuing.current = true
    setError(null)
    try {
      const tk = await store.issueTicket({
        session_id: session.id, market_id: boot.market.id, kind: 'sale', cancels_ref: null, issued_at: new Date().toISOString(),
        lines, payments: s.payments, total_ttc: s.total, total_tax: lines.reduce((a, l) => a + l.tax, 0), change: change(s),
      })
      await store.logEvent('sale', { ref: ticketRef(tk.device_code, tk.number), total: tk.total_ttc })
      await store.setPendingCard(null)
      setTicket(tk)
    } catch (e) {
      issuing.current = false
      setError({ code: 'TICKET_ERROR', message: e instanceof Error ? e.message : String(e) })
    }
  }, [store, session.id, boot.market.id, lines])

  const complete = ready && isComplete(st)
  useEffect(() => { if (complete) void issue(st) }, [complete, issue, st])

  async function finish(print: boolean) {
    if (print && ticket) {
      await printTicket(store, { company: boot.company, market: boot.market.name, footer: boot.market.footer, currency: boot.currency, ticket, version: version() })
        .catch((e) => setError({ code: 'PRINT_ERROR', message: e instanceof Error ? e.message : String(e) }))
    }
    onDone()
  }

  const key = (k: string) => setEntry((e) => (k === '⌫' ? e.slice(0, -1) : (e + k).replace(/^0+/, '').slice(0, 7)))
  const open = !st.pendingCard && remaining(st) > 0 && ready
  const big = { minHeight: TOUCH, fontSize: 22 }
  const methods = { cash: t('Cash'), card: t('Card'), check: t('Check') }

  return (
    <Stack sx={{ height: '100%', p: 1, gap: 1, overflowY: 'auto' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Button sx={big} disabled={st.payments.length > 0 || !!st.pendingCard || !!ticket} onClick={onBack}><T text="Back" /></Button>
        <Box sx={{ flex: 1 }} />
        {header}
      </Stack>
      <Typography variant="h6" color="text.secondary"><T text="Remaining" /></Typography>
      <Typography sx={{ fontSize: 56, fontWeight: 700, lineHeight: 1 }} data-testid="remaining">{m(remaining(st))}</Typography>
      {change(st) > 0 && <Typography variant="h4" data-testid="change"><T text="Change" /> {m(change(st))}</Typography>}
      <Typography color="text.secondary"><T text="Total incl. tax" /> {m(total)}</Typography>
      {notice && <Banner status="warning">{notice}</Banner>}
      {overpaid(st) && <Banner status="warning"><T text="The card payment is larger than this basket: add products or check the reader." /></Banner>}
      <ErrorAlert error={error} />

      {st.payments.map((p, i) => (
        <Stack key={i} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography sx={{ flex: 1 }}>{methods[p.method]}</Typography>
          <Typography>{m(p.amount)}</Typography>
          {p.method !== 'card' && !ticket && <Button sx={{ minHeight: TOUCH }} onClick={() => setSt((s) => removeAt(s, i))}><T text="Remove" /></Button>}
        </Stack>
      ))}

      {st.pendingCard && (
        <Stack spacing={1} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          {unknown
            ? <Typography variant="h6"><T text="Card payment status unknown — check the SumUp app" /></Typography>
            : <Typography variant="h6"><T text="Waiting for the card reader…" /></Typography>}
          <Stack direction="row" spacing={1}>
            {unknown && <Button variant="outlined" sx={big} onClick={() => { setUnknown(false); setWaitKey((k) => k + 1) }}><T text="Keep waiting" /></Button>}
            <Button variant="outlined" color="error" sx={big} onClick={() => void cancelCard()}>{unknown ? <T text="Cancel on reader" /> : <T text="Cancel" />}</Button>
          </Stack>
        </Stack>
      )}

      {open && (
        <>
          <Typography variant="h5" data-testid="entry">{m(amount)}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1, maxWidth: 420 }}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', '⌫'].map((k) => <Button key={k} variant="outlined" sx={big} onClick={() => key(k)}>{k}</Button>)}
          </Box>
          {boot.market.allow_cash && (
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
              {NOTES.map((n) => <Button key={n} variant="outlined" sx={big} onClick={() => { setSt((s) => addCash(s, n)); setEntry('') }}>{m(n)}</Button>)}
            </Stack>
          )}
          <Stack direction="row" spacing={1}>
            {boot.market.allow_cash && <Button variant="contained" sx={{ ...big, flex: 1 }} onClick={() => { setSt((s) => addCash(s, amount)); setEntry('') }}><T text="Cash" /></Button>}
            {boot.market.allow_card && <Button variant="contained" sx={{ ...big, flex: 1 }} disabled={!cardReady || !canAddCard(st, amount)} onClick={() => void card()}><T text="Card" /></Button>}
            {boot.market.allow_check && <Button variant="contained" sx={{ ...big, flex: 1 }} disabled={amount > remaining(st)} onClick={() => { setSt((s) => addCheck(s, amount)); setEntry('') }}><T text="Check" /></Button>}
          </Stack>
          {boot.market.allow_card && !cardReady && <Typography color="text.secondary">{online ? <T text="No card reader on this market." /> : <T text="Card is unavailable offline." />}</Typography>}
        </>
      )}
      {error?.code === 'TICKET_ERROR' && <Button variant="contained" sx={big} onClick={() => void issue(st)}><T text="Try again" /></Button>}

      <Dialog open={ticket !== null}>
        <DialogTitle><T text="Print ticket?" /></DialogTitle>
        <DialogActions>
          <Button sx={{ ...big, minWidth: 120 }} onClick={() => void finish(false)}><T text="No" /></Button>
          <Button variant="contained" sx={{ ...big, minWidth: 120 }} onClick={() => void finish(true)}><T text="Yes" /></Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
