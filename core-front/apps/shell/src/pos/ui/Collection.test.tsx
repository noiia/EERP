import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { BootProduct, Bootstrap } from '../types'
import { addToBasket, basketLines, Collection, fold, PAGE, type BasketItem } from './Collection'

const vat = [{ kind: 'percentage' as const, rate: 0.055, amount: 0 }]
const products: BootProduct[] = [
  { id: 'p1', name: 'Miel', reference: 'PRD-00001', picture: false, unit_price: 8, uom: '', taxes: vat, variants: [] },
  { id: 'p2', name: 'Crème', reference: 'PRD-00002', picture: false, unit_price: 4, uom: '', taxes: vat, variants: [] },
  { id: 'p3', name: 'Confiture', reference: 'JAM', picture: false, unit_price: 6.5, uom: '', taxes: vat,
    variants: [{ id: 'v1', name: 'Figue', unit_price: null, tax_rate: null, picture: false }, { id: 'v2', name: 'Abricot', unit_price: 7, tax_rate: null, picture: false }] },
]
const boot = { market: { id: 'm', name: 'Market' }, currency: 'EUR', tax_included: true, products } as unknown as Bootstrap

function Harness({ onPay = () => {} }: { onPay?: () => void }) {
  const [b, setB] = useState<BasketItem[]>([])
  return <Collection boot={boot} basket={b} onChange={setB} onPay={onPay} />
}
const tile = (name: RegExp) => screen.getByRole('button', { name })
const total = () => screen.getByTestId('basket-total').textContent

