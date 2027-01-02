import 'fake-indexeddb/auto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getContrastRatio, ThemeProvider } from '@mui/material/styles'
import { buildAppTheme, DEFAULT_PALETTE, erpColors } from '@eerp/core-front'
import { generateDeviceKey, genesis } from '../chain'
import { openPosStore, type DeviceState, type PosStore } from '../store'
import { ticketEscPos } from '../printer/ticket'
import { PosApiError, type BasketItem, type Bootstrap, type CardSale, type SessionDraft } from '../types'

const printHtml = vi.fn()
const reconnectPrinter = vi.fn()
vi.mock('../printer/ticket', async (orig) => ({ ...(await orig<typeof import('../printer/ticket')>()), printHtml: (...a: unknown[]) => printHtml(...a) }))
vi.mock('../printer/transports', () => ({ reconnectPrinter: (...a: unknown[]) => reconnectPrinter(...a) }))

import { Payment, printTicket } from './Payment'

const market = { id: 'm1', name: 'Market', company_id: null, reader_id: 'r1', header: '', footer: 'Merci', allow_cash: true, allow_card: true, allow_check: true }
const boot = { market, company: { name: 'Co', address: 'A', siret: 'S', vat: 'V' }, currency: 'EUR', tax_included: true, products: [] } as unknown as Bootstrap
const session: SessionDraft = { id: 's1', market_id: 'm1', opened_at: '2026-11-28T08:00:00Z', opening_float: 0 }
const basketOf = (total: number): BasketItem[] => [{ product: { id: 'p', name: 'Miel', reference: '', picture: false, unit_price: total / 100, uom: '', taxes: [], variants: [] }, variant: null, quantity: 1 }]
const line = (total: number) => ({ product_id: 'p', variant_id: null, name: 'Miel', quantity: 1, unit_ttc: total, total_ttc: total, tax: 0, rate_bp: 0 })
const saleOf = (cards: CardSale['cards'], marketId = 'm1', total = 1000): CardSale => ({ marketId, marketName: marketId === 'm1' ? 'Market' : 'Sunday market', basket: basketOf(total), cards })

let store: PosStore
let device: DeviceState
const client = { startCard: vi.fn(), cardStatus: vi.fn(), cancelCard: vi.fn() }
const onDone = vi.fn()

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await openPosStore()
  const g = await genesis('dev')
  device = { id: 'dev', code: 'T01', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 }
  await store.saveDevice(device)
  for (const f of [client.startCard, client.cardStatus, client.cancelCard, onDone, printHtml, reconnectPrinter]) f.mockReset()
})

function show(total: number, props: Partial<Parameters<typeof Payment>[0]> = {}) {
  return render(<Payment store={store} boot={boot} device={device} session={session} basket={basketOf(total)} online onBack={() => {}} onDone={onDone} client={client} pollMs={10} {...props} />)
}
function showDark(total: number, props: Partial<Parameters<typeof Payment>[0]> = {}) {
  return render(
    <ThemeProvider theme={buildAppTheme(DEFAULT_PALETTE, 'dark')}>
      <Payment store={store} boot={boot} device={device} session={session} basket={basketOf(total)} online onBack={() => {}} onDone={onDone} client={client} pollMs={10} {...props} />
    </ThemeProvider>,
  )
}
const rgb = (hex: string) => `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16)).join(', ')})`
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const printPrompt = () => screen.findByText('Print ticket?', {}, { timeout: 3000 })

