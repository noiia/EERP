import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@eerp/core-front/server'

const apiRequestMock = vi.fn()
vi.mock('@eerp/core-front/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@eerp/core-front/server')>()
  return { ...actual, apiRequest: (...args: unknown[]) => apiRequestMock(...args) }
})

import { getCacheStats } from './cache-stats'

beforeEach(() => {
  apiRequestMock.mockReset()
})

describe('getCacheStats', () => {
  it('reads GET /cache/stats', async () => {
    apiRequestMock.mockResolvedValue({ enabled: false, tables: [] })
    await expect(getCacheStats()).resolves.toEqual({ enabled: false, tables: [] })
    expect(apiRequestMock).toHaveBeenCalledWith('GET', '/cache/stats')
  })

  it('answers null when the read fails', async () => {
    apiRequestMock.mockRejectedValue(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
    await expect(getCacheStats()).resolves.toBeNull()
  })
})
