'use client'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import { Banner, bannerColors, ErrorAlert, T, useT } from '@eerp/core-front'
import { ticketRef, type WireTicket } from '../chain'
import { posClient, type CardPayment, type PosClient } from '../client'
import { addCash, addCheck, canAddCard, change, dropCard, isComplete, overpaid, remaining, removeAt, settleCard, startCard, type PaymentState } from '../payment'
import { money, printHtml, receiptOf, ticketEscPos, type TicketPrint } from '../printer/ticket'
import { reconnectPrinter } from '../printer/transports'
import type { DeviceState, PosStore } from '../store'
import { PosApiError, PosRefusal, type BasketItem, type Bootstrap, type CardSale, type SessionDraft } from '../types'
import { basketLines, TOUCH } from './Collection'

export const POLL_MS = 2000
/** After this long still pending, the cashier is asked what to do; the till never assumes a failure. */
export const UNKNOWN_MS = 120_000
/** Change above this asks for a confirmation (a mistyped note or amount). */
export const BIG_CHANGE = 2000
const NOTES = [500, 1000, 2000, 5000]
/** DESIGN.md `amount` token: 28/36, bold, tabular lining figures. */
const amountSx = { fontSize: '1.75rem', lineHeight: '2.25rem', fontWeight: 700, fontFeatureSettings: '"tnum" 1, "lnum" 1' } as const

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
  basket: BasketItem[]
  online: boolean
  onBack: () => void
  onDone: () => void
  client?: Pick<PosClient, 'startCard' | 'cardStatus' | 'cancelCard'>
  pollMs?: number
  unknownMs?: number
  header?: ReactNode
}

type Err = { code: string; message: string } | null