describe('Payment', () => {
  it('refuses to take a payment into a closing session', async () => {
    await store.openSession(session)
    await store.markClosing('s1', true)
    show(1000)
    expect(await screen.findByText('Closing in progress — retry the close')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Card' })?.hasAttribute('disabled') ?? true).toBe(true)
    expect(client.startCard).not.toHaveBeenCalled()
  })

  it('card success completes and issues the ticket', async () => {
    client.startCard.mockResolvedValue({ id: 'c1', status: 'pending' })
    client.cardStatus.mockResolvedValueOnce({ id: 'c1', status: 'pending', amount: 1000 }).mockResolvedValue({ id: 'c1', status: 'successful', amount: 1000 })
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('Waiting for the card reader…')).toBeInTheDocument()
    await waitFor(async () => expect((await store.cardSale())?.cards[0]).toMatchObject({ id: 'c1', amount: 1000 }))
    expect((await store.cardSale())!.basket).toEqual(basketOf(1000))
    await printPrompt()
    expect(client.startCard).toHaveBeenCalledExactlyOnceWith({ device_id: 'dev', market_id: 'm1', amount: 1000 })
    const p = await store.pending()
    expect(p.tickets).toHaveLength(1)
    expect(p.tickets[0]).toMatchObject({ number: 1, session_id: 's1', total_ttc: 1000, total_tax: 0, change: 0, payments: [{ method: 'card', amount: 1000, card_payment_id: 'c1' }] })
    await waitFor(async () => expect((await store.pending()).events.map((e) => [e.kind, JSON.parse(e.payload)])).toEqual([['sale', { ref: 'T01-000001', total: 1000 }]])) // logged after the prompt shows
    expect(await store.cardSale()).toBeNull()
    fireEvent.click(btn('No'))
    expect(onDone).toHaveBeenCalledOnce()
    expect(printHtml).not.toHaveBeenCalled()
  })

  it('remounting with a pending card resumes polling and does not POST a new one', async () => {
    await store.saveCardSale(saleOf([{ id: 'c9', amount: 1000, status: 'pending' }]))
    client.cardStatus.mockResolvedValueOnce({ id: 'c9', status: 'pending', amount: 1000 }).mockResolvedValue({ id: 'c9', status: 'successful', amount: 1000 })
    show(1000)
    expect(await screen.findByText(/Card payment from an interrupted sale:/)).toBeInTheDocument()
    await printPrompt()
    expect(client.startCard).not.toHaveBeenCalled()
    expect(client.cardStatus).toHaveBeenCalledWith('c9')
    expect((await store.pending()).tickets[0]!.payments).toEqual([{ method: 'card', amount: 1000, card_payment_id: 'c9' }])
  })

  it('drops a stored card already on a ticket instead of counting it twice', async () => {
    await store.issueTicket({ session_id: 's1', market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: '2026-11-28T09:00:00Z', lines: [line(1000)], payments: [{ method: 'card', amount: 1000, card_payment_id: 'c7' }], total_ttc: 1000, total_tax: 0, change: 0 })
    await store.saveCardSale(saleOf([{ id: 'c7', amount: 1000, status: 'successful' }]))
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    expect(client.cardStatus).not.toHaveBeenCalled()
    expect(await store.cardSale()).toBeNull()
  })

  it('offline disables Card', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    expect(btn('Card')).toBeDisabled()
    expect(screen.getByText('Card is unavailable offline.')).toBeInTheDocument()
  })

  it('a market without a reader disables Card', async () => {
    show(1000, { boot: { ...boot, market: { ...market, reader_id: '' } } })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    expect(btn('Card')).toBeDisabled()
    expect(screen.getByText('No card reader on this market.')).toBeInTheDocument()
  })

  it('cash-only completes offline, with change, and prints as HTML without a printer', async () => {
    show(1650, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    fireEvent.click(btn('20,00 €'))
    await printPrompt()
    expect(screen.getByTestId('change').textContent).toContain('3,50')
    const t = (await store.pending()).tickets[0]!
    expect(t.payments).toEqual([{ method: 'cash', amount: 2000, card_payment_id: null }])
    expect(t.change).toBe(350)
    fireEvent.click(btn('Yes'))
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce())
    expect(printHtml).toHaveBeenCalledWith(expect.objectContaining({ market: 'Market', footer: 'Merci', currency: 'EUR', version: 'dev', ticket: t }))
    expect(client.startCard).not.toHaveBeenCalled()
  })

  it('splits with the keypad: 4,00 check then cash', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Check')).toBeEnabled())
    for (const k of ['4', '0', '0']) fireEvent.click(btn(k))
    fireEvent.click(btn('Delete'))
    fireEvent.click(btn('0'))
    expect(screen.getByTestId('entry').textContent).toBe('4,00 €')
    fireEvent.click(btn('Check'))
    expect(screen.getByTestId('remaining').textContent).toBe('6,00 €')
    fireEvent.click(btn('Remove'))
    expect(screen.getByTestId('remaining').textContent).toBe('10,00 €')
    fireEvent.click(btn('Cash'))
    await printPrompt()
    expect((await store.pending()).tickets[0]!.payments).toEqual([{ method: 'cash', amount: 1000, card_payment_id: null }])
  })

  it('starts at the remaining amount, which Backspace edits and Max restores', async () => {
    show(1250, { online: false })
    await waitFor(() => expect(btn('Check')).toBeEnabled())
    const entry = () => screen.getByTestId('entry').textContent
    expect(entry()).toBe('12,50 €')
    expect(btn('Max')).toBeDisabled()
    fireEvent.click(btn('Delete')) // edits 1250 → 125
    expect(entry()).toBe('1,25 €')
    fireEvent.click(btn('Max'))
    expect(entry()).toBe('12,50 €')
    fireEvent.click(btn('5')) // a digit on the default starts a new amount
    expect(entry()).toBe('0,05 €')
    fireEvent.click(btn('Max'))
    fireEvent.click(btn('Check'))
    await printPrompt()
    expect((await store.pending()).tickets[0]!.payments).toEqual([{ method: 'check', amount: 1250, card_payment_id: null }])
  })

  it('takes the amount from a keyboard or numpad', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Check')).toBeEnabled())
    const entry = () => screen.getByTestId('entry').textContent
    for (const key of ['4', '0', '0']) fireEvent.keyDown(window, { key })
    expect(entry()).toBe('4,00 €')
    fireEvent.keyDown(window, { key: 'Backspace' })
    expect(entry()).toBe('0,40 €')
    fireEvent.keyDown(window, { key: 'a' })
    fireEvent.keyDown(window, { key: '1', ctrlKey: true })
    expect(entry()).toBe('0,40 €')
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(entry()).toBe('0,00 €')
    expect(btn('Check')).toBeEnabled() // 0 adds nothing
    fireEvent.click(btn('Check'))
    expect(screen.getByTestId('remaining').textContent).toBe('10,00 €')
  })

  it('a 409 CARD_PENDING shows the reader is busy and resumes nothing', async () => {
    client.startCard.mockRejectedValue(new PosApiError('busy', 409, 'CARD_PENDING'))
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('A card payment is still in progress on this reader')).toBeInTheDocument()
    expect(client.cardStatus).not.toHaveBeenCalled()
    expect(await store.cardSale()).toBeNull()
  })

  it('a network failure on start says to check the reader', async () => {
    client.startCard.mockRejectedValue(new TypeError('Failed to fetch'))
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('Could not reach the server. Check the reader before trying again.')).toBeInTheDocument()
  })

  it('a failed card comes off the payments', async () => {
    client.startCard.mockResolvedValue({ id: 'c2', status: 'pending' })
    client.cardStatus.mockResolvedValue({ id: 'c2', status: 'failed', amount: 1000 })
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('The card payment did not go through. Pick another method.')).toBeInTheDocument()
    expect(screen.getByTestId('remaining').textContent).toBe('10,00 €')
    expect(await store.cardSale()).toBeNull()
  })

  it('after a long pending, asks the cashier and never assumes a failure', async () => {
    client.startCard.mockResolvedValue({ id: 'c3', status: 'pending' })
    client.cardStatus.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue({ id: 'c3', status: 'pending', amount: 1000 })
    client.cancelCard.mockResolvedValue({ id: 'c3', status: 'cancelled', amount: 1000 })
    show(1000, { unknownMs: 30 })
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('Card payment status unknown — check the SumUp app')).toBeInTheDocument()
    fireEvent.click(btn('Keep waiting'))
    expect(await screen.findByText('Card payment status unknown — check the SumUp app')).toBeInTheDocument()
    expect((await store.cardSale())!.cards).toEqual([{ id: 'c3', amount: 1000, status: 'pending' }])
    fireEvent.click(btn('Cancel on reader'))
    expect(await screen.findByText('The card payment did not go through. Pick another method.')).toBeInTheDocument()
    expect(client.cancelCard).toHaveBeenCalledWith('c3')
  })
})

