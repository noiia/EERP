import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { receiptOf, ticketText } from '../printer/ticket'
import type { Bootstrap } from '../types'
import { version } from './Payment'
import { ReceiptPreview, SAMPLE } from './ReceiptPreview'

const bootOf = (name: string, logo_id = ''): Bootstrap => ({
  market: { id: name, name, company_id: null, reader_id: '', header: `Header ${name}`, footer: 'Merci', allow_cash: true, allow_card: false, allow_check: false },
  company: { name: 'Acme', address: 'Toulouse', siret: '1', vat: 'FR1', logo_id }, currency: 'EUR', tax_included: true, products: [],
} as unknown as Bootstrap)

describe('ReceiptPreview', () => {
  it("shows the picked market's receipt with its black-and-white logo", async () => {
    const client = { bootstrap: vi.fn(async (id: string) => bootOf(id, id === 'a' ? 'L' : '')) }
    const getLogo = vi.fn(async () => ({ key: 'L', width: 8, height: 1, bits: btoa('ÿ') }))
    render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]} client={client} getLogo={getLogo} />)
    expect(await screen.findByText(/Header a/)).toBeInTheDocument()
    expect(client.bootstrap).toHaveBeenCalledWith('a', expect.any(String))
    expect(getLogo).toHaveBeenCalledWith('L', 'L')
    expect(screen.getByText(/TOTAL TTC/)).toBeInTheDocument()
    fireEvent.mouseDown(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: 'B' }))
    expect(await screen.findByText(/Header b/)).toBeInTheDocument()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('renders no logo image when the logo cannot be drawn, and never prints', async () => {
    // jsdom has no 2D canvas, so logoDataUrl returns '' here: the preview must not
    // render an <img> with an empty src (which would refetch the page).
    const client = { bootstrap: vi.fn(async (id: string) => bootOf(id, 'L')) }
    const getLogo = vi.fn(async () => ({ key: 'L', width: 8, height: 1, bits: btoa('ÿ') }))
    render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }]} client={client} getLogo={getLogo} />)
    expect(await screen.findByText(/Header a/)).toBeInTheDocument()
    expect(screen.queryByRole('img')).toBeNull()
    expect(getLogo).toHaveBeenCalledWith('L', 'L')
  })

  it('shows the receipt byte-for-byte from the same data the till prints, scrollable when long', async () => {
    const client = { bootstrap: vi.fn(async (id: string) => bootOf(id)) }
    render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }]} client={client} />)
    const pre = (await screen.findByTestId('receipt')).querySelector('pre')!
    expect(pre.textContent).toBe(ticketText(receiptOf({ ...bootOf('a'), logo: null } as Bootstrap, SAMPLE, version())).join('\n'))
    expect(getComputedStyle(screen.getByTestId('receipt')).overflowX).toBe('auto')
    expect(getComputedStyle(pre).whiteSpace).toBe('pre')
  })

  it('keeps the market selector at the POS touch height', async () => {
    const client = { bootstrap: vi.fn(async (id: string) => bootOf(id)) }
    render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]} client={client} />)
    await screen.findByText(/Header a/)
    const root = screen.getByRole('combobox').closest('.MuiOutlinedInput-root')!
    expect(parseInt(getComputedStyle(root).minHeight)).toBeGreaterThanOrEqual(56)
  })

  it('isolates one market\'s failure: switching to a good market clears the error', async () => {
    const client = { bootstrap: vi.fn(async (id: string) => { if (id === 'a') throw new Error('no password yet'); return bootOf(id) }) }
    render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]} client={client} />)
    expect(await screen.findByText('no password yet')).toBeInTheDocument()
    fireEvent.mouseDown(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: 'B' }))
    expect(await screen.findByText(/Header b/)).toBeInTheDocument()
    // ErrorAlert collapses shut over a transition before unmounting the last error.
    await waitFor(() => expect(screen.queryByText('no password yet')).toBeNull())
  })

  it('says why a market has no preview, and when there is no market', async () => {
    const client = { bootstrap: vi.fn().mockRejectedValue(new Error('the market has no password yet')) }
    const { unmount } = render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }]} client={client} />)
    await waitFor(() => expect(screen.getByText('the market has no password yet')).toBeInTheDocument())
    unmount()
    render(<ReceiptPreview markets={[]} client={client} />)
    expect(screen.getByText('Create a market to preview its receipt.')).toBeInTheDocument()
  })
})
