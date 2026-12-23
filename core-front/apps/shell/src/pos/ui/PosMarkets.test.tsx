import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const setPassword = vi.fn()
vi.mock('../client', () => ({ posClient: { setPassword: (...a: unknown[]) => setPassword(...a) } }))

import { PosMarkets } from './PosMarkets'

const markets = [{ id: 'm1', name: 'Saturday market' }]

describe('PosMarkets', () => {
  beforeEach(() => setPassword.mockReset())

  it('links each market to its till', () => {
    render(<PosMarkets markets={markets} canSetPassword={false} />)
    expect(screen.getByRole('link', { name: 'Open the till' }).getAttribute('href')).toContain('/pos/till?market=m1')
    expect(screen.queryByRole('button', { name: 'Set password' })).toBeNull()
  })

  it('uses 56 px touch controls for market entry and the password dialog', () => {
    render(<PosMarkets markets={markets} canSetPassword />)
    expect(getComputedStyle(screen.getByRole('link', { name: 'Open the till' })).minHeight).toBe('56px')
    expect(getComputedStyle(screen.getByRole('button', { name: 'Set password' })).minHeight).toBe('56px')
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
    expect(getComputedStyle(screen.getByRole('button', { name: 'Cancel' })).minHeight).toBe('56px')
    expect(getComputedStyle(screen.getByRole('button', { name: 'Save' })).minHeight).toBe('56px')
  })

  it('says when there is no market', () => {
    render(<PosMarkets markets={[]} canSetPassword />)
    expect(screen.getByText('No market yet. Create one in Markets.')).toBeTruthy()
  })

  it('sets a password through the dialog', async () => {
    setPassword.mockResolvedValue(undefined)
    render(<PosMarkets markets={markets} canSetPassword />)
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'abcd' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(setPassword).toHaveBeenCalledWith('m1', 'abcd'))
  })

  it('shows the refusal and stays open', async () => {
    setPassword.mockRejectedValueOnce(new Error('password must be 4 to 64 characters'))
    render(<PosMarkets markets={markets} canSetPassword />)
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'abcd' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('password must be 4 to 64 characters')).toBeTruthy()
  })
})
