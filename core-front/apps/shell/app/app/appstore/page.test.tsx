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
const solidIconMock = vi.hoisted(() =>
  vi.fn((name: string | undefined) =>
    name === 'shield-halved'
      ? { prefix: 'fas', iconName: 'shield-halved', icon: [512, 512, [], 'f3ed', ''] }
      : undefined,
  ),
)
vi.mock('@eerp/core-front/server', () => ({
  createServerApiClient: () => ({ list: (entity: string) => list.fn(entity) }),
  moduleRegistry: { buildRegistry: () => registry.map },
  serializeError: () => ({ code: 'INTERNAL_ERROR', message: 'down' }),
  solidIcon: (name: string | undefined) => solidIconMock(name),
  toApiError: (e: unknown) => e,
}))
vi.mock('./AppStoreCatalog', () => ({
  AppStoreCatalog: ({
    modules,
  }: {
    modules: { id: string; icon?: { iconName?: string } | string }[]
  }) => (
    <p>
      {modules
        .map((m) => `${m.id}:${typeof m.icon === 'object' ? m.icon?.iconName : m.icon ?? ''}`)
        .join(',')}
    </p>
  ),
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

  it('lists the modules into the catalog and enriches menu_icon via solidIcon', async () => {
    let asked = ''
    list.fn = async (entity) => {
      asked = entity
      return [{ id: 'auth', menu_icon: 'shield-halved' }, { id: 'sale' }]
    }
    render(await AppStorePage())
    expect(requireAuth).toHaveBeenCalledWith('/appstore')
    expect(asked).toBe('modules')
    expect(screen.getByText('auth:shield-halved,sale:')).toBeInTheDocument()
  })

  it('keys AppStoreCatalog on a compact state digest instead of serialized icon SVG data', async () => {
    list.fn = async () => [
      {
        id: 'auth',
        active: true,
        menu_icon: 'shield-halved',
        active_dependents: [{ name: 'crm' }],
      },
      {
        id: 'sale',
        active: false,
        purge: { id: 'p1', purge_at: '2026-12-30T00:00:00Z' },
        inactive_dependencies: [{ name: 'contact' }, { name: 'product' }],
      },
    ]
    const tree = await AppStorePage()
    const stackChildren = (tree.props.children.props.children as unknown[]).filter(Boolean)
    const catalogEl = stackChildren[stackChildren.length - 1] as { key: string | null }
    expect(catalogEl.key).toBe('auth:true::1:0|sale:false:p1:0:2')
    expect(catalogEl.key).not.toContain('f3ed')
  })

  it('shows the error instead of the catalog when the list fails', async () => {
    list.fn = async () => {
      throw new Error('down')
    }
    render(await AppStorePage())
    expect(screen.getByText('INTERNAL_ERROR')).toBeInTheDocument()
  })
})
