import 'fake-indexeddb/auto'
import { pbkdf2Sync } from 'node:crypto'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateDeviceKey, genesis } from '../chain'
import { openPosStore, type PosStore } from '../store'
import { receiptOf, ticketText } from '../printer/ticket'
import { PosApiError, type Bootstrap, type ZReport } from '../types'
import { Former } from './Former'
import { version } from './Payment'

const printHtml = vi.fn()
const printLinesHtml = vi.fn()
vi.mock('../printer/ticket', async (orig) => ({ ...(await orig<typeof import('../printer/ticket')>()), printHtml: (...a: unknown[]) => printHtml(...a), printLinesHtml: (...a: unknown[]) => printLinesHtml(...a) }))

const salt = Buffer.from('0123456789abcdef')
const secret = { salt: salt.toString('base64'), iterations: 1000, hash: pbkdf2Sync('hunter2', salt, 1000, 32, 'sha256').toString('base64') }
const boot = {
  market: { id: 'm1', name: 'Saturday market', company_id: null, reader_id: '', header: '', footer: '', allow_cash: true, allow_card: true, allow_check: true },
  secret, company: { name: 'Co', address: '', siret: '', vat: '' }, currency: 'EUR', tax_included: true, products: [],
} as Bootstrap
const S = '11111111-1111-4111-8111-111111111111'
const z: ZReport = { session_id: S, device_code: 'T01', opened_at: '2026-11-28T08:00:00Z', closed_at: '2026-11-28T18:00:00Z', tickets: 1, total_ttc: 1600, by_rate: [], by_method: [], cancels: 0, expected_cash: 0, closing_count: 0, difference: 0, grand_total: 1600 }

let store: PosStore
beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await openPosStore()
  const g = await genesis('dev')
  await store.saveDevice({ id: 'dev', code: 'T01', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 })
  await store.openSession({ id: S, market_id: 'm1', opened_at: new Date().toISOString(), opening_float: 0 })
  await store.issueTicket({
    session_id: S, market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: new Date().toISOString(),
    lines: [{ product_id: 'p', variant_id: null, name: 'Miel', quantity: 2, unit_ttc: 800, total_ttc: 1600, tax: 84, rate_bp: 550 }],
    payments: [{ method: 'card', amount: 1600, card_payment_id: 'c1' }], total_ttc: 1600, total_tax: 84, change: 0,
  })
  printHtml.mockReset(); printLinesHtml.mockReset()
  sessionStorage.clear()
})

const client = { sync: vi.fn(), closeSession: vi.fn() }
const mount = () => render(<Former store={store} boot={boot} client={client} onBack={() => {}} />)
async function openTicket() {
  fireEvent.click(await screen.findByText('Open'))
  fireEvent.click(await screen.findByText(/T01-000001/))
}

