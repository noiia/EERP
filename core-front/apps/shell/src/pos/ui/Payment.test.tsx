import 'fake-indexeddb/auto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateDeviceKey, genesis, type WireLine } from '../chain'
import { openPosStore, type DeviceState, type PosStore } from '../store'
import { PosApiError, type Bootstrap, type SessionDraft } from '../types'

const printHtml = vi.fn()
const reconnectPrinter = vi.fn()
vi.mock('../printer/ticket', async (orig) => ({ ...(await orig<typeof import('../printer/ticket')>()), printHtml: (...a: unknown[]) => printHtml(...a) }))
vi.mock('../printer/transports', () => ({ reconnectPrinter: (...a: unknown[]) => reconnectPrinter(...a) }))

import { Payment, printTicket } from './Payment'

const market = { id: 'm1', name: 'Market', company_id: null, reader_id: 'r1', header: '', footer: 'Merci', allow_cash: true, allow_card: true, allow_check: true }
const boot = { market, company: { name: 'Co', address: 'A', siret: 'S', vat: 'V' }, currency: 'EUR', tax_included: true, products: [] } as unknown as Bootstrap
const session: SessionDraft = { id: 's1', market_id: 'm1', opened_at: '2026-11-28T08:00:00Z', opening_float: 0 }
const line = (total: number): WireLine => ({ product_id: 'p', variant_id: null, name: 'Miel', quantity: 1, unit_ttc: total, total_ttc: total, tax: 50, rate_bp: 550 })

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
  return render(<Payment store={store} boot={boot} device={device} session={session} lines={[line(total)]} online onBack={() => {}} onDone={onDone} client={client} pollMs={10} {...props} />)
}
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const printPrompt = () => screen.findByText('Print ticket?', {}, { timeout: 3000 })

describe('Payment', () => {
  it('card success completes and issues the ticket', async () => {
    client.startCard.mockResolvedValue({ id: 'c1', status: 'pending' })
    client.cardStatus.mockResolvedValueOnce({ id: 'c1', status: 'pending', amount: 1000 }).mockResolvedValue({ id: 'c1', status: 'successful', amount: 1000 })
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('Waiting for the card reader…')).toBeInTheDocument()
    expect(await store.pendingCard()).toBe('c1')
    await printPrompt()
    expect(client.startCard).toHaveBeenCalledExactlyOnceWith({ device_id: 'dev', market_id: 'm1', amount: 1000 })
    const p = await store.pending()
    expect(p.tickets).toHaveLength(1)
    expect(p.tickets[0]).toMatchObject({ number: 1, session_id: 's1', total_ttc: 1000, total_tax: 50, change: 0, payments: [{ method: 'card', amount: 1000, card_payment_id: 'c1' }] })
    expect(p.events.map((e) => [e.kind, JSON.parse(e.payload)])).toEqual([['sale', { ref: 'T01-000001', total: 1000 }]])
    expect(await store.pendingCard()).toBeNull()
    fireEvent.click(btn('No'))
    expect(onDone).toHaveBeenCalledOnce()
    expect(printHtml).not.toHaveBeenCalled()
  })

  it('remounting with a pending card resumes polling and does not POST a new one', async () => {
    await store.setPendingCard('c9')
    client.cardStatus.mockResolvedValueOnce({ id: 'c9', status: 'pending', amount: 1000 }).mockResolvedValue({ id: 'c9', status: 'successful', amount: 1000 })
    show(1000)
    await printPrompt()
    expect(client.startCard).not.toHaveBeenCalled()
    expect(client.cardStatus).toHaveBeenCalledWith('c9')
    expect((await store.pending()).tickets[0]!.payments).toEqual([{ method: 'card', amount: 1000, card_payment_id: 'c9' }])
  })

  it('drops a stored card already on a ticket instead of counting it twice', async () => {
    await store.issueTicket({ session_id: 's1', market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: '2026-11-28T09:00:00Z', lines: [line(1000)], payments: [{ method: 'card', amount: 1000, card_payment_id: 'c7' }], total_ttc: 1000, total_tax: 50, change: 0 })
    await store.setPendingCard('c7')
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    expect(client.cardStatus).not.toHaveBeenCalled()
    expect(await store.pendingCard()).toBeNull()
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
    fireEvent.click(btn('⌫'))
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

  it('a 409 CARD_PENDING shows the reader is busy and resumes nothing', async () => {
    client.startCard.mockRejectedValue(new PosApiError('busy', 409, 'CARD_PENDING'))
    show(1000)
    await waitFor(() => expect(btn('Card')).toBeEnabled())
    fireEvent.click(btn('Card'))
    expect(await screen.findByText('A card payment is still in progress on this reader')).toBeInTheDocument()
    expect(client.cardStatus).not.toHaveBeenCalled()
    expect(await store.pendingCard()).toBeNull()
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
    expect(await store.pendingCard()).toBeNull()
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
    expect(await store.pendingCard()).toBe('c3')
    fireEvent.click(btn('Cancel on reader'))
    expect(await screen.findByText('The card payment did not go through. Pick another method.')).toBeInTheDocument()
    expect(client.cancelCard).toHaveBeenCalledWith('c3')
  })
})

describe('printTicket', () => {
  const tp = { company: boot.company, market: 'M', currency: 'EUR', version: 'dev', ticket: { device_code: 'T01', number: 1, issued_at: '2026-11-28T09:00:00Z', lines: [], payments: [], total_ttc: 0, total_tax: 0, change: 0, hash: 'abcdef12', kind: 'sale' } } as never

  it('writes ESC/POS to the saved printer', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    reconnectPrinter.mockResolvedValue({ write })
    await store.savePrinter({ kind: 'usb', usbVendorId: 1, usbProductId: 2 })
    await printTicket(store, tp)
    expect(write).toHaveBeenCalledWith(expect.any(Uint8Array))
    expect(printHtml).not.toHaveBeenCalled()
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