describe('Payment: amount style and distinct outcomes', () => {
  it('starts a card payment exactly once across pending, rerender and reconnect', async () => {
    client.startCard.mockResolvedValue({ id: 'c1', status: 'pending' })
    client.cardStatus.mockResolvedValue({ id: 'c1', status: 'pending', amount: 1000 })
    const r = show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('Waiting for the card reader…')).toBeInTheDocument()
    const el = (online: boolean) => (
      <Payment store={store} boot={boot} device={device} session={session} basket={basketOf(1000)} online={online} onBack={() => {}} onDone={onDone} client={client} pollMs={10} />
    )
    r.rerender(el(true))
    r.rerender(el(false)) // disconnect while pending: polling must not restart the payment
    r.rerender(el(true)) // reconnect
    expect(client.startCard).toHaveBeenCalledTimes(1)
    client.cardStatus.mockResolvedValue({ id: 'c1', status: 'successful', amount: 1000 })
    await printPrompt()
    expect(client.startCard).toHaveBeenCalledTimes(1)
    expect((await store.pending()).tickets).toHaveLength(1)
  })

  it('renders remaining and change in the amount style', async () => {
    show(1650, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    fireEvent.click(btn('20,00 €'))
    for (const id of ['remaining', 'change']) {
      const cs = getComputedStyle(screen.getByTestId(id))
      expect(cs.fontSize).toBe('28px')
      expect(cs.fontWeight).toBe('700')
      expect(cs.fontFeatureSettings).toContain('tnum')
    }
  })

  it('keeps keypad keys at least 56 px tall', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Check')).toBeEnabled())
    for (const el of [btn('1'), btn('5'), btn('0'), screen.getByRole('button', { name: 'Delete' })]) expect(parseInt(getComputedStyle(el).minHeight)).toBeGreaterThanOrEqual(56)
  })

  it('labels the offline card state as a banner while Cash stays usable', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    expect(btn('Card')).toBeDisabled()
    expect(screen.getByText('Card is unavailable offline.').closest('[data-status="warning"]')).not.toBeNull()
  })

  it('marks a pending card as waiting, distinct from the unknown cutoff', async () => {
    client.startCard.mockResolvedValue({ id: 'c1', status: 'pending' })
    client.cardStatus.mockResolvedValue({ id: 'c1', status: 'pending', amount: 1000 })
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    const waiting = await screen.findByText('Waiting for the card reader…')
    expect(waiting.closest('[data-testid="card-waiting"]')).not.toBeNull()
    expect(waiting.closest('[data-testid="card-waiting"]')).toHaveAttribute('role', 'status')
    expect(screen.queryByText('Card payment status unknown — check the SumUp app')).toBeNull()
  })

  it('uses paired erp background/text for waiting and unknown states in dark mode', async () => {
    client.startCard.mockResolvedValue({ id: 'c1', status: 'pending' })
    client.cardStatus.mockResolvedValue({ id: 'c1', status: 'pending', amount: 1000 })
    showDark(1000, { unknownMs: 30 })
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    const waiting = await screen.findByText('Waiting for the card reader…')
    const waitingBox = waiting.closest('[data-testid="card-waiting"]')!
    expect(getComputedStyle(waitingBox).backgroundColor).toBe(rgb(erpColors.dark['info-bg']))
    expect(getComputedStyle(waitingBox).color).toBe(rgb(erpColors.dark.info))
    expect(getComputedStyle(waiting).color).toBe(rgb(erpColors.dark.info))
    expect(getContrastRatio(erpColors.dark.info, erpColors.dark['info-bg'])).toBeGreaterThanOrEqual(4.5)
    const unknown = await screen.findByText('Card payment status unknown — check the SumUp app')
    const unknownBox = unknown.closest('[data-testid="card-unknown"]')!
    expect(getComputedStyle(unknownBox).backgroundColor).toBe(rgb(erpColors.dark['warning-bg']))
    expect(getComputedStyle(unknownBox).color).toBe(rgb(erpColors.dark.warning))
    expect(getComputedStyle(unknown).color).toBe(rgb(erpColors.dark.warning))
    expect(getContrastRatio(erpColors.dark.warning, erpColors.dark['warning-bg'])).toBeGreaterThanOrEqual(4.5)
  })

  it('marks a failed card as an error, not a warning', async () => {
    client.startCard.mockResolvedValue({ id: 'c2', status: 'pending' })
    client.cardStatus.mockResolvedValue({ id: 'c2', status: 'failed', amount: 1000 })
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('The card payment did not go through. Pick another method.')).toBeInTheDocument()
    expect(screen.getByText('The card payment did not go through. Pick another method.').closest('[data-status="error"]')).not.toBeNull()
  })

  it('marks a successful card payment explicitly', async () => {
    client.startCard.mockResolvedValue({ id: 'c1', status: 'pending' })
    client.cardStatus.mockResolvedValue({ id: 'c1', status: 'successful', amount: 1000 })
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    await printPrompt()
    expect(screen.getByText('Card payment successful')).toBeInTheDocument()
    expect(client.startCard).toHaveBeenCalledTimes(1)
  })
})