describe('Former', () => {
  it('cancel asks for the password, then issues the cancellation', async () => {
    mount()
    await openTicket()
    expect(screen.getByText(/Card part: refund it in the SumUp app/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel ticket' }))
    expect(await screen.findByText('Password to cancel this ticket')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unlock' })) })
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))
    expect(await screen.findByText(/ANNULATION de T01-000001/)).toBeInTheDocument()
    expect((await store.tickets()).map((t) => [t.kind, t.total_ttc])).toEqual([['cancel', -1600], ['sale', 1600]])
    expect(printHtml).not.toHaveBeenCalled()
  })

  it('Back from the password returns to the ticket without cancelling', async () => {
    mount()
    await openTicket()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel ticket' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Cancel ticket' })).toBeInTheDocument()
    expect(await store.tickets()).toHaveLength(1)
  })

  it('reprints as DUPLICATA n°1, then n°2', async () => {
    mount()
    await openTicket()
    const nums = () => printHtml.mock.calls.map((c) => (c[0] as { reprint: number }).reprint)
    fireEvent.click(screen.getByRole('button', { name: 'Reprint' }))
    await waitFor(() => expect(nums()).toEqual([1]))
    fireEvent.click(screen.getByRole('button', { name: 'Reprint' }))
    await waitFor(() => expect(nums()).toEqual([1, 2]))
  })

  it('closes the session with the cash count and shows the Z report', async () => {
    client.sync.mockImplementation(async () => { await store.markSynced(1, 0, [S]); return { last_number: 1, last_event_seq: 0 } })
    client.closeSession.mockResolvedValue(z)
    mount()
    fireEvent.click(await screen.findByText('Open'))
    fireEvent.click(await screen.findByRole('button', { name: 'Close session' }))
    fireEvent.change(screen.getByLabelText('Cash counted (€)'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })
    expect(await screen.findByText(/Z - CLÔTURE DE SESSION/)).toBeInTheDocument()
    expect(client.closeSession).toHaveBeenCalledWith(S, { last_number: 1, closing_count: 0 })
    expect(printLinesHtml).toHaveBeenCalled()
  })

  it('a lost close answer turns the button into Retry close', async () => {
    client.sync.mockImplementation(async () => { await store.markSynced(1, 0, [S]); return { last_number: 1, last_event_seq: 0 } })
    client.closeSession.mockRejectedValue(new TypeError('Failed to fetch'))
    mount()
    fireEvent.click(await screen.findByText('Open'))
    fireEvent.click(await screen.findByRole('button', { name: 'Close session' }))
    fireEvent.change(screen.getByLabelText('Cash counted (€)'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })
    expect(await screen.findByText('Closing a session needs a connection')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Retry close' })).toBeInTheDocument()
  })

  it('shows NOT_SYNCED as "try again" in the close dialog', async () => {
    client.sync.mockImplementation(async () => { await store.markSynced(1, 0, [S]); return { last_number: 1, last_event_seq: 0 } })
    client.closeSession.mockRejectedValue(new PosApiError('x', 409, 'NOT_SYNCED'))
    mount()
    fireEvent.click(await screen.findByText('Open'))
    fireEvent.click(await screen.findByRole('button', { name: 'Close session' }))
    fireEvent.change(screen.getByLabelText('Cash counted (€)'), { target: { value: '12,50' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })
    expect(await screen.findByText('Some sales are not sent yet — try again')).toBeInTheDocument()
  })

  it('opened from Home goes straight to the close dialog of the open session', async () => {
    render(<Former store={store} boot={boot} client={client} closeNow onBack={() => {}} />)
    expect(await screen.findByLabelText('Cash counted (€)')).toBeInTheDocument()
  })

  it('shows the open session\'s ticket total next to its Open status', async () => {
    mount()
    const open = await screen.findByText('Open')
    const row = open.closest('[role="button"]')!
    expect(row.textContent).toContain('16,00 €')
  })

  it('shows a long receipt identically to the printed data, without printing', async () => {
    const lines = Array.from({ length: 24 }, (_, i) => ({ product_id: 'p', variant_id: null, name: `Long product name number ${i + 1} with a very long label`, quantity: 1, unit_ttc: 100, total_ttc: 100, tax: 5, rate_bp: 550 }))
    await store.issueTicket({ session_id: S, market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: new Date().toISOString(), lines, payments: [{ method: 'cash', amount: 2400, card_payment_id: null }], total_ttc: 2400, total_tax: 120, change: 0 })
    mount()
    fireEvent.click(await screen.findByText('Open'))
    fireEvent.click(await screen.findByText(/T01-000002/))
    const pre = document.querySelector('pre')!
    const tk = (await store.tickets()).find((x) => x.number === 2)!
    expect(pre.textContent).toBe(ticketText(receiptOf(boot, tk, version())).join('\n'))
    expect(getComputedStyle(pre).overflowX).toBe('auto')
    expect(printHtml).not.toHaveBeenCalled()
  })

  it('a wrong password does not cancel, then the right one does', async () => {
    mount()
    await openTicket()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel ticket' }))
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'wrong' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unlock' })) })
    expect(await screen.findByText('Wrong password.')).toBeInTheDocument()
    expect(await store.tickets()).toHaveLength(1)
    expect(printHtml).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'hunter2' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unlock' })) })
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))
    expect(await screen.findByText(/ANNULATION de T01-000001/)).toBeInTheDocument()
    expect((await store.tickets()).map((t) => t.kind)).toEqual(['cancel', 'sale'])
    expect(printHtml).not.toHaveBeenCalled()
  })

  it('closing is blocked offline: no close call, no closing mark, error stays in the dialog', async () => {
    client.sync.mockRejectedValue(new TypeError('Failed to fetch'))
    mount()
    fireEvent.click(await screen.findByText('Open'))
    fireEvent.click(await screen.findByRole('button', { name: 'Close session' }))
    fireEvent.change(screen.getByLabelText('Cash counted (€)'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })
    expect(await screen.findByText('Closing a session needs a connection')).toBeInTheDocument()
    expect(client.closeSession).not.toHaveBeenCalled()
    expect((await store.currentSession())?.closed_at).toBeFalsy()
    expect((await store.currentSession())?.closing).toBeFalsy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Close session' })).toBeInTheDocument()
  })

  it('shows the receipt with the market header', async () => {
    render(<Former store={store} boot={{ ...boot, market: { ...boot.market, header: 'Stand 12' } }} client={client} onBack={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /Open/ }))
    fireEvent.click(await screen.findByRole('button', { name: /T01-000001/ }))
    expect(screen.getByText(/Stand 12/)).toBeInTheDocument()
  })
})
