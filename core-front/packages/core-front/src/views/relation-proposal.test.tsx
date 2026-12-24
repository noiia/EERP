import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { PROPOSAL_MS, RelationProposal } from './relation-proposal'

// The proposal banner: 10 s, a bar draining right to left, paused while hovered, full
// time again on leaving, Apply the only way to change anything.

describe('RelationProposal', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const setup = () => {
    const onApply = vi.fn(async () => {})
    const onClose = vi.fn()
    render(<RelationProposal message="A → B: the dates now suit Start to start" onApply={onApply} onClose={onClose} />)
    const width = () => parseFloat(screen.getByTestId('relation-proposal-bar').style.width)
    return { onApply, onClose, width }
  }

  it('goes away after 10 seconds without applying, the bar draining meanwhile', () => {
    const { onApply, onClose, width } = setup()
    expect(width()).toBe(100)
    expect(screen.getByRole('progressbar')).toHaveAccessibleName('10 seconds left')
    act(() => vi.advanceTimersByTime(PROPOSAL_MS / 2))
    expect(width()).toBeCloseTo(50, 0)
    expect(onClose).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(PROPOSAL_MS / 2 + 100))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onApply).not.toHaveBeenCalled()
  })

  it('stops while pointed at, and starts the full 10 seconds again on leaving', () => {
    const { onClose, width } = setup()
    act(() => vi.advanceTimersByTime(6000))
    fireEvent.pointerEnter(screen.getByTestId('relation-proposal'))
    act(() => vi.advanceTimersByTime(30_000))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('progressbar')).toHaveAccessibleName('Paused')
    fireEvent.pointerLeave(screen.getByTestId('relation-proposal'))
    expect(width()).toBe(100)
    act(() => vi.advanceTimersByTime(PROPOSAL_MS - 500))
    expect(onClose).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(700))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Apply applies and closes', async () => {
    const { onApply, onClose } = setup()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    })
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Dismiss closes without applying', () => {
    const { onApply, onClose } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onApply).not.toHaveBeenCalled()
  })
})
