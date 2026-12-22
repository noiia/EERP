import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { KeyboardEvent } from 'react'
import { useSaveFeedbackStore } from '@eerp/core-front'
import { useReorder } from './use-reorder'

const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
const ids = (l: { id: string }[]) => l.map((x) => x.id)

beforeEach(() => {
  useSaveFeedbackStore.setState({ pending: 0, savedAt: null })
})

describe('useReorder', () => {
  it('moves an item and saves the new ids', () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useReorder(items, save, vi.fn()))
    act(() => result.current.moveTo('c', 0))
    expect(ids(result.current.list)).toEqual(['c', 'a', 'b'])
    expect(save).toHaveBeenCalledWith(['c', 'a', 'b'])
  })

  it('puts the old order back and reports when the save fails', async () => {
    const onError = vi.fn()
    const { result } = renderHook(() => useReorder(items, () => Promise.reject(new Error('no')), onError))
    act(() => result.current.moveTo('a', 2))
    await waitFor(() => expect(onError).toHaveBeenCalled())
    expect(ids(result.current.list)).toEqual(['a', 'b', 'c'])
  })

  it('tracks a successful move in the save-feedback store', async () => {
    const { result } = renderHook(() => useReorder(items, vi.fn().mockResolvedValue(undefined), vi.fn()))
    act(() => result.current.moveTo('c', 0))
    expect(useSaveFeedbackStore.getState().pending).toBe(1)
    await waitFor(() => expect(useSaveFeedbackStore.getState().pending).toBe(0))
    expect(typeof useSaveFeedbackStore.getState().savedAt).toBe('number')
  })

  it('ends the save-feedback store without savedAt when the save fails', async () => {
    const onError = vi.fn()
    const { result } = renderHook(() => useReorder(items, () => Promise.reject(new Error('no')), onError))
    act(() => result.current.moveTo('a', 2))
    expect(useSaveFeedbackStore.getState().pending).toBe(1)
    await waitFor(() => expect(onError).toHaveBeenCalled())
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('moves with Alt and the configured keys', () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useReorder(items, save, vi.fn(), { prev: 'ArrowLeft', next: 'ArrowRight' }))
    const key = (k: string) => ({ altKey: true, key: k, preventDefault: vi.fn() }) as unknown as KeyboardEvent
    act(() => result.current.itemProps('a').onKeyDown(key('ArrowRight')))
    expect(ids(result.current.list)).toEqual(['b', 'a', 'c'])
    act(() => result.current.itemProps('a').onKeyDown(key('ArrowUp')))
    expect(ids(result.current.list)).toEqual(['b', 'a', 'c'])
  })
})