describe('Payment: interrupted sales and safety', () => {
  it('a second card is appended to the stored sale, never overwriting the first', async () => {
    client.startCard.mockResolvedValueOnce({ id: 'a', status: 'pending' }).mockResolvedValueOnce({ id: 'b', status: 'pending' })
    client.cardStatus.mockImplementation(async (id: string) => ({ id, status: 'successful', amount: 500 }))
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    for (const k of ['5', '0', '0']) fireEvent.click(btn(k))
    fireEvent.click(btn('Card'))
    await waitFor(() => expect(screen.getByTestId('remaining').textContent).toBe('5,00 €'))
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    expect((await store.cardSale())!.cards).toEqual([{ id: 'a', amount: 500, status: 'successful' }])
    fireEvent.click(btn('Card'))
    await printPrompt()
    expect((await store.pending()).tickets[0]!.payments.map((p) => p.card_payment_id)).toEqual(['a', 'b'])
    expect(await store.cardSale()).toBeNull()
  })

  it('never applies another market\'s card and leaves it stored', async () => {
    const other = saleOf([{ id: 'x', amount: 1000, status: 'successful' }], 'm2')
    await store.saveCardSale(other)
    show(1000)
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    expect(btn('Card')).toBeDisabled()
    expect(screen.getByText("Resolve the other market's card payment first.")).toBeInTheDocument()
    expect(screen.getByTestId('remaining').textContent).toBe('10,00 €')
    fireEvent.click(btn('Cash'))
    await printPrompt()
    expect((await store.pending()).tickets[0]!.payments).toEqual([{ method: 'cash', amount: 1000, card_payment_id: null }])
    expect(await store.cardSale()).toEqual(other)
    expect(client.cardStatus).not.toHaveBeenCalled()
  })

  it('discards a refunded resumed card after a confirmation, and allows Back with only resumed cards', async () => {
    const onBack = vi.fn()
    await store.saveCardSale(saleOf([{ id: 'r', amount: 400, status: 'successful' }]))
    show(1000, { onBack })
    expect(await screen.findByText(/Card payment from an interrupted sale:/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('remaining').textContent).toBe('6,00 €'))
    expect(btn('Back')).toBeEnabled()
    fireEvent.click(btn('Back'))
    expect(onBack).toHaveBeenCalledOnce()
    fireEvent.click(btn('Refunded in SumUp, discard'))
    fireEvent.click(btn('Discard'))
    await waitFor(() => expect(screen.getByTestId('remaining').textContent).toBe('10,00 €'))
    expect(await store.cardSale()).toBeNull()
    expect((await store.pending()).events.map((e) => [e.kind, JSON.parse(e.payload)])).toEqual([['card_discarded', { id: 'r', amount: 400 }]])
    expect(screen.queryByText(/Card payment from an interrupted sale:/)).toBeNull()
  })

  it('Back is refused once a cash part is recorded', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    expect(btn('Back')).toBeEnabled()
    fireEvent.click(btn('5,00 €'))
    expect(btn('Back')).toBeDisabled()
  })

  it('issues exactly one ticket when the sale event fails, across re-renders', async () => {
    const realLog = store.logEvent
    store.logEvent = vi.fn().mockRejectedValue(new Error('event store full'))
    const r = show(1000, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    fireEvent.click(btn('Cash'))
    await printPrompt()
    expect(await screen.findByText('event store full')).toBeInTheDocument()
    for (let i = 0; i < 3; i++) r.rerender(<Payment store={store} boot={boot} device={device} session={session} basket={basketOf(1000)} online={false} onBack={() => {}} onDone={onDone} client={client} pollMs={10} />)
    await new Promise((ok) => setTimeout(ok, 50))
    expect((await store.pending()).tickets).toHaveLength(1)
    store.logEvent = realLog
  })

  it('asks before giving more than 20 € of change', async () => {
    show(1000, { online: false })
    await waitFor(() => expect(btn('Cash')).toBeEnabled())
    fireEvent.click(btn('50,00 €'))
    expect(screen.getByText('Give this change?')).toBeInTheDocument()
    fireEvent.click(btn('Cancel'))
    expect(screen.getByTestId('remaining').textContent).toBe('10,00 €')
    fireEvent.click(await screen.findByRole('button', { name: '50,00 €' }))
    fireEvent.click(btn('Confirm'))
    await printPrompt()
    expect((await store.pending()).tickets[0]!.change).toBe(4000)
  })
})

