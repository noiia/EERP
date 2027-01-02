import 'fake-indexeddb/auto'
import { pbkdf2Sync } from 'node:crypto'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { erpPath } from '@eerp/core-front'
import { genesis, generateDeviceKey } from '../chain'
import type { PosClient } from '../client'
import { lastDatabase, openPosStore, rememberDatabase, storeName, type PosStore } from '../store'
import { PosApiError, type Bootstrap } from '../types'
import { deviceName, loginUrl, Till } from './Till'

const salt = Buffer.from('0123456789abcdef')
const secret = { salt: salt.toString('base64'), iterations: 1000, hash: pbkdf2Sync('hunter2', salt, 1000, 32, 'sha256').toString('base64') }
const boot = {
  market: { id: 'm1', name: 'Saturday market', company_id: null, reader_id: 'r1', header: '', footer: '', allow_cash: true, allow_card: true, allow_check: true },
  secret, company: { name: 'Co', address: '', siret: '', vat: '' }, currency: 'EUR', tax_included: true,
  products: [{ id: 'p1', name: 'Miel', reference: 'R1', picture: false, unit_price: 8, uom: '', taxes: [], variants: [] }],
} as Bootstrap

let store: PosStore
const client = { bootstrap: vi.fn(), registerDevice: vi.fn(), sync: vi.fn(), startCard: vi.fn(), cardStatus: vi.fn(), cancelCard: vi.fn() }
const assign = vi.fn()
const realLocation = window.location

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  store = await openPosStore()
  for (const f of Object.values(client)) f.mockReset()
  client.sync.mockRejectedValue(new TypeError('offline'))
  assign.mockReset()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign, reload: vi.fn() } })
  sessionStorage.clear()
})
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
  delete (navigator as { onLine?: boolean }).onLine // back to jsdom's own getter
})

