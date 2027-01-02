import { render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/pos/ui/Till', () => ({ Till: ({ marketId }: { marketId: string }) => <p>till {marketId}</p> }))
import TillPage from './page'

const show = async (q: Record<string, string | string[]>) => {
  let container: HTMLElement | undefined
  await act(async () => { container = render(<Suspense><TillPage searchParams={Promise.resolve(q)} /></Suspense>).container })
  return container!
}

describe('/pos/till page', () => {
  it('renders the till for ?market=', async () => {
    await show({ market: 'm1' })
    expect(screen.getByText('till m1')).toBeInTheDocument()
  })
  it('takes the first of a repeated market', async () => {
    await show({ market: ['m2', 'm3'] })
    expect(screen.getByText('till m2')).toBeInTheDocument()
  })
  it('asks for a market without one', async () => {
    await show({})
    expect(screen.getByText('Pick a market first.')).toBeInTheDocument()
  })

  it('shows a structured empty state with a 44px market-picker action without a market', async () => {
    const container = await show({})
    expect(screen.getByRole('heading', { name: 'Point of Sale' })).toBeInTheDocument()
    expect(screen.getByText('Pick a market first.')).toBeInTheDocument()
    const picker = screen.getByRole('link', { name: 'Choose a market' })
    expect(picker.getAttribute('href')).toBe('/app/pos')
    expect(getComputedStyle(picker).minHeight).toBe('44px')
    // A contained empty-state card, not a bare line: the card pads its content.
    expect(container.querySelector('.MuiCard-root')).toHaveStyle({ padding: '32px' })
  })
})