describe('printTicket', () => {
  const tp = { company: boot.company, market: 'M', currency: 'EUR', version: 'dev', ticket: { device_code: 'T01', number: 1, issued_at: '2026-11-28T09:00:00Z', lines: [], payments: [], total_ttc: 0, total_tax: 0, change: 0, hash: 'abcdef12', kind: 'sale' } } as never

  it('writes the exact ESC/POS bytes of the ticket to the saved printer', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    reconnectPrinter.mockResolvedValue({ write })
    await store.savePrinter({ kind: 'usb', usbVendorId: 1, usbProductId: 2 })
    await printTicket(store, tp)
    expect(write).toHaveBeenCalledWith(ticketEscPos(tp))
    expect(printHtml).not.toHaveBeenCalled()
  })

  it('with no printer saved at all, prints through the browser and touches no terminal', async () => {
    expect(await store.printer()).toBeNull()
    await printTicket(store, tp)
    expect(reconnectPrinter).not.toHaveBeenCalled()
    expect(printHtml).toHaveBeenCalledTimes(1)
    expect(printHtml).toHaveBeenCalledWith(tp)
  })

  it('falls back to HTML when the saved printer is gone or fails', async () => {
    await store.savePrinter({ kind: 'usb', usbVendorId: 1, usbProductId: 2 })
    reconnectPrinter.mockResolvedValue(null)
    await printTicket(store, tp)
    reconnectPrinter.mockRejectedValue(new Error('denied'))
    await printTicket(store, tp)
    expect(printHtml).toHaveBeenCalledTimes(2)
  })
})