const mount = () => render(<Till marketId="m1" client={client as unknown as PosClient} openStore={async () => store} />)
async function saveDevice() {
  const g = await genesis('dev')
  await store.saveDevice({ id: 'dev', code: 'T07', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 })
}
async function unlock(pw = 'hunter2') {
  fireEvent.change(await screen.findByLabelText('Password'), { target: { value: pw } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unlock' })) })
}

describe('Till helpers', () => {
  it('names the device from the user agent', () => {
    expect(deviceName('Mozilla/5.0 (Linux; Android 14) Chrome/130')).toBe('Till (Android)')
    expect(deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('Till (macOS)')
    expect(deviceName('Mozilla/5.0 (X11; CrOS x86_64)')).toBe('Till (ChromeOS)')
    expect(deviceName('curl')).toBe('Till')
  })
  it('builds the login URL back to the till', () => {
    expect(loginUrl('m 1')).toBe('/app/login?next=%2Fapp%2Fpos%2Ftill%3Fmarket%3Dm%25201')
  })
})

describe('Till', () => {
  async function lockedOffline() {
    await saveDevice()
    await store.saveCatalog(boot)
    client.bootstrap.mockRejectedValue(new TypeError('Failed to fetch'))
    mount()
  }
  const basket = [{ product: boot.products[0]!, variant: null, quantity: 2 }]

  it('renders a till-shaped skeleton while loading instead of a bare progressbar', () => {
    render(<Till marketId="m1" client={client as unknown as PosClient} openStore={() => new Promise(() => {})} />)
    const status = screen.getByRole('status', { name: 'Loading' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThanOrEqual(10)
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('shows a refused sync as a persistent banner while sales keep working', async () => {
    await store.openSession({ id: 's1', market_id: 'm1', opened_at: 'x', opening_float: 0 })
    client.sync.mockRejectedValue(new PosApiError('number 3, expected 1', 409, 'CHAIN_ERROR'))
    await lockedOffline()
    expect(await screen.findByText(/Sync refused:/)).toHaveTextContent('Sync refused: number 3, expected 1 — contact your administrator')
    await unlock()
    expect(await screen.findByRole('button', { name: 'New collection' })).toBeInTheDocument()
    expect(screen.getByText(/Sync refused:/)).toBeInTheDocument()
    // Device, connectivity and pending sync are text, not colour or a bare number.
    expect(screen.getByText('T07')).toBeInTheDocument()
    expect(screen.getByText('Online')).toBeInTheDocument()
    expect(screen.getByText('Not sent yet: 1')).toBeInTheDocument()
  })

  it('names the connectivity state in text when offline', async () => {
    await lockedOffline()
    await unlock()
    expect(await screen.findByRole('button', { name: 'New collection' })).toBeInTheDocument()
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(await screen.findByText('Offline')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Offline' })).toBeInTheDocument()
  })

  it('keeps till dialogs above the till layer', async () => {
    await lockedOffline()
    await unlock()
    fireEvent.click(await screen.findByRole('button', { name: 'New collection' }))
    const dialog = await screen.findByRole('dialog', { name: 'Open a session' })
    let modal: HTMLElement | null = dialog
    while (modal && getComputedStyle(modal).position !== 'fixed') modal = modal.parentElement
    expect(modal).not.toBeNull()
    expect(Number(getComputedStyle(modal!).zIndex)).toBeGreaterThan(1301)
  })

  it('resumes this market\'s interrupted card sale: basket restored, straight to Payment', async () => {
    await store.openSession({ id: 's1', market_id: 'm1', opened_at: 'x', opening_float: 0 })
    await store.saveCardSale({ marketId: 'm1', marketName: 'Saturday market', basket, cards: [{ id: 'c1', amount: 1000, status: 'successful' }] })
    await lockedOffline()
    await unlock()
    expect(await screen.findByText(/Card payment from an interrupted sale:/)).toBeInTheDocument()
    expect(await screen.findByTestId('remaining')).toHaveTextContent('6,00') // 16,00 basket − 10,00 card
    await waitFor(() => expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('2 × 8,00 € = 16,00 €')).toBeInTheDocument()
  })

  it('shows another market\'s card sale, never applies it, and discards it after a confirmation', async () => {
    await store.saveCardSale({ marketId: 'm2', marketName: 'Sunday market', basket, cards: [{ id: 'x', amount: 1200, status: 'successful' }] })
    await lockedOffline()
    await unlock()
    expect(await screen.findByText(/Unresolved card payment from another market:/)).toHaveTextContent('Sunday market · 12,00 €')
    expect(screen.getByRole('button', { name: 'New collection' })).toBeInTheDocument() // home, not Payment
    fireEvent.click(screen.getByRole('button', { name: 'Refunded in SumUp, discard' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByText(/Unresolved card payment from another market:/)).toBeNull())
    expect(await store.cardSale()).toBeNull()
    expect((await store.pending()).events.map((e) => [e.kind, JSON.parse(e.payload)])).toEqual([['card_discarded', { id: 'x', amount: 1200 }]])
  })

  it('never discards a pending card: refused until it turns successful, then only that card is logged', async () => {
    await store.saveCardSale({ marketId: 'm2', marketName: 'Sunday market', basket, cards: [{ id: 'p', amount: 900, status: 'pending' }, { id: 'f', amount: 300, status: 'pending' }] })
    client.cardStatus.mockImplementation(async (id: string) => ({ id, status: id === 'f' ? 'failed' : 'pending', amount: id === 'p' ? 900 : 300 }))
    await lockedOffline()
    await unlock()
    expect(await screen.findByText(/Unresolved card payment from another market:/)).toHaveTextContent('Sunday market · 0,00 €') // only successful cards count
    fireEvent.click(screen.getByRole('button', { name: 'Refunded in SumUp, discard' }))
    expect(await screen.findByText('A card payment is still in progress — check the SumUp app')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull()
    expect((await store.cardSale())!.cards).toEqual([{ id: 'p', amount: 900, status: 'pending' }]) // the failed one dropped silently
    client.cardStatus.mockResolvedValue({ id: 'p', status: 'successful', amount: 950 })
    fireEvent.click(screen.getByRole('button', { name: 'Refunded in SumUp, discard' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(async () => expect(await store.cardSale()).toBeNull())
    expect((await store.pending()).events.map((e) => [e.kind, JSON.parse(e.payload)])).toEqual([['card_discarded', { id: 'p', amount: 950 }]])
  })

  it('refuses to check a discard offline', async () => {
    await store.saveCardSale({ marketId: '', marketName: '', basket: [], cards: [{ id: 'old', amount: 0, status: 'pending' }] })
    await lockedOffline()
    await unlock()
    expect(await screen.findByText(/Unresolved card payment from another market:/)).toHaveTextContent('an earlier sale')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    act(() => { window.dispatchEvent(new Event('offline')) })
    fireEvent.click(screen.getByRole('button', { name: 'Refunded in SumUp, discard' }))
    expect(await screen.findByText('Connect to check the card payment before discarding it.')).toBeInTheDocument()
    expect(client.cardStatus).not.toHaveBeenCalled()
    expect(await store.cardSale()).not.toBeNull()
  })

  it('Back in the browser relocks the till; leaving asks first', async () => {
    await lockedOffline()
    await unlock()
    await screen.findByRole('button', { name: 'New collection' })
    await waitFor(() => {
      const ev = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
    })
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(await screen.findByText('Till locked')).toBeInTheDocument()
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false) // locked: nothing to guard
  })

  it('sits above MUI dialogs of the ERP', async () => {
    await lockedOffline()
    await screen.findByText('Till locked')
    const layer = screen.getByText('Till locked').closest('.MuiStack-root[style], .MuiStack-root') as HTMLElement
    let el: HTMLElement | null = layer
    while (el && getComputedStyle(el).position !== 'fixed') el = el.parentElement
    expect(Number(getComputedStyle(el!).zIndex)).toBe(1301)
  })

  it('registers a new device online, caches the catalog and locks', async () => {
    client.bootstrap.mockResolvedValue(boot)
    client.registerDevice.mockResolvedValue({ id: 'dev9', code: 'T09', genesis: 'ignored' })
    mount()
    expect(await screen.findByText('Till locked')).toBeInTheDocument()
    const d = (await store.device())!
    expect(d).toMatchObject({ id: 'dev9', code: 'T09', lastNumber: 0, lastHash: await genesis('dev9'), lastEventHash: await genesis('dev9') })
    expect(client.registerDevice).toHaveBeenCalledWith(expect.stringMatching(/^Till/), expect.any(String))
    expect((await store.catalog('m1'))!.market.name).toBe('Saturday market')
  })

  it("switches to the server database's own store, leaving another database's session behind", async () => {
    localStorage.clear()
    rememberDatabase('a')
    storeName('a') // the store from before the split belongs to database a
    const a = await openPosStore('a')
    await a.openSession({ id: 's-a', market_id: 'other', opened_at: new Date().toISOString(), opening_float: 0 })
    const openStore = vi.fn((db: string | null) => openPosStore(db))
    client.bootstrap.mockResolvedValue({ ...boot, database: 'b' })
    client.registerDevice.mockResolvedValue({ id: 'dev-b', code: 'T01', genesis: 'ignored' })
    render(<Till marketId="m1" client={client as unknown as PosClient} openStore={openStore} />)
    expect(await screen.findByText('Till locked')).toBeInTheDocument()
    expect(openStore.mock.calls.map((c) => c[0])).toEqual(['a', 'b'])
    expect(lastDatabase()).toBe('b')
    const b = await openPosStore('b')
    expect((await b.device())?.id).toBe('dev-b')
    expect(await b.currentSession()).toBeNull()
    expect((await a.currentSession())?.id).toBe('s-a') // still there for when the server runs database a again
    localStorage.clear()
  })

  const pain = { ...boot.products[0]!, id: 'p2', name: 'Pain' }
  async function warm() {
    await saveDevice()
    await store.saveCatalog({ ...boot, synced_at: 't1' })
    await store.openSession({ id: 's1', market_id: 'm1', opened_at: new Date().toISOString(), opening_float: 0 })
  }

  it('opens on the stored catalog before the server answers, and applies only the changes behind', async () => {
    await warm()
    let answer!: (b: Bootstrap) => void
    client.bootstrap.mockImplementation((_m: string, _s?: string, q?: { search?: string }) => q?.search
      ? Promise.resolve({ ...boot, products: [{ ...pain, id: 'p3', name: 'Paille' }] })
      : new Promise((ok) => { answer = ok }))
    mount()
    await unlock()
    fireEvent.click(await screen.findByRole('button', { name: 'New collection' }))
    expect(await screen.findByRole('button', { name: /^Miel/ })).toBeInTheDocument()
    expect(client.bootstrap.mock.calls[0]!.slice(0, 2)).toEqual(['m1', 't1'])
    expect(client.sync).not.toHaveBeenCalled() // the server's database isn't known yet
    fireEvent.change(screen.getByLabelText('Search products…'), { target: { value: 'pai' } })
    expect(await screen.findByRole('button', { name: /^Paille/ })).toBeInTheDocument() // not stored here yet
    await act(async () => { answer({ ...boot, products: [pain], removed: [], synced_at: 't2' }) })
    expect(await screen.findByRole('button', { name: /^Pain/ })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull())
    expect(await store.catalog('m1')).toMatchObject({ synced_at: 't2', products: [{ id: 'p1' }, { id: 'p2' }] })
    await waitFor(() => expect(client.sync).toHaveBeenCalled())
  })

  it('a first download opens the till on its first page', async () => {
    client.registerDevice.mockResolvedValue({ id: 'dev9', code: 'T09', genesis: 'ignored' })
    client.bootstrap.mockResolvedValueOnce({ ...boot, next: 'p1', synced_at: 't1' }).mockReturnValue(new Promise(() => {}))
    mount()
    expect(await screen.findByText('Till locked')).toBeInTheDocument()
    await waitFor(() => expect(client.bootstrap).toHaveBeenLastCalledWith('m1', undefined, expect.objectContaining({ after: 'p1' })))
  })

  it('a refused update warns and leaves the till usable', async () => {
    await warm()
    client.bootstrap.mockRejectedValue(new PosApiError('boom', 500))
    mount()
    expect(await screen.findByText(/The products could not be updated:/)).toHaveTextContent('boom')
    await unlock()
    expect(await screen.findByRole('button', { name: 'New collection' })).toBeInTheDocument()
  })

  it('an update answered by another database reopens on that database, without syncing this one', async () => {
    localStorage.clear()
    rememberDatabase('a')
    storeName('a')
    const a = await openPosStore('a')
    const g = await genesis('dev')
    await a.saveDevice({ id: 'dev', code: 'T07', key: (await generateDeviceKey()).key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 })
    await a.saveCatalog({ ...boot, database: 'a', synced_at: 't1' })
    client.bootstrap.mockResolvedValue({ ...boot, database: 'b', synced_at: 't2' })
    client.registerDevice.mockResolvedValue({ id: 'dev-b', code: 'T01', genesis: 'ignored' })
    render(<Till marketId="m1" client={client as unknown as PosClient} openStore={openPosStore} />)
    await waitFor(() => expect(client.registerDevice).toHaveBeenCalled())
    expect(await screen.findByText('Till locked')).toBeInTheDocument()
    expect(lastDatabase()).toBe('b')
    expect((await a.catalog('m1'))!.synced_at).toBe('t1')
    expect(client.sync.mock.calls.every(([x]) => x.device_id !== 'dev')).toBe(true)
    localStorage.clear()
  })

  it('goes to the login on a 401 while still locked, even with a stored catalog', async () => {
    await warm()
    client.bootstrap.mockRejectedValue(new PosApiError('no', 401))
    mount()
    await waitFor(() => expect(assign).toHaveBeenCalledWith(loginUrl('m1')))
  })

  it('redirects to the login on a 401', async () => {
    client.bootstrap.mockRejectedValue(new PosApiError('no', 401))
    mount()
    await waitFor(() => expect(assign).toHaveBeenCalledWith(loginUrl('m1')))
  })

  it('offline with nothing cached asks to connect once', async () => {
    client.bootstrap.mockRejectedValue(new TypeError('Failed to fetch'))
    mount()
    expect(await screen.findByText('Connect once to set up this till')).toBeInTheDocument()
  })

  it('explains an insecure context instead of failing silently', async () => {
    const was = window.isSecureContext
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    try {
      mount()
      expect(await screen.findByText(/needs a secure connection/)).toBeInTheDocument()
      expect(client.bootstrap).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'isSecureContext', { value: was, configurable: true })
    }
  })

  it('shows a catalog that cannot be stored instead of reading it as offline', async () => {
    // The server once sent the market's id as "ID": IndexedDB refused the key and the till
    // fell back to an empty cache, never registering, with no reason shown.
    const market: Record<string, unknown> = { ...boot.market, ID: 'm1' }
    delete market.id
    client.bootstrap.mockResolvedValue({ ...boot, market })
    mount()
    expect(await screen.findByText('Connect once to set up this till')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(client.registerDevice).not.toHaveBeenCalled()
  })

  it('shows why the device registration failed', async () => {
    client.bootstrap.mockResolvedValue(boot)
    client.registerDevice.mockRejectedValue(new TypeError('Failed to fetch'))
    mount()
    expect(await screen.findByText(/could not register this device: Failed to fetch/)).toBeInTheDocument()
  })

  it('shows a server error on the setup screen', async () => {
    client.bootstrap.mockRejectedValue(new PosApiError('Market not found', 404, 'NOT_FOUND'))
    mount()
    expect(await screen.findByText('Connect once to set up this till')).toBeInTheDocument()
  })

  it('offline uses the cached catalog: logs a failed password, unlocks fullscreen, opens a session and sells', async () => {
    await saveDevice()
    await store.saveCatalog(boot)
    client.bootstrap.mockRejectedValue(new TypeError('Failed to fetch'))
    const fs = vi.fn().mockRejectedValue(new Error('denied'))
    document.documentElement.requestFullscreen = fs
    mount()
    await unlock('nope')
    await waitFor(async () => expect((await store.pending()).events.map((e) => e.kind)).toEqual(['password_failed']))
    await unlock()
    await waitFor(() => expect(fs).toHaveBeenCalled())
    expect(await screen.findByRole('heading', { name: 'Saturday market' })).toBeInTheDocument()
    expect(screen.getByText('T07')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'New collection' }))
    fireEvent.change(await screen.findByLabelText('Opening float (€)'), { target: { value: '50,5' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })) })
    await waitFor(async () => expect((await store.pending()).events.map((e) => e.kind)).toEqual(['password_failed', 'session_open']))
    expect(await store.currentSession()).toMatchObject({ market_id: 'm1', opening_float: 5050 })

    fireEvent.click(await screen.findByRole('button', { name: /^Miel/ }))
    fireEvent.click(screen.getByRole('button', { name: 'PAY' }))
    expect(await screen.findByTestId('remaining')).toHaveTextContent('8,00')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Card' })).toBeEnabled()) // online: nothing to sync yet
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(screen.getByRole('button', { name: 'Card' })).toBeDisabled()
    expect(screen.getByRole('status', { name: 'Offline' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'PAY' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cash' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))
    expect(await screen.findByText('The basket is empty.')).toBeInTheDocument()
    expect((await store.pending()).tickets).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    fireEvent.click(await screen.findByRole('button', { name: 'New collection' }))
    expect(await screen.findByRole('button', { name: 'PAY' })).toBeInTheDocument() // session already open: no float asked
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Lock' }))
    expect(await screen.findByText('Till locked')).toBeInTheDocument()
  })

  it('opens Former collections, and Settings behind the password', async () => {
    await lockedOffline()
    await unlock()
    fireEvent.click(await screen.findByRole('button', { name: 'Former collections' }))
    expect(await screen.findByText('No session yet.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    expect(await screen.findByText('Password for the settings')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    await unlock()
    expect(await screen.findByRole('button', { name: 'Reset this device' })).toBeInTheDocument()
  })

  it('leaves for the ERP from the password-protected Settings, without the leave prompt', async () => {
    await lockedOffline()
    await unlock()
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    await unlock()
    const unload = new Event('beforeunload', { cancelable: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Leave the till' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(erpPath('/pos')))
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(false) // the guard is gone: no "leave this page?" dialog
  })
})
