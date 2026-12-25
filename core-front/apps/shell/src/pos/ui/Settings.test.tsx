import 'fake-indexeddb/auto'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, useSessionStore } from '@eerp/core-front'
import { generateDeviceKey, genesis } from '../chain'
import { openPosStore, type DeviceState, type PosStore } from '../store'
import { PosApiError, type Bootstrap } from '../types'
import { Settings } from './Settings'

const listRecordsPage = vi.fn()
vi.mock('@/lib/relation-actions', () => ({ listRecordsPage: (...a: unknown[]) => listRecordsPage(...a) }))
const connectPrinter = vi.fn()
const reconnectPrinter = vi.fn()
vi.mock('../printer/transports', () => ({ connectPrinter: (...a: unknown[]) => connectPrinter(...a), reconnectPrinter: (...a: unknown[]) => reconnectPrinter(...a) }))

const boot = {
  market: { id: 'm1', name: 'Saturday market', company_id: null, reader_id: '', header: '', footer: '', allow_cash: true, allow_card: true, allow_check: true },
  secret: { salt: '', iterations: 1, hash: '' }, company: { name: 'Co', address: '', siret: '', vat: '' }, currency: 'EUR', tax_included: true, products: [],
} as Bootstrap
const client = { pairReader: vi.fn(), setVisibility: vi.fn(), setVisibilityBulk: vi.fn(), bootstrap: vi.fn(), sync: vi.fn() }

let store: PosStore
let device: DeviceState
beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await openPosStore()
  const g = await genesis('dev')
  device = { id: 'dev', code: 'T01', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 }
  await store.saveDevice(device)
  for (const f of [...Object.values(client), listRecordsPage, connectPrinter, reconnectPrinter]) f.mockReset()
  client.bootstrap.mockResolvedValue({ ...boot, market: { ...boot.market, reader_id: 'rdr-9' } })
  listRecordsPage.mockResolvedValue({ records: [{ id: 'p1', name: 'Miel', pos_hidden: null }, { id: 'p2', name: 'Pain', pos_hidden: true }], total: 2 })
  useSessionStore.setState({ identity: { userId: 'u', tenantId: 't', roles: [], permissions: ['pos:*:write'] } })
})

const mount = (online = true, onBoot = vi.fn()) => render(<Settings store={store} boot={boot} device={device} online={online} client={client} onBoot={onBoot} onBack={() => {}} />)

