import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@/generated/generated-modules', () => ({}))
const requireAuth = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/session', () => ({ requireAuth }))
// A plain function, not vi.fn: Vitest reports an error thrown through a spy
// even when the page catches it.
const list = vi.hoisted(() => ({ fn: (async () => []) as (entity: string) => Promise<unknown[]> }))
const registry = vi.hoisted(() => ({
  map: new Map<string, unknown>([['/appstore', { descriptor: { entity: 'modules' } }]]),
}))
vi.mock('@eerp/core-front/server', () => ({
  createServerApiClient: () => ({ list: (entity: string) => list.fn(entity) }),
  moduleRegistry: { buildRegistry: () => registry.map },
  serializeError: () => ({ code: 'INTERNAL_ERROR', message: 'down' }),
  toApiError: (e: unknown) => e,
}))
vi.mock('./AppStoreCatalog', () => ({
  AppStoreCatalog: ({ modules }: { modules: { id: string }[] }) => <p>{modules.map((m) => m.id).join(',')}</p>,
}))

import AppStorePage from './page'

describe('/appstore page', () => {
  beforeEach(() => {
    registry.map = new Map([['/appstore', { descriptor: { entity: 'modules' } }]])
  })

  it('renders the heading only when the module registry is unavailable', async () => {
    registry.map = new Map()
    list.fn = async () => [{ id: 'crm' }]
    render(await AppStorePage())
    expect(screen.getByRole('heading', { name: 'Appstore' })).toBeInTheDocument()
    expect(screen.queryByText('crm')).not.toBeInTheDocument()
  })

  it('lists the modules into the catalog', async () => {
    let asked = ''
    list.fn = async (entity) => {
      asked = entity
      return [{ id: 'crm' }, { id: 'sale' }]
    }
    render(await AppStorePage())
    expect(requireAuth).toHaveBeenCalledWith('/appstore')
    expect(asked).toBe('modules')
    expect(screen.getByText('crm,sale')).toBeInTheDocument()
  })

  it('shows the error instead of the catalog when the list fails', async () => {
    list.fn = async () => {
      throw new Error('down')
    }
    render(await AppStorePage())
    expect(screen.getByText('INTERNAL_ERROR')).toBeInTheDocument()
  })
})
