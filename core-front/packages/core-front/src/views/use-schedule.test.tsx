import { describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { useSchedule } from './use-schedule'
import { RelationOpsProvider, type RelationOps } from './relation-ops'

const source = { scopeEntity: 'project', path: 'schedule' }
const wrap = (get: RelationOps['get']) =>
  function W({ children }: { children: ReactNode }) {
    return <RelationOpsProvider ops={{ get } as unknown as RelationOps}>{children}</RelationOpsProvider>
  }

describe('useSchedule', () => {
  it('reads the pinned schedule with the milestone and mode, unwrapping a body', async () => {
    const get = vi.fn(async () => ({ id: 'x', body: { finish_days: 3, tasks: [] } })) as unknown as RelationOps['get']
    const { result } = renderHook(() => useSchedule(source, 'p1', { milestone: 'm1', mode: 'logical' }), { wrapper: wrap(get) })
    await waitFor(() => expect(result.current?.finish).toBe(3))
    expect(get).toHaveBeenCalledWith('project', 'p1/schedule?milestone=m1&mode=logical')
  })

  it('is null when off, unpinned or failed', async () => {
    const get = vi.fn(async () => { throw new Error('x') }) as unknown as RelationOps['get']
    const off = renderHook(() => useSchedule(source, 'p1', { enabled: false }), { wrapper: wrap(get) })
    const unpinned = renderHook(() => useSchedule(source, null), { wrapper: wrap(get) })
    const failed = renderHook(() => useSchedule(source, 'p1'), { wrapper: wrap(get) })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect([off.result.current, unpinned.result.current, failed.result.current]).toEqual([null, null, null])
  })
})
