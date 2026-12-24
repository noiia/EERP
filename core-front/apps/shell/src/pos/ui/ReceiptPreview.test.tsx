import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Bootstrap } from '../types'
import { ReceiptPreview } from './ReceiptPreview'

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

  it('says why a market has no preview, and when there is no market', async () => {
    const client = { bootstrap: vi.fn().mockRejectedValue(new Error('the market has no password yet')) }
    const { unmount } = render(<ReceiptPreview markets={[{ id: 'a', name: 'A' }]} client={client} />)
    await waitFor(() => expect(screen.getByText('the market has no password yet')).toBeInTheDocument())
    unmount()
    render(<ReceiptPreview markets={[]} client={client} />)
    expect(screen.getByText('Create a market to preview its receipt.')).toBeInTheDocument()
  })
})