export function Payment({ store, boot, device, session, basket, online, onBack, onDone, client = posClient, pollMs = POLL_MS, unknownMs = UNKNOWN_MS, header }: PaymentProps) {
  const t = useT()
  const theme = useTheme()
  const m = (c: number) => money(c, boot.currency)
  const lines = useMemo(() => basketLines(basket, boot.tax_included), [basket, boot.tax_included])
  const total = lines.reduce((a, l) => a + l.total_ttc, 0)
  const [st, setSt] = useState<PaymentState>({ total, payments: [], pendingCard: null })
  const [ready, setReady] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [resumed, setResumed] = useState<{ id: string; amount: number }[]>([])
  // null = the remaining amount (the default); a string = the cents typed, editable from that default.
  const [entry, setEntry] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'warning' | 'error'; text: string } | null>(null)
  const [error, setError] = useState<Err>(null)
  const [unknown, setUnknown] = useState(false)
  // Paired background/text like Banner: `*.light` alone leaves the ink on an
  // even lighter background in dark mode (well below 4.5:1).
  const pendingColors = bannerColors(theme, unknown ? 'warning' : 'info')
  const [waitKey, setWaitKey] = useState(0)
  const [ticket, setTicket] = useState<WireTicket | null>(null)
  const [confirmCash, setConfirmCash] = useState<number | null>(null)
  const [discarding, setDiscarding] = useState<{ id: string; amount: number } | null>(null)
  const starting = useRef(false)
  const issuing = useRef(false)
  // This market's stored card sale, mirrored so writes never race a state update.
  const sale = useRef<CardSale | null>(null)

  const persist = useCallback(async (f: (cards: CardSale['cards']) => CardSale['cards']) => {
    const cards = f(sale.current?.cards ?? [])
    const next = cards.length ? { marketId: boot.market.id, marketName: boot.market.name, basket, cards } : null
    sale.current = next
    await store.saveCardSale(next)
  }, [store, boot.market.id, boot.market.name, basket])

  // Review Focus 2: a card left pending or successful by an interrupted sale is resumed, never started again.
  useEffect(() => {
    let live = true
    void (async () => {
      if ((await store.currentSession())?.closing) { // never ready: nothing can be paid into a closing session
        if (live) setError({ code: 'SESSION_CLOSING', message: t('Closing in progress — retry the close') })
        return
      }
      let c = await store.cardSale()
      if (c && c.marketId !== boot.market.id) { // another market's charge: never applied here
        if (live) { setBlocked(true); setReady(true) }
        return
      }
      if (c) {
        // Crash between issuing a ticket and clearing the sale: those cards are already on a ticket.
        const used = new Set((await store.pending()).tickets.flatMap((tk) => tk.payments.map((p) => p.card_payment_id)))
        const cards = c.cards.filter((x) => !used.has(x.id))
        if (cards.length !== c.cards.length) { c = cards.length ? { ...c, cards } : null; await store.saveCardSale(c) }
      }
      if (!live) return
      sale.current = c
      if (c) {
        const pending = c.cards.find((x) => x.status === 'pending')
        setSt((s) => ({
          ...s,
          payments: c.cards.filter((x) => x.status === 'successful').map((x) => ({ method: 'card' as const, amount: x.amount, card_payment_id: x.id })),
          pendingCard: pending ? { id: pending.id, amount: pending.amount } : null,
        }))
        setResumed(c.cards.map(({ id, amount }) => ({ id, amount })))
      }
      setReady(true)
    })()
    return () => { live = false }
  }, [store, boot.market.id, t])

  const apply = useCallback(async (r: CardPayment) => {
    if (r.status === 'failed' || r.status === 'cancelled') {
      await persist((cs) => cs.filter((x) => x.id !== r.id))
      setNotice({ kind: 'error', text: t('The card payment did not go through. Pick another method.') })
    } else if (r.status === 'successful') {
      // Stays stored until the ticket is issued, so a successful card survives a crash.
      await persist((cs) => cs.map((x) => (x.id === r.id ? { ...x, amount: r.amount, status: 'successful' as const } : x)))
    }
    if (r.status !== 'pending') setUnknown(false)
    setSt((s) => settleCard(s, r))
  }, [persist, t])

  const applyRef = useRef(apply)
  useEffect(() => { applyRef.current = apply }, [apply])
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

  const amount = entry === null ? remaining(st) : Number(entry || '0')
  const cardReady = online && !!boot.market.reader_id && boot.market.allow_card && !blocked

  async function card() {
    if (starting.current || !cardReady || !canAddCard(st, amount)) return
    starting.current = true
    setNotice(null)
    setError(null)
    try {
      const r = await client.startCard({ device_id: device.id, market_id: boot.market.id, amount })
      await persist((cs) => [...cs, { id: r.id, amount, status: 'pending' }]) // appended: an earlier card is never overwritten
      setSt((s) => startCard(s, r.id, amount))
      setEntry(null)
    } catch (e) {
      if (e instanceof PosApiError && e.code === 'CARD_PENDING') setNotice({ kind: 'warning', text: t('A card payment is still in progress on this reader') })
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

  async function discard(c: { id: string; amount: number }) {
    setDiscarding(null)
    try {
      await store.discardCard(c.id, c.amount) // card removed and event logged together: a retry never logs twice
      sale.current = await store.cardSale()
      setSt((s) => dropCard(s, c.id))
      setResumed((rs) => rs.filter((x) => x.id !== c.id))
    } catch (e) {
      setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
    }
  }

  const issue = useCallback(async (s: PaymentState) => {
    if (issuing.current) return
    issuing.current = true
    setError(null)
    let tk: WireTicket
    try {
      tk = await store.issueTicket({
        session_id: session.id, market_id: boot.market.id, kind: 'sale', cancels_ref: null, issued_at: new Date().toISOString(),
        lines, payments: s.payments, total_ttc: s.total, total_tax: lines.reduce((a, l) => a + l.tax, 0), change: change(s),
      }, { clearCardSale: sale.current !== null })
    } catch (e) {
      issuing.current = false // nothing was stored: retrying is safe
      setError(e instanceof PosRefusal ? { code: e.code, message: t(e.message) } : { code: 'TICKET_ERROR', message: e instanceof Error ? e.message : String(e) })
      return
    }
    // A ticket is stored: from here nothing may issue again (issuing stays set).
    sale.current = null
    setTicket(tk)
    try {
      await store.logEvent('sale', { ref: ticketRef(tk.device_code, tk.number), total: tk.total_ttc })
    } catch (e) {
      setError({ code: 'EVENT_ERROR', message: e instanceof Error ? e.message : String(e) })
    }
  }, [store, session.id, boot.market.id, lines, t])

  const complete = ready && isComplete(st)
  useEffect(() => { if (complete) void issue(st) }, [complete, issue, st])

  async function finish(print: boolean) {
    if (print && ticket) {
      await printTicket(store, receiptOf(boot, ticket, version()))
        .catch((e) => setError({ code: 'PRINT_ERROR', message: e instanceof Error ? e.message : String(e) }))
    }
    onDone()
  }

  function cash(given: number) {
    if (change(addCash(st, given)) > BIG_CHANGE) setConfirmCash(given)
    else setSt((s) => addCash(s, given))
    setEntry(null)
  }

  // Backspace edits the shown amount (the remaining one by default); a digit on the default starts a new amount.
  const key = (k: string) => setEntry((e) => (k === '⌫' ? (e ?? String(remaining(st))).slice(0, -1) : ((e ?? '') + k).replace(/^0+/, '').slice(0, 7)))
  const open = !st.pendingCard && remaining(st) > 0 && ready
  const dialogOpen = confirmCash !== null || discarding !== null || ticket !== null
  const keyRef = useRef({ key, active: false })
  // Layout effect: up to date before the screen shows, so no key typed as it appears is dropped.
  useLayoutEffect(() => { keyRef.current = { key, active: open && !dialogOpen } })
  // A keyboard or numpad types the amount like the on-screen keys (in cents: 1, 2, 5, 0 → 12,50).
  // One listener for the screen's life, reading the current state: no key falls between two registrations.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { key: press, active } = keyRef.current
      if (!active || e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]'))) return
      if (/^[0-9]$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') press('⌫')
      else if (e.key === 'Delete') setEntry('')
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const big = { minHeight: TOUCH, fontSize: 22 }
  const methods = { cash: t('Cash'), card: t('Card'), check: t('Check') }
  const resumedIds = new Set(resumed.map((r) => r.id))
  // Back keeps the stored card sale (its basket is restored), so only resumed cards may stand.
  const canBack = !st.pendingCard && !ticket && st.payments.every((p) => p.method === 'card' && resumedIds.has(p.card_payment_id ?? ''))

  return (
    <Stack sx={{ height: '100%', p: 1, gap: 1, overflowY: 'auto' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Button sx={big} disabled={!canBack} onClick={onBack}><T text="Back" /></Button>
        <Box sx={{ flex: 1 }} />
        {header}
      </Stack>
      <Typography variant="h6" color="text.secondary"><T text="Remaining" /></Typography>
      <Typography sx={amountSx} data-testid="remaining">{m(remaining(st))}</Typography>
      {change(st) > 0 && (
        <Stack spacing={0}>
          <Typography variant="subtitle2" color="text.secondary"><T text="Change" /></Typography>
          <Typography sx={amountSx} data-testid="change">{m(change(st))}</Typography>
        </Stack>
      )}
      <Typography color="text.secondary"><T text="Total incl. tax" /> {m(total)}</Typography>
      {resumed.map((r) => <Banner key={r.id} status="warning"><T text="Card payment from an interrupted sale:" /> {m(r.amount)}</Banner>)}
      {notice && <Banner status={notice.kind}>{notice.text}</Banner>}
      {overpaid(st) && <Banner status="warning"><T text="The card payment is larger than this basket: add products or check the reader." /></Banner>}
      <ErrorAlert error={error} />

      {st.payments.map((p, i) => (
        <Stack key={p.card_payment_id ?? `p${i}`} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography sx={{ flex: 1 }}>{methods[p.method]}</Typography>
          <Typography>{m(p.amount)}</Typography>
          {p.method === 'card' && <Chip color="success" size="small" label={t('Card payment successful')} />}
          {p.method !== 'card' && !ticket && <Button sx={{ minHeight: TOUCH }} onClick={() => setSt((s) => removeAt(s, i))}><T text="Remove" /></Button>}
          {p.method === 'card' && !ticket && resumedIds.has(p.card_payment_id ?? '') && (
            <Button color="error" sx={{ minHeight: TOUCH }} onClick={() => setDiscarding({ id: p.card_payment_id!, amount: p.amount })}><T text="Refunded in SumUp, discard" /></Button>
          )}
        </Stack>
      ))}

      {st.pendingCard && (
        <Stack spacing={1} data-testid={unknown ? 'card-unknown' : 'card-waiting'} role={unknown ? 'alert' : 'status'} sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: pendingColors.bg, color: pendingColors.fg }}>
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
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', maxWidth: 420 }}>
            <Box sx={{ flex: 1, px: 2, py: 1, border: 2, borderRadius: 1, borderColor: entry === null ? 'divider' : 'primary.main' }}>
              <Typography variant="caption" color="text.secondary"><T text="Amount" /></Typography>
              <Typography variant="h5" data-testid="entry">{m(amount)}</Typography>
            </Box>
            <Button variant="outlined" sx={{ ...big, minWidth: 96 }} disabled={entry === null} onClick={() => setEntry(null)}><T text="Max" /></Button>
          </Stack>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1, maxWidth: 420 }}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', '⌫'].map((k) => (
              <Button key={k} variant="outlined" sx={big} aria-label={k === '⌫' ? t('Delete') : undefined} onClick={() => key(k)}>{k}</Button>
            ))}
          </Box>
          {boot.market.allow_cash && (
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
              {NOTES.map((n) => <Button key={n} variant="outlined" sx={big} onClick={() => cash(n)}>{m(n)}</Button>)}
            </Stack>
          )}
          <Stack direction="row" spacing={1}>
            {boot.market.allow_cash && <Button variant="contained" sx={{ ...big, flex: 1 }} onClick={() => cash(amount)}><T text="Cash" /></Button>}
            {boot.market.allow_card && <Button variant="contained" sx={{ ...big, flex: 1 }} disabled={!cardReady || !canAddCard(st, amount)} onClick={() => void card()}><T text="Card" /></Button>}
            {boot.market.allow_check && <Button variant="contained" sx={{ ...big, flex: 1 }} disabled={amount > remaining(st)} onClick={() => { setSt((s) => addCheck(s, amount)); setEntry(null) }}><T text="Check" /></Button>}
          </Stack>
          {boot.market.allow_card && !cardReady && (
            <Banner status="warning">
              {blocked ? <T text="Resolve the other market's card payment first." /> : !online ? <T text="Card is unavailable offline." /> : <T text="No card reader on this market." />}
            </Banner>
          )}
        </>
      )}
      {error?.code === 'TICKET_ERROR' && <Button variant="contained" sx={big} onClick={() => void issue(st)}><T text="Try again" /></Button>}

      <Dialog open={confirmCash !== null} onClose={() => setConfirmCash(null)}>
        <DialogTitle><T text="Give this change?" /></DialogTitle>
        <DialogContent><Typography variant="h4">{confirmCash !== null && m(change(addCash(st, confirmCash)))}</Typography></DialogContent>
        <DialogActions>
          <Button sx={big} onClick={() => setConfirmCash(null)}><T text="Cancel" /></Button>
          <Button variant="contained" sx={big} onClick={() => { const g = confirmCash!; setConfirmCash(null); setSt((s) => addCash(s, g)) }}><T text="Confirm" /></Button>
        </DialogActions>
      </Dialog>
      <Dialog open={discarding !== null} onClose={() => setDiscarding(null)}>
        <DialogTitle><T text="Discard this card payment?" /></DialogTitle>
        <DialogContent><Typography><T text="Only do this once the customer has been refunded in the SumUp app." /> {discarding && m(discarding.amount)}</Typography></DialogContent>
        <DialogActions>
          <Button sx={big} onClick={() => setDiscarding(null)}><T text="Cancel" /></Button>
          <Button variant="contained" color="error" sx={big} onClick={() => void discard(discarding!)}><T text="Discard" /></Button>
        </DialogActions>
      </Dialog>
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
