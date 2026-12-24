import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiRequestMock, revalidateTagMock } = vi.hoisted(() => ({ apiRequestMock: vi.fn(), revalidateTagMock: vi.fn() }))
vi.mock('@eerp/core-front/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@eerp/core-front/server')>()),
  apiRequest: apiRequestMock,
}))
vi.mock('next/cache', () => ({ revalidateTag: revalidateTagMock }))

import { getPurgeDelay, listPurges, rollbackPurge, schedulePurge, setPurgeDelay } from './module-purges'

const wire = { id: 'p1', module_name: 'crm', created_at: '2026-12-01T00:00:00Z', status: 'pending', tables: ['crm'] }

beforeEach(() => {
  apiRequestMock.mockReset()
  revalidateTagMock.mockReset()
})

describe('module purges', () => {
  it('schedulePurge POSTs the module, maps created_at and revalidates', async () => {
    apiRequestMock.mockResolvedValue(wire)
    const p = await schedulePurge('crm')
    expect(apiRequestMock).toHaveBeenCalledWith('POST', '/module_purges', { module: 'crm' })
    expect(p.requested_at).toBe('2026-12-01T00:00:00Z')
    expect(revalidateTagMock).toHaveBeenCalledWith('modules', 'max')
  })

  it('rollbackPurge DELETEs and revalidates', async () => {
    apiRequestMock.mockResolvedValue({ ...wire, tables: null })
    expect((await rollbackPurge('p1')).tables).toEqual([])
    expect(apiRequestMock).toHaveBeenCalledWith('DELETE', '/module_purges/p1')
    expect(revalidateTagMock).toHaveBeenCalled()
  })

  it('listPurges unwraps the envelope', async () => {
    apiRequestMock.mockResolvedValue({ data: [wire] })
    expect((await listPurges())[0].module_name).toBe('crm')
  })

  it('reads and writes the delay', async () => {
    apiRequestMock.mockResolvedValue({ delay_days: 7 })
    expect(await getPurgeDelay()).toBe(7)
    expect(await setPurgeDelay(3)).toBe(7)
    expect(apiRequestMock).toHaveBeenLastCalledWith('PUT', '/module_purges/settings', { delay_days: 3 })
  })
})
