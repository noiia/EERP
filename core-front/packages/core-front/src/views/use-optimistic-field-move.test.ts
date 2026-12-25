import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { ApiError } from '../api/errors'
import type { EntityActions } from './stores'
import { useSaveFeedbackStore } from './save-feedback'
import { useOptimisticFieldMove } from './use-optimistic-field-move'

beforeEach(() => {
  useSaveFeedbackStore.setState({ pending: 0, savedAt: null })
})

interface Item {
  id: string
  status: string | null
  start?: string | null
}

function actionsWith(
  update: EntityActions<Item>['update'],
): EntityActions<Item> {
  return { create: vi.fn(async (b) => b as Item), update }
}

describe('useOptimisticFieldMove', () => {
  it('seeds records from initialData', () => {
    const initial: Item[] = [{ id: '1', status: 'open' }]
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(vi.fn()), 'status'))
    expect(result.current.records).toEqual(initial)
    expect(result.current.error).toBeNull()
  })

  it('optimistically applies the move before the write resolves, then PATCHes', async () => {
    const initial: Item[] = [{ id: '1', status: 'open' }]
    const update = vi.fn(async (id: string, body: Partial<Item>) => ({ id, ...body }) as Item)
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))

    await act(async () => {
      await result.current.moveField('1', 'won')
    })
    expect(result.current.records[0]?.status).toBe('won')
    expect(update).toHaveBeenCalledWith('1', { status: 'won' })
    expect(result.current.error).toBeNull()
  })

  it("a failed write reverts only its own record's fields, keeping another record's concurrent success", async () => {
    const initial: Item[] = [{ id: '1', status: 'open' }, { id: '2', status: 'open' }]
    let fail!: (e: unknown) => void
    const update = vi.fn((id: string, body: Partial<Item>) =>
      id === '1'
        ? new Promise<Item>((_, reject) => { fail = reject })
        : Promise.resolve({ id, ...body } as Item),
    )
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))
    let first!: Promise<boolean>
    act(() => {
      first = result.current.moveField('1', 'won')
    })
    await act(async () => {
      expect(await result.current.moveField('2', 'lost')).toBe(true)
    })
    await act(async () => {
      fail(new ApiError({ code: 'BAD', message: 'nope', status: 400 }))
      // A refused write says so, for callers keeping an undo history.
      expect(await first).toBe(false)
    })
    expect(result.current.records).toEqual([{ id: '1', status: 'open' }, { id: '2', status: 'lost' }])
    expect(result.current.error?.message).toBe('nope')
  })

  it('is a no-op when the value is unchanged', async () => {
    const initial: Item[] = [{ id: '1', status: 'open' }]
    const update = vi.fn()
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))

    await act(async () => {
      await result.current.moveField('1', 'open')
    })
    expect(update).not.toHaveBeenCalled()
  })

  it('treats a null current value and an explicit null target as unchanged', async () => {
    const initial: Item[] = [{ id: '1', status: null }]
    const update = vi.fn()
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))

    await act(async () => {
      await result.current.moveField('1', null)
    })
    expect(update).not.toHaveBeenCalled()
  })

  it('reverts the optimistic change and surfaces the error on a rejected write', async () => {
    const initial: Item[] = [{ id: '1', status: 'open' }]
    const update = vi.fn(async () => {
      throw new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 })
    })
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))

    await act(async () => {
      await result.current.moveField('1', 'won')
    })
    expect(result.current.records[0]?.status).toBe('open')
    expect(result.current.error).toEqual({ code: 'FORBIDDEN', message: 'no', requestId: undefined })
  })

  it('reconciles with a fresh initialData prop (e.g. after a revalidation elsewhere)', async () => {
    const update = vi.fn(async (id: string, body: Partial<Item>) => ({ id, ...body }) as Item)
    const { result, rerender } = renderHook(
      ({ initial }: { initial: Item[] }) => useOptimisticFieldMove(initial, actionsWith(update), 'status'),
      { initialProps: { initial: [{ id: '1', status: 'open' }] } },
    )
    rerender({ initial: [{ id: '1', status: 'won' }] })
    await waitFor(() => expect(result.current.records[0]?.status).toBe('won'))
  })

  it('moveFields patches several fields in one write, reverting them all on refusal', async () => {
    const initial: Item[] = [{ id: '1', status: 'open', start: '2026-01-01' }]
    const update = vi.fn(async () => {
      throw new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 })
    })
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))

    await act(async () => {
      await result.current.moveFields('1', { status: 'won', start: '2026-01-03' })
    })
    expect(update).toHaveBeenCalledWith('1', { status: 'won', start: '2026-01-03' })
    expect(result.current.records[0]).toEqual(initial[0])
    expect(result.current.error?.code).toBe('FORBIDDEN')
  })

  it('tracks a successful move in the save-feedback store', async () => {
    const initial: Item[] = [{ id: '1', status: 'open' }]
    const update = vi.fn(async (id: string, body: Partial<Item>) => ({ id, ...body }) as Item)
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))

    await act(async () => {
      await result.current.moveField('1', 'won')
    })
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(typeof useSaveFeedbackStore.getState().savedAt).toBe('number')
  })

  it('ends the save-feedback store without savedAt on a rejected write, still reverting', async () => {
    const initial: Item[] = [{ id: '1', status: 'open' }]
    let reject!: (e: unknown) => void
    const update = vi.fn(
      () => new Promise<Item>((_, r) => { reject = r }),
    )
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))
    let moved!: Promise<boolean>
    act(() => {
      moved = result.current.moveField('1', 'won')
    })
    expect(useSaveFeedbackStore.getState().pending).toBe(1)
    await act(async () => {
      reject(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
      await moved
    })
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
    expect(result.current.records[0]?.status).toBe('open')
    expect(result.current.error).toEqual({ code: 'FORBIDDEN', message: 'no', requestId: undefined })
  })

  it('moveFields is a no-op when every field already holds its value', async () => {
    const initial: Item[] = [{ id: '1', status: 'open', start: null }]
    const update = vi.fn()
    const { result } = renderHook(() => useOptimisticFieldMove(initial, actionsWith(update), 'status'))
    await act(async () => {
      await result.current.moveFields('1', { status: 'open', start: null })
    })
    expect(update).not.toHaveBeenCalled()
  })
})
