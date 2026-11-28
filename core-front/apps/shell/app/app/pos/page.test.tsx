import { beforeEach, describe, expect, it, vi } from 'vitest'

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const active = vi.fn()
const list = vi.fn()
vi.mock('next/navigation', () => ({ notFound: () => notFound() }))
vi.mock('@/lib/session', () => ({ requireAuth: async () => ({ permissions: ['pos:markets:write'] }) }))
vi.mock('@/lib/module-state', () => ({ activeModuleNames: () => active() }))
vi.mock('@eerp/core-front/server', () => ({ createServerApiClient: () => ({ list }) }))
vi.mock('@/pos/ui/PosMarkets', () => ({ PosMarkets: () => null }))

import PosPage from './page'

describe('/pos page', () => {
  beforeEach(() => {
    notFound.mockClear()
    list.mockResolvedValue([])
  })
  it('404s while the pos module is inactive', async () => {
    active.mockResolvedValue(new Set(['sale']))
    await expect(PosPage()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(list).not.toHaveBeenCalled()
  })
  it('renders the markets with the password permission when active', async () => {
    active.mockResolvedValue(new Set(['pos']))
    const el = (await PosPage()) as { props: { canSetPassword: boolean } }
    expect(el.props.canSetPassword).toBe(true)
    expect(list).toHaveBeenCalledWith('pos_market', { order: 'name' })
  })
})
