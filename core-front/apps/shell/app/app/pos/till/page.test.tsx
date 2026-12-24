import { render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/pos/ui/Till', () => ({ Till: ({ marketId }: { marketId: string }) => <p>till {marketId}</p> }))
import TillPage from './page'

const show = async (q: Record<string, string | string[]>) => {
  await act(async () => { render(<Suspense><TillPage searchParams={Promise.resolve(q)} /></Suspense>) })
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
})
