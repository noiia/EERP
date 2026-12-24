import { beforeEach, describe, expect, it, vi } from 'vitest'

const revalidateTag = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidateTag }))

const client = vi.hoisted(() => ({
  create: vi.fn(async () => ({ id: 'n' })),
  update: vi.fn(async () => ({ id: 'u' })),
  remove: vi.fn(async () => undefined),
  restore: vi.fn(async () => ({ id: 'r' })),
  action: vi.fn(async () => ({ record: { id: 'q' }, invoice_id: 'i' })),
}))
vi.mock('@eerp/core-front/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@eerp/core-front/server')>()
  return { ...actual, createServerApiClient: () => client }
})

import { ApiError } from '@eerp/core-front/server'
import { createRecord, recordAction, removeRecord, restoreRecord, updateRecord } from './actions'

beforeEach(() => {
  revalidateTag.mockReset()
  vi.clearAllMocks()
})

describe('generic entity Server Actions', () => {
  it('forward to the server ApiClient', async () => {
    expect(await createRecord('crm', { name: 'a' })).toEqual({ id: 'n' })
    expect(await updateRecord('crm', '1', { name: 'b' })).toEqual({ id: 'u' })
    expect(await removeRecord('crm', '1')).toBeUndefined()
    expect(await restoreRecord('crm', '1')).toEqual({ id: 'r' })
    expect(client.create).toHaveBeenCalledWith('crm', { name: 'a' })
    expect(client.update).toHaveBeenCalledWith('crm', '1', { name: 'b' })
    expect(client.remove).toHaveBeenCalledWith('crm', '1')
    expect(client.restore).toHaveBeenCalledWith('crm', '1')
    expect(await recordAction('quote', '1', 'accept', undefined, ['invoice'])).toEqual({ record: { id: 'q' }, invoice_id: 'i' })
    expect(client.action).toHaveBeenCalledWith('quote', '1', 'accept', undefined, ['invoice'])
  })

  it('expires the public site cache on a successful event write', async () => {
    expect(await updateRecord('event', '1', { title: 'New' })).toEqual({ id: 'u' })
    expect(revalidateTag.mock.calls).toEqual([
      ['event', { expire: 0 }],
      ['website_page', { expire: 0 }],
    ])
  })

  it('expires the event cache on a successful event_booking action', async () => {
    await recordAction('event_booking', '1', 'confirm')
    expect(revalidateTag).toHaveBeenCalledTimes(1)
    expect(revalidateTag).toHaveBeenCalledWith('event', { expire: 0 })
  })

  it('expires nothing when the write fails', async () => {
    client.update.mockRejectedValueOnce(new ApiError({ code: 'FORBIDDEN', message: 'nope', status: 403 }))
    const out = await updateRecord('event', '1', { title: 'New' })
    expect(out).toHaveProperty('__eerpActionError')
    expect(revalidateTag).not.toHaveBeenCalled()
  })
})