describe('Settings', () => {
  it('with no printer saved, offers only Connect and no test or forget action', async () => {
    mount()
    expect(await screen.findByText('No printer saved: tickets print through the browser')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Test print' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Forget printer' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Connect USB' })).toBeInTheDocument()
    expect(await store.printer()).toBeNull()
  })

  it('keeps the pairing field and product rows at the POS touch height', async () => {
    mount()
    const field = screen.getByLabelText('Pairing code').closest('.MuiOutlinedInput-root')!
    expect(parseInt(getComputedStyle(field).minHeight)).toBeGreaterThanOrEqual(56)
    const checkbox = (await screen.findByLabelText('Select Miel')).closest('.MuiCheckbox-root')!
    expect(parseInt(getComputedStyle(checkbox).minHeight)).toBeGreaterThanOrEqual(56)
  })

  it('a failed connect reports in place and keeps the rest of the settings usable', async () => {
    connectPrinter.mockRejectedValue(new Error('USB access denied'))
    mount()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect USB' })) })
    expect(await screen.findByText('USB access denied')).toBeInTheDocument()
    expect(await store.printer()).toBeNull()
    expect(screen.getByLabelText('Pairing code')).toBeInTheDocument()
  })

  it('a long product list never squashes the sections: the screen scrolls instead', async () => {
    mount()
    await screen.findByRole('switch', { name: 'Miel' })
    for (const name of ['Printer', 'SumUp', 'Products on the till', 'Device']) {
      expect(screen.getByRole('heading', { name }).closest('.MuiCard-root')).toHaveStyle({ flexShrink: '0' })
    }
  })

  it('the visibility switch calls the API and refreshes the catalog', async () => {
    const onBoot = vi.fn()
    mount(true, onBoot)
    const miel = await screen.findByRole('switch', { name: 'Miel' })
    expect(miel).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Pain' })).not.toBeChecked()
    await act(async () => { fireEvent.click(miel) })
    expect(client.setVisibility).toHaveBeenCalledWith('p1', true)
    await waitFor(() => expect(onBoot).toHaveBeenCalled())
    expect((await store.catalog('m1'))!.market.reader_id).toBe('rdr-9')
  })

  it('says which permission is missing on a 403', async () => {
    listRecordsPage.mockRejectedValueOnce(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
    mount()
    expect(await screen.findByText("Can't read the product list (permission product read needed)")).toBeInTheDocument()
  })

  it('offline, products cannot be changed', async () => {
    mount(false)
    expect(await screen.findByText('Connect to change the products on the till')).toBeInTheDocument()
    expect(listRecordsPage).not.toHaveBeenCalled()
  })

  it('without the permissions, neither pairing nor products', async () => {
    useSessionStore.setState({ identity: { userId: 'u', tenantId: 't', roles: [], permissions: [] } })
    mount()
    expect(await screen.findByText("You can't change the products on the till")).toBeInTheDocument()
    expect(screen.queryByLabelText('Pairing code')).toBeNull()
  })

  it('pairs a reader with a code', async () => {
    mount()
    fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: ' ABC123 ' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pair' })) })
    expect(client.pairReader).toHaveBeenCalledWith('m1', 'ABC123', 'T01')
  })

  it('reset is blocked with an unsynced ticket', async () => {
    await store.issueTicket({ session_id: 's', market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: 'x', lines: [], payments: [], total_ttc: 0, total_tax: 0, change: 0 })
    mount()
    await waitFor(() => expect(screen.getByTestId('settings-unsynced')).toHaveTextContent('1'))
    fireEvent.click(screen.getByRole('button', { name: 'Reset this device' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Reset' })) })
    expect(await screen.findByText('Some sales are not sent yet: sync before resetting this device')).toBeInTheDocument()
    expect(await store.device()).not.toBeNull()
  })

  it('refuses to reset while a session is open', async () => {
    await store.openSession({ id: 's', market_id: 'm1', opened_at: 'x', opening_float: 0 })
    await store.markSynced(0, 0, ['s'])
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Reset this device' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Reset' })) })
    expect(await screen.findByText('Close the session first')).toBeInTheDocument()
    expect(await store.device()).not.toBeNull()
  })

  it('resets a device the database no longer knows, open session and all', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    await store.openSession({ id: 's', market_id: 'm1', opened_at: 'x', opening_float: 0 })
    client.sync.mockRejectedValue(new PosApiError('gone', 404, 'DEVICE_UNKNOWN'))
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Reset this device' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Reset' })) })
    await waitFor(() => expect(reload).toHaveBeenCalled())
    expect(await store.device()).toBeNull()
    vi.unstubAllGlobals()
  })

  it('never drops sales of a device the database no longer knows', async () => {
    await store.issueTicket({ session_id: 's', market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: 'x', lines: [], payments: [], total_ttc: 0, total_tax: 0, change: 0 })
    client.sync.mockRejectedValue(new PosApiError('gone', 404, 'DEVICE_UNKNOWN'))
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Reset this device' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Reset' })) })
    expect(await screen.findByText("This device's sales can't be sent to this database: contact your administrator")).toBeInTheDocument()
    expect(await store.device()).not.toBeNull()
  })

  it('Sync now sends and refreshes the counts', async () => {
    await store.issueTicket({ session_id: 's', market_id: 'm1', kind: 'sale', cancels_ref: null, issued_at: 'x', lines: [], payments: [], total_ttc: 0, total_tax: 0, change: 0 })
    client.sync.mockImplementation(async () => { await store.markSynced(1, 0, []); return { last_number: 1, last_event_seq: 0 } })
    mount()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sync now' })) })
    expect(await screen.findByText('Everything is sent')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('settings-unsynced')).toHaveTextContent('0'))
    expect(screen.getByText(/Last number/)).toHaveTextContent('1')
  })

  it('connects, test-prints and forgets a printer', async () => {
    const write = vi.fn()
    connectPrinter.mockResolvedValue({ kind: 'usb', saved: { kind: 'usb', usbVendorId: 1 }, write })
    reconnectPrinter.mockResolvedValue({ write })
    mount()
    await screen.findByText('No printer saved: tickets print through the browser')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect USB' })) })
    await screen.findByText(/Saved printer/)
    expect(await store.printer()).toEqual({ kind: 'usb', usbVendorId: 1 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test print' })) })
    expect(write).toHaveBeenCalled()
    reconnectPrinter.mockResolvedValue(null)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test print' })) })
    expect(await screen.findByText('The printer is not reachable: connect it again')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Forget printer' })) })
    expect(await store.printer()).toBeNull()
  })
})
