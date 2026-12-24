import { beforeEach, describe, expect, it, vi } from 'vitest'

const revalidateTag = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidateTag }))

import { expireSiteTags } from './site-cache'

beforeEach(() => {
  revalidateTag.mockReset()
})

describe('expireSiteTags', () => {
  it('expires the event tags immediately on an event write', () => {
    expireSiteTags('event')
    expect(revalidateTag.mock.calls).toEqual([
      ['event', { expire: 0 }],
      ['website_page', { expire: 0 }],
    ])
  })

  it('expires the event tag on session, availability and booking writes', () => {
    for (const entity of ['event_session', 'event_availability', 'event_booking']) {
      revalidateTag.mockReset()
      expireSiteTags(entity)
      expect(revalidateTag).toHaveBeenCalledTimes(1)
      expect(revalidateTag).toHaveBeenCalledWith('event', { expire: 0 })
    }
  })

  it('does nothing for an entity the public site does not read', () => {
    expireSiteTags('product')
    expireSiteTags('crm')
    expect(revalidateTag).not.toHaveBeenCalled()
  })
})
