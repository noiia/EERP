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

  it('offers Close session only while a session is open', async () => {
    const onCloseSession = vi.fn()
    const closed = { currentSession: vi.fn().mockResolvedValue(null) } as unknown as PosStore
    const { unmount } = render(<Home store={closed} marketId="m" title="M" onCollect={() => {}} onLock={() => {}} onCloseSession={onCloseSession} />)
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull()
    unmount()
    const open = { currentSession: vi.fn().mockResolvedValue({ id: 's', market_id: 'm', opened_at: 'x', opening_float: 0 }) } as unknown as PosStore
    render(<Home store={open} marketId="m" title="M" onCollect={() => {}} onLock={() => {}} onCloseSession={onCloseSession} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Close session' }))
    expect(onCloseSession).toHaveBeenCalledOnce()
  })

  it('names a stuck close Retry close', async () => {
    const store = { currentSession: vi.fn().mockResolvedValue({ id: 's', market_id: 'm', opened_at: 'x', opening_float: 0, closing: true }) } as unknown as PosStore
    render(<Home store={store} marketId="m" title="M" onCollect={() => {}} onLock={() => {}} onCloseSession={() => {}} />)
    expect(await screen.findByRole('button', { name: 'Retry close' })).toBeInTheDocument()
  })

  it('centers the action button column at maxWidth 560px while keeping the header bar spanning cleanly', () => {
    const store = { currentSession: vi.fn().mockResolvedValue(null) } as unknown as PosStore
    render(<Home store={store} marketId="m" title="Market Hall" onCollect={() => {}} onLock={() => {}} />)
    const actionColumn = screen.getByRole('button', { name: 'New collection' }).parentElement!
    const heading = screen.getByRole('heading', { name: 'Market Hall' })
    const headerRow = heading.parentElement!
    expect(actionColumn.contains(headerRow)).toBe(false)
    const colStyle = getComputedStyle(actionColumn)
    expect(colStyle.maxWidth).toBe('560px')
    expect(colStyle.marginLeft).toBe('auto')
    expect(colStyle.marginRight).toBe('auto')
  })
})