describe('Collection', () => {
  it('folds case and accents', () => {
    expect(fold('Crème BRÛLÉE')).toBe('creme brulee')
  })

  it('a tap adds one, + and − change the quantity', () => {
    const onPay = vi.fn()
    render(<Harness onPay={onPay} />)
    expect(screen.getByRole('button', { name: 'PAY' })).toBeDisabled()
    fireEvent.click(tile(/^Miel/))
    fireEvent.click(tile(/^Miel/))
    expect(screen.getByText(/2 × 8,00/)).toBeInTheDocument()
    expect(total()).toBe('16,00 €')
    fireEvent.click(screen.getByRole('button', { name: 'Remove one' }))
    expect(total()).toBe('8,00 €')
    fireEvent.click(screen.getByRole('button', { name: 'Add one' }))
    expect(total()).toBe('16,00 €')
    fireEvent.click(screen.getByRole('button', { name: 'PAY' }))
    expect(onPay).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Remove one' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove one' }))
    expect(screen.getByText('The basket is empty.')).toBeInTheDocument()
  })

  it('a search for miel matches Miel, creme matches Crème, and a reference', () => {
    render(<Harness />)
    const search = screen.getByLabelText('Search products…')
    fireEvent.change(search, { target: { value: 'miel' } })
    expect(tile(/^Miel/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Crème/ })).toBeNull()
    fireEvent.change(search, { target: { value: 'CREME' } })
    expect(tile(/^Crème/)).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'jam' } })
    expect(tile(/^Confiture/)).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No product matches.')).toBeInTheDocument()
  })

  it('a product with variants opens a picker', () => {
    render(<Harness />)
    fireEvent.click(tile(/^Confiture/))
    const dlg = screen.getByRole('dialog')
    expect(within(dlg).getByText('Figue')).toBeInTheDocument()
    fireEvent.click(within(dlg).getByRole('button', { name: /Abricot/ }))
    expect(screen.getByText('Confiture (Abricot)')).toBeInTheDocument()
    expect(total()).toBe('7,00 €')
  })

  it('a long press sets the quantity', () => {
    vi.useFakeTimers()
    try {
      render(<Harness />)
      fireEvent.click(tile(/^Miel/))
      fireEvent.pointerDown(screen.getByTestId('basket-line'))
      act(() => { vi.advanceTimersByTime(600) })
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } })
      fireEvent.click(screen.getByRole('button', { name: 'OK' }))
      expect(total()).toBe('40,00 €')
    } finally {
      vi.useRealTimers()
    }
  })

  it('below 900 px the basket is a bottom drawer', () => {
    const mm = window.matchMedia
    window.matchMedia = ((q: string) => ({ ...mm(q), matches: true })) as typeof window.matchMedia
    try {
      render(<Harness />)
      expect(screen.queryByTestId('basket-total')).toBeNull()
      fireEvent.click(tile(/^Miel/))
      fireEvent.click(screen.getByRole('button', { name: /Basket \(1\)/ }))
      expect(screen.getByTestId('basket-total').textContent).toBe('8,00 €')
    } finally {
      window.matchMedia = mm
    }
  })

  it('while the catalog updates, finds and sells a product only the server has', async () => {
    const fresh = { ...products[0]!, unit_price: 9 }
    const search = vi.fn(async (q: string) => q === 'miel' ? [fresh, { ...products[0]!, id: 'new', name: 'Miel new' }] : [])
    const onChange = vi.fn()
    const view = (extra: object) => <Collection boot={boot} basket={[]} onChange={onChange} onPay={() => {}} {...extra} />
    const { rerender } = render(view({ search }))
    expect(screen.getByRole('progressbar', { name: 'Updating the products' })).toBeInTheDocument()
    const box = screen.getByLabelText('Search products…')
    fireEvent.change(box, { target: { value: 'zzz' } })
    expect(screen.getByText('Searching…')).toBeInTheDocument() // not "No product matches." before the server answered
    expect(await screen.findByText('No product matches.')).toBeInTheDocument()
    fireEvent.change(box, { target: { value: 'miel' } })
    fireEvent.click(await screen.findByRole('button', { name: /^Miel new/ }))
    expect(onChange).toHaveBeenCalledWith([{ product: expect.objectContaining({ id: 'new' }), variant: null, quantity: 1 }])
    expect(tile(/^Miel ?9,00/)).toBeInTheDocument() // the server's copy replaces the stored one
    search.mockRejectedValueOnce(new TypeError('offline'))
    fireEvent.change(box, { target: { value: 'mie' } })
    expect(tile(/^Miel/)).toBeInTheDocument() // the stored products stay
    rerender(view({}))
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('products arriving in the background keep the scrolled grid', () => {
    const scrollTo = vi.fn()
    Element.prototype.scrollTo = scrollTo as never
    try {
      const { rerender } = render(<Collection boot={boot} basket={[]} onChange={() => {}} onPay={() => {}} />)
      scrollTo.mockClear()
      rerender(<Collection boot={{ ...boot, products: [...products] }} basket={[]} onChange={() => {}} onPay={() => {}} />)
      expect(scrollTo).not.toHaveBeenCalled()
    } finally { delete (Element.prototype as { scrollTo?: unknown }).scrollTo }
  })

  it('builds wire lines with integer cents', () => {
    const b = addToBasket(addToBasket([], products[0]!, null, 2), products[0]!, null, -2)
    expect(b).toEqual([])
    expect(basketLines(addToBasket([], products[0]!, null, 3), true)[0]).toMatchObject({ quantity: 3, unit_ttc: 800, total_ttc: 2400, rate_bp: 550 })
  })

  it('shows pictures and renders more products as the grid end scrolls into view', () => {
    let fire: (() => void) | undefined
    class IO { constructor(cb: IntersectionObserverCallback) { fire = () => cb([{ isIntersecting: true }] as IntersectionObserverEntry[], this as unknown as IntersectionObserver) } observe() {} disconnect() {} }
    vi.stubGlobal('IntersectionObserver', IO)
    try {
      const many: BootProduct[] = Array.from({ length: PAGE + 5 }, (_, i) => ({ ...products[0]!, id: `x${i}`, name: `P${String(i).padStart(3, '0')}`, picture: i === 0, picture_id: i === 0 ? 'pic 1' : null, picture_version: 't1' }))
      const { container } = render(<Collection boot={{ ...boot, products: many }} basket={[]} onChange={() => {}} onPay={() => {}} />)
      expect(screen.getAllByRole('button', { name: /^P\d/ })).toHaveLength(PAGE)
      const imgs = container.querySelectorAll('img')
      expect(imgs).toHaveLength(1)
      expect(imgs[0]).toHaveAttribute('src', '/api/pictures/pic%201?v=t1')
      act(() => fire!())
      expect(screen.getAllByRole('button', { name: /^P\d/ })).toHaveLength(PAGE + 5)
      expect(screen.queryByTestId('more-products')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
