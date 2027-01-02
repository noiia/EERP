import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { BootProduct, Bootstrap } from '../types'
import { addToBasket, basketLines, Collection, fold, PAGE, type BasketItem } from './Collection'

const vat = [{ kind: 'percentage' as const, rate: 0.055, amount: 0 }]
const products: BootProduct[] = [
  { id: 'p1', name: 'Miel', reference: 'PRD-00001', picture: false, unit_price: 8, uom: '', taxes: vat, variants: [] },
  { id: 'p2', name: 'Crème', reference: 'PRD-00002', picture: false, unit_price: 4, uom: '', taxes: vat, variants: [] },
  { id: 'p3', name: 'Confiture', reference: 'JAM', picture: false, unit_price: 6.5, uom: '', taxes: vat,
    variants: [{ id: 'v1', name: 'Figue', unit_price: null, taxes: [], picture: false }, { id: 'v2', name: 'Abricot', unit_price: 7, taxes: [], picture: false }] },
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

  it('exposes a keyboard-accessible quantity edit equivalent to the long press', () => {
    render(<Harness />)
    fireEvent.click(tile(/^Miel/))
    fireEvent.click(screen.getByRole('button', { name: /Edit quantity.*Miel/ }))
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.getByText(/3 × 8,00/)).toBeInTheDocument()
    expect(total()).toBe('24,00 €')
  })

  // jsdom implements neither Tab navigation nor native button activation
  // behavior: dispatching keyDown/keyUp on a <button> never fires its click.
  // This helper therefore dispatches the real key events and then performs the
  // default action a browser would perform for an unprevented key event
  // (click on keyDown for Enter, click on keyUp for Space). It does NOT claim
  // jsdom simulates Tab; tab-order reachability is asserted structurally below,
  // and real Tab/Enter traversal is proven in the browser captures under
  // .superpowers/sdd/08-till/captures/.
  function keyboardActivate(el: HTMLElement, key: 'Enter' | ' ') {
    const opts = { key, bubbles: true, cancelable: true }
    act(() => {
      const down = new KeyboardEvent('keydown', { ...opts, code: key === 'Enter' ? 'Enter' : 'Space' })
      el.dispatchEvent(down)
      if (key === 'Enter' && !down.defaultPrevented) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      const up = new KeyboardEvent('keyup', { ...opts, code: key === 'Enter' ? 'Enter' : 'Space' })
      el.dispatchEvent(up)
      if (key === ' ' && !up.defaultPrevented) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
  }

  function focusableInDomOrder(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]')].filter(
      (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
    )
  }

  it('keyboard: Enter on the focused Edit button opens the dialog with focus on the quantity input', async () => {
    render(<Harness />)
    fireEvent.click(tile(/^Miel/))
    const edit = screen.getByRole('button', { name: /Edit quantity.*Miel/ })
    expect(edit.tagName).toBe('BUTTON')
    expect(edit.tabIndex).toBeGreaterThanOrEqual(0)
    expect(edit).not.toBeDisabled()
    // Reachable in tab order: it is the next focusable element after the
    // previous focusable control in DOM order (not merely tabIndex >= 0).
    const focusables = focusableInDomOrder()
    const idx = focusables.indexOf(edit)
    expect(idx).toBeGreaterThan(0)
    expect(focusables[idx - 1]).toBeDefined()
    edit.focus()
    expect(document.activeElement).toBe(edit)
    keyboardActivate(edit, 'Enter')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('spinbutton')))
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '4' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.getByText(/4 × 8,00/)).toBeInTheDocument()
    expect(total()).toBe('32,00 €')
  })

  it('keyboard: Space on the focused Edit button opens the dialog with focus on the quantity input', async () => {
    render(<Harness />)
    fireEvent.click(tile(/^Miel/))
    const edit = screen.getByRole('button', { name: /Edit quantity.*Miel/ })
    expect(edit.tabIndex).toBeGreaterThanOrEqual(0)
    expect(edit).not.toBeDisabled()
    const focusables = focusableInDomOrder()
    expect(focusables.indexOf(edit)).toBeGreaterThan(0)
    edit.focus()
    expect(document.activeElement).toBe(edit)
    keyboardActivate(edit, ' ')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('spinbutton')))
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.getByText(/2 × 8,00/)).toBeInTheDocument()
    expect(total()).toBe('16,00 €')
  })

  it('renders the quantity field full width with dense margin and top padding in the dialog', () => {
    render(<Harness />)
    fireEvent.click(tile(/^Miel/))
    fireEvent.click(screen.getByRole('button', { name: /Edit quantity.*Miel/ }))
    const field = screen.getByRole('spinbutton').closest('.MuiTextField-root')
    expect(field).not.toBeNull()
    expect(field).toHaveClass('MuiFormControl-fullWidth')
    expect(field).toHaveClass('MuiFormControl-marginDense')
    const content = field!.closest('.MuiDialogContent-root')
    expect(content).not.toBeNull()
    // jsdom reports 0px for DialogContent padding via getComputedStyle, so check
    // the generated Emotion rule for the content's css-* class instead.
    const styles = Array.from(document.querySelectorAll('style')).map((el) => el.textContent ?? '').join('\n')
    expect([...content!.classList].filter((c) => c.startsWith('css-'))
      .some((cls) => new RegExp(`\\.${cls}[^{]*\\{[^}]*padding-top:\\s*16px`).test(styles))).toBe(true)
  })

  it('setting a quantity to zero through the accessible edit removes the line', async () => {
    render(<Harness />)
    fireEvent.click(tile(/^Miel/))
    fireEvent.click(screen.getByRole('button', { name: /Edit quantity.*Miel/ }))
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.getByText('The basket is empty.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('button', { name: 'PAY' })).toBeDisabled()
  })

  it('renders the basket total with tabular figures', () => {
    render(<Harness />)
    fireEvent.click(tile(/^Miel/))
    expect(getComputedStyle(screen.getByTestId('basket-total')).fontFeatureSettings).toContain('tnum')
  })

  it('matches the four-line 180,00 € board example', () => {
    const board: BootProduct[] = [
      { id: 'oak', name: 'Oak shelf', reference: 'OAK', picture: false, unit_price: 54, uom: '', taxes: [], variants: [] },
      { id: 'wall', name: 'Wall bracket', reference: 'WALL', picture: false, unit_price: 12, uom: '', taxes: [], variants: [] },
      { id: 'mount', name: 'Mounting kit', reference: 'KIT', picture: false, unit_price: 9.6, uom: '', taxes: [], variants: [] },
      { id: 'wax', name: 'Furniture wax', reference: 'WAX', picture: false, unit_price: 14.4, uom: '', taxes: [], variants: [] },
    ]
    const localBoot = { ...boot, products: board } as unknown as Bootstrap
    function BoardHarness() {
      const [b, setB] = useState<BasketItem[]>([])
      return <Collection boot={localBoot} basket={b} onChange={setB} onPay={() => {}} />
    }
    render(<BoardHarness />)
    fireEvent.click(tile(/^Oak shelf/)); fireEvent.click(tile(/^Oak shelf/))
    for (let i = 0; i < 4; i++) fireEvent.click(tile(/^Wall bracket/))
    fireEvent.click(tile(/^Mounting kit/))
    fireEvent.click(tile(/^Furniture wax/))
    expect(screen.getAllByTestId('basket-line')).toHaveLength(4)
    expect(screen.getByText(/2 × 54,00 € = 108,00 €/)).toBeInTheDocument()
    expect(screen.getByText(/4 × 12,00 € = 48,00 €/)).toBeInTheDocument()
    expect(total()).toBe('180,00 €')
    expect(screen.getByRole('button', { name: 'PAY' })).toBeEnabled()
  })

  it('at 900 px and above the basket stays inline without opening the drawer', () => {
    const mm = window.matchMedia
    window.matchMedia = ((q: string) => ({ ...mm(q), matches: false })) as typeof window.matchMedia
    try {
      render(<Harness />)
      expect(screen.getByRole('button', { name: 'PAY' })).toBeDisabled()
      fireEvent.click(tile(/^Miel/))
      expect(screen.getByTestId('basket-total').textContent).toBe('8,00 €')
      expect(screen.getByRole('button', { name: 'PAY' })).toBeEnabled()
    } finally {
      window.matchMedia = mm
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

  it('searches accurately by accented name and reference across consecutive queries on a large catalog', () => {
    const many: BootProduct[] = Array.from({ length: 500 }, (_, i) => ({
      ...products[0]!,
      id: `p-${i}`,
      name: i === 42 ? 'Éclair Café' : i === 317 ? 'Crème Brûlée' : `Article ${String(i).padStart(3, '0')}`,
      reference: i === 42 ? 'ECL-042' : i === 317 ? 'CRM-317' : `REF-${String(i).padStart(4, '0')}`,
    }))
    render(<Collection boot={{ ...boot, products: many }} basket={[]} onChange={() => {}} onPay={() => {}} />)
    const search = screen.getByLabelText('Search products…')

    fireEvent.change(search, { target: { value: 'eclair cafe' } })
    expect(tile(/^Éclair Café/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Crème Brûlée/ })).toBeNull()

    fireEvent.change(search, { target: { value: 'CREME BRULEE' } })
    expect(tile(/^Crème Brûlée/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Éclair Café/ })).toBeNull()

    fireEvent.change(search, { target: { value: 'ref-0499' } })
    expect(tile(/^Article 499/)).toBeInTheDocument()

    // Ensure queries cannot bleed across the name/reference boundary.
    fireEvent.change(search, { target: { value: 'cafeecl' } })
    expect(screen.getByText('No product matches.')).toBeInTheDocument()
  })

  it('locks product tile media frames to 4:3 with flexShrink 0 and shows box-open when no picture_id', () => {
    render(<Harness />)
    const mielTile = tile(/^Miel/)
    const media = within(mielTile).getByTestId('pos-tile-media')
    const styles = getComputedStyle(media)
    expect(styles.flexShrink).toBe('0')
    expect(styles.aspectRatio).toBe('4 / 3')
    expect(media.querySelector('svg[data-icon="box-open"]')).not.toBeNull()
  })

  it('shows a variant count badge alongside the price and still opens the variant picker', () => {
    render(<Harness />)
    const jamTile = tile(/^Confiture/)
    expect(within(jamTile).getByTestId('pos-tile-variants')).toHaveTextContent('+2')
    expect(within(tile(/^Miel/)).queryByTestId('pos-tile-variants')).toBeNull()
    fireEvent.click(jamTile)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('uses a breathable auto-fill product grid with gap >= 12px and keeps tiles accessible as buttons', () => {
    render(<Harness />)
    const mielTile = tile(/^Miel/)
    expect(mielTile.tagName).toBe('BUTTON')
    const grid = mielTile.parentElement!
    const gridStyles = getComputedStyle(grid)
    expect(parseFloat(gridStyles.gap)).toBeGreaterThanOrEqual(12)
    const css = Array.from(document.querySelectorAll('style')).map((el) => el.textContent ?? '').join('\n')
    expect(css).toMatch(/repeat\(auto-fill,\s*minmax\(164px,\s*1fr\)\)/)
  })

  it('isolates the scrolling container from the CSS grid and pins grid-auto-rows so overflow-hidden tiles never collapse to hairline rows', () => {
    render(<Harness />)
    const grid = tile(/^Miel/).parentElement!
    const gridStyles = getComputedStyle(grid)
    expect(gridStyles.display).toBe('grid')
    expect(gridStyles.gridAutoRows).toBe('max-content')
    // The scroll container must wrap the grid (not be the grid itself), so CSS Grid
    // never has a definite viewport height that compresses overflow:hidden rows to 0px.
    expect(gridStyles.overflowY).not.toBe('auto')
    expect(getComputedStyle(grid.parentElement!).overflowY).toBe('auto')
  })
})
