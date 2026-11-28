import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PosStore } from '../store'
import { Home, parseCents } from './Home'

describe('parseCents', () => {
  it.each([['12', 1200], ['12,5', 1250], ['12.05', 1205], [' 0 ', 0], ['', null], ['-1', null], ['1,234', null], ['abc', null]])('%j → %j', (s, want) => {
    expect(parseCents(s)).toBe(want)
  })
})

describe('Home', () => {
  it('shows an error when the session cannot be opened', async () => {
    const store = { currentSession: vi.fn().mockResolvedValue(null), openSession: vi.fn().mockRejectedValue(new Error('disk full')), logEvent: vi.fn() } as unknown as PosStore
    const onCollect = vi.fn()
    render(<Home store={store} marketId="m" title="M" onCollect={onCollect} onLock={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New collection' })) })
    expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Opening float (€)'), { target: { value: '20' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })) })
    expect(await screen.findByText('disk full')).toBeInTheDocument()
    expect(onCollect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })

  it("refuses another market's open session", async () => {
    const store = { currentSession: vi.fn().mockResolvedValue({ id: 's', market_id: 'other', opened_at: 'x', opening_float: 0 }) } as unknown as PosStore
    const onCollect = vi.fn()
    render(<Home store={store} marketId="m" title="M" onCollect={onCollect} onLock={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New collection' })) })
    expect(await screen.findByText('Close the session of the other market first')).toBeInTheDocument()
    expect(onCollect).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Opening float (€)')).toBeNull()
  })

  it('opens the session even when its event cannot be logged', async () => {
    const store = { currentSession: vi.fn().mockResolvedValue(null), openSession: vi.fn().mockResolvedValue(undefined), logEvent: vi.fn().mockRejectedValue(new Error('x')) } as unknown as PosStore
    const onCollect = vi.fn()
    render(<Home store={store} marketId="m" title="M" onCollect={onCollect} onLock={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New collection' })) })
    fireEvent.change(screen.getByLabelText('Opening float (€)'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })) })
    expect(onCollect).toHaveBeenCalledWith(expect.objectContaining({ market_id: 'm', opening_float: 0 }))
  })
})
