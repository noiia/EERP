import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { FocusEvent } from 'react'
import { useAutoHideHeader } from './office-header'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useAutoHideHeader', () => {
  it('is shown while pinned and hidden by default once mounted unpinned', () => {
    expect(renderHook(() => useAutoHideHeader(true)).result.current.shown).toBe(true)
    expect(renderHook(() => useAutoHideHeader(false)).result.current.shown).toBe(false)
  })

  it('reveals on demand and hides 600 ms after the pointer leaves', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.reveal())
    expect(result.current.shown).toBe(true)
    act(() => result.current.scheduleHide())
    act(() => vi.advanceTimersByTime(599))
    expect(result.current.shown).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.shown).toBe(false)
  })

  it('a reveal cancels a pending hide', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.reveal())
    act(() => result.current.scheduleHide())
    act(() => result.current.reveal())
    act(() => vi.advanceTimersByTime(2000))
    expect(result.current.shown).toBe(true)
  })

  it('stays shown 1.5 s after being unpinned, then slides away', () => {
    const { result, rerender } = renderHook(({ pinned }) => useAutoHideHeader(pinned), {
      initialProps: { pinned: true },
    })
    rerender({ pinned: false })
    expect(result.current.shown).toBe(true)
    act(() => vi.advanceTimersByTime(1500))
    expect(result.current.shown).toBe(false)
  })

  it('toggle with pinned === true leaves shown true (no visible change)', () => {
    const { result } = renderHook(() => useAutoHideHeader(true))
    expect(result.current.shown).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(true)
  })

  it('toggles from the pull tab', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(false)
  })

  it('shows while focus is inside the bar', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    const bar = document.createElement('div')
    const inside = document.createElement('button')
    bar.append(inside)
    const ev = (related: Element | null) =>
      ({ currentTarget: bar, relatedTarget: related }) as unknown as FocusEvent<HTMLElement>
    act(() => result.current.focusProps.onFocus())
    expect(result.current.shown).toBe(true)
    act(() => result.current.focusProps.onBlur(ev(inside)))
    expect(result.current.shown).toBe(true)
    act(() => result.current.focusProps.onBlur(ev(null)))
    expect(result.current.shown).toBe(false)
  })

  it('a toggle hides despite a pending hide, and the next toggle re-shows it', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.reveal())
    act(() => result.current.scheduleHide())
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(false)
    act(() => vi.advanceTimersByTime(600))
    expect(result.current.shown).toBe(false)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(true)
    act(() => vi.advanceTimersByTime(600))
    expect(result.current.shown).toBe(true)
  })

  it('hides from the pull tab while the pointer is over the bar', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.reveal())
    expect(result.current.shown).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(false)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(true)
  })

  it('hides from the pull tab while the bar holds keyboard focus', () => {
    const { result } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.focusProps.onFocus())
    expect(result.current.shown).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(false)
    act(() => result.current.toggle())
    expect(result.current.shown).toBe(true)
  })

  it('leaves no timer behind on unmount', () => {
    const { result, unmount } = renderHook(() => useAutoHideHeader(false))
    act(() => result.current.scheduleHide())
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
