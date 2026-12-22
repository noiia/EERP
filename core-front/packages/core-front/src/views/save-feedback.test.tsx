import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { SaveFeedbackHost, defaultIsFailure, trackSave, useSaveFeedbackStore } from './save-feedback'

beforeEach(() => {
  useSaveFeedbackStore.setState({ pending: 0, savedAt: null })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useSaveFeedbackStore', () => {
  it('begin/end(true) sets savedAt only when pending returns to 0', () => {
    const { begin, end } = useSaveFeedbackStore.getState()
    begin()
    begin()
    end(true)
    expect(useSaveFeedbackStore.getState().pending).toBe(1)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()

    end(true)
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(typeof useSaveFeedbackStore.getState().savedAt).toBe('number')
  })

  it('end(false) never sets savedAt', () => {
    const { begin, end } = useSaveFeedbackStore.getState()
    begin()
    end(false)
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('end at pending 0 leaves pending at 0 and does not set savedAt on failure', () => {
    useSaveFeedbackStore.getState().end(false)
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('end(true) at pending 0 leaves pending at 0', () => {
    useSaveFeedbackStore.getState().end(true)
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
  })
})

describe('defaultIsFailure', () => {
  it('is true for { ok: false } and ActionError values, false otherwise', () => {
    expect(defaultIsFailure({ ok: false, message: 'no' })).toBe(true)
    expect(
      defaultIsFailure({
        __eerpActionError: { code: 'X', message: 'm', requestId: 'r', status: 422 },
      }),
    ).toBe(true)
    expect(defaultIsFailure({ ok: true })).toBe(false)
    expect(defaultIsFailure(42)).toBe(false)
    expect(defaultIsFailure(null)).toBe(false)
  })
})

describe('trackSave', () => {
  it('returns the value and ends ok on success', async () => {
    const result = await trackSave(async () => ({ ok: true as const }))
    expect(result).toEqual({ ok: true })
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(typeof useSaveFeedbackStore.getState().savedAt).toBe('number')
  })

  it('ends not-ok for an { ok: false } result', async () => {
    const result = await trackSave(async () => ({ ok: false, message: 'no' }))
    expect(result).toEqual({ ok: false, message: 'no' })
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('ends not-ok and rethrows the same error object', async () => {
    const error = new Error('boom')
    await expect(trackSave(async () => {
      throw error
    })).rejects.toBe(error)
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('ends not-ok for an ActionError-shaped result', async () => {
    const actionError = {
      __eerpActionError: { code: 'X', message: 'm', requestId: 'r', status: 422 },
    }
    const result = await trackSave(async () => actionError)
    expect(result).toBe(actionError)
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('honours a custom isFailure predicate', async () => {
    await trackSave(async () => 0, (r) => r === 0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()

    await trackSave(async () => 1, (r) => r === 0)
    expect(typeof useSaveFeedbackStore.getState().savedAt).toBe('number')
  })

  it('two concurrent saves set savedAt only after the second ends', async () => {
    let resolveFirst!: () => void
    let resolveSecond!: () => void
    const first = new Promise<void>((resolve) => {
      resolveFirst = resolve
    })
    const second = new Promise<void>((resolve) => {
      resolveSecond = resolve
    })

    const p1 = trackSave(() => first)
    const p2 = trackSave(() => second)
    expect(useSaveFeedbackStore.getState().pending).toBe(2)

    resolveFirst()
    await p1
    expect(useSaveFeedbackStore.getState().pending).toBe(1)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()

    resolveSecond()
    await p2
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(typeof useSaveFeedbackStore.getState().savedAt).toBe('number')
  })
})

describe('SaveFeedbackHost', () => {
  it('renders nothing when idle', () => {
    render(<SaveFeedbackHost />)
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
  })

  it('renders Saving… while pending', async () => {
    render(<SaveFeedbackHost />)
    act(() => useSaveFeedbackStore.getState().begin())
    expect(await screen.findByText('Saving…')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
  })

  it('renders a check icon and Saved after a successful save', async () => {
    const { container } = render(<SaveFeedbackHost />)
    await act(async () => {
      await trackSave(async () => ({ ok: true as const }))
    })

    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(container.querySelector('svg[data-icon="check"]')).not.toBeNull()
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
  })

  it('renders nothing after a failed save', async () => {
    render(<SaveFeedbackHost />)
    await act(async () => {
      await trackSave(async () => ({ ok: false, message: 'no' }))
    })

    await waitFor(() => expect(useSaveFeedbackStore.getState().savedAt).toBeNull())
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
  })

  it('a new begin while Saved is showing switches back to Saving… and re-arms Saved', async () => {
    render(<SaveFeedbackHost />)
    await act(async () => {
      await trackSave(async () => ({ ok: true as const }))
    })
    expect(await screen.findByText('Saved')).toBeInTheDocument()

    act(() => useSaveFeedbackStore.getState().begin())
    expect(await screen.findByText('Saving…')).toBeInTheDocument()

    await act(async () => {
      useSaveFeedbackStore.getState().end(true)
    })
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('hides Saved after 2000 ms', async () => {
    vi.useFakeTimers()
    render(<SaveFeedbackHost />)
    await act(async () => {
      await trackSave(async () => ({ ok: true as const }))
    })
    expect(screen.getByText('Saved')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
  })
})
