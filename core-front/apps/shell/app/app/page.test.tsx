import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { MenuModule } from '@eerp/core-front'
import type { ModuleHeaderMenus } from '@eerp/core-front/server'
import { buildHomeSearchIndex } from './home-search-index'
const setMyMenuOrder = vi.fn()
vi.mock('@/lib/preferences', () => ({ setMyMenuOrder: (o: string[]) => setMyMenuOrder(o) }))

import Menu, { orderTiles } from './Menu'

// HomePage itself is an async, auth-gated Server Component (redirects anon users to
// /login and reads the registry/session). Its rendering surface is the pure <Menu>
// component, which is what we unit-test here; the redirect path is covered by the
// requireAuth guard (lib/session) and the catch-all route's own tests.

const descriptor = {
  entity: 'crm',
  viewType: 'tree' as const,
  fields: [{ name: 'name', label: 'Name', type: 'text' as const }],
}

const menu: MenuModule[] = [
  {
    name: 'crm',
    routes: [{ path: '/crm/contacts', descriptor, permission: 'crm:contacts:read' }],
  },
]

describe('Menu', () => {
  it('renders one tile per installed application, linking to its first view', () => {
    render(<Menu menu={menu} />)

    // The application is "crm" — one tile labeled by the app, linking to its first route.
    const app = screen.getByRole('link', { name: 'Crm' })
    expect(app).toHaveAttribute('href', '/app/crm/contacts')

    expect(screen.getByRole('link', { name: /settings/i })).toHaveAttribute('href', '/app/settings')
  })

  it('shows an empty-state message when no application is available', () => {
    render(<Menu menu={[]} />)
    expect(screen.getByText(/no applications are available/i)).toBeInTheDocument()
    // The Settings tile is always present; no application tiles are.
    expect(screen.queryByRole('link', { name: 'Crm' })).not.toBeInTheDocument()
  })
})

const two: MenuModule[] = [
  menu[0]!,
  { name: 'sale', routes: [{ path: '/sale/quotes', descriptor, permission: 'sale:quote:read' }] },
]
// The app each tile links to (its text also holds the monogram letter).
const tileNames = () => screen.getAllByRole('link').map((a) => a.getAttribute('href')!.split('/')[2])

describe('orderTiles', () => {
  const tiles = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  it('puts listed ids first, keeps unlisted ones after in their order, ignores unknown ids', () => {
    expect(orderTiles(tiles, ['c', 'gone', 'a']).map((t) => t.id)).toEqual(['c', 'a', 'b'])
    expect(orderTiles(tiles, []).map((t) => t.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('Menu order', () => {
  beforeEach(() => {
    setMyMenuOrder.mockReset().mockResolvedValue({ ok: true })
  })

  it('shows the tiles in the saved order, new apps last', () => {
    render(<Menu menu={two} order={['settings', 'crm']} />)
    expect(tileNames()).toEqual(['settings', 'crm', 'sale'])
  })

  it('saves the order after dropping a tile onto another', () => {
    render(<Menu menu={two} />)
    const [crm, , settings] = screen.getAllByRole('link').map((a) => a.closest('[draggable="true"]')!)
    fireEvent.dragStart(settings!)
    fireEvent.drop(crm!)
    expect(setMyMenuOrder).toHaveBeenCalledWith(['settings', 'crm', 'sale'])
    expect(tileNames()).toEqual(['settings', 'crm', 'sale'])
  })

  it('puts the order back and shows an error when the save fails', async () => {
    setMyMenuOrder.mockResolvedValue({ ok: false, message: 'Nope' })
    render(<Menu menu={two} />)
    const [crm, sale] = screen.getAllByRole('link').map((a) => a.closest('[draggable="true"]')!)
    fireEvent.dragStart(sale!)
    fireEvent.drop(crm!)
    expect(await screen.findByText('Nope')).toBeInTheDocument()
    expect(tileNames()).toEqual(['crm', 'sale', 'settings'])
  })

  it('reorders with the up and down buttons of the Reorder mode', () => {
    render(<Menu menu={two} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reorder' }))
    const list = screen.getByRole('list')
    fireEvent.click(within(list).getAllByRole('button', { name: 'Move up' })[1]!)
    expect(setMyMenuOrder).toHaveBeenCalledWith(['sale', 'crm', 'settings'])
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Sale', 'Crm', 'Settings'])
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(tileNames()).toEqual(['sale', 'crm', 'settings'])
  })

  it('keeps every quick move when earlier saves finish later', async () => {
    const pending: Array<() => void> = []
    setMyMenuOrder.mockImplementation(() => new Promise((r) => pending.push(() => r({ ok: true }))))
    render(<Menu menu={two} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reorder' }))
    const items = () => within(screen.getByRole('list')).getAllByRole('listitem').map((li) => li.textContent)
    fireEvent.click(within(screen.getByRole('list')).getAllByRole('button', { name: 'Move up' })[2]!)
    fireEvent.click(within(screen.getByRole('list')).getAllByRole('button', { name: 'Move up' })[1]!)
    expect(items()).toEqual(['Settings', 'Crm', 'Sale'])
    await act(async () => pending.shift()!())
    expect(items()).toEqual(['Settings', 'Crm', 'Sale'])
    await act(async () => pending.shift()!())
    expect(items()).toEqual(['Settings', 'Crm', 'Sale'])
  })

  it('offers Reset order only for a saved order, and resets to module order', async () => {
    const { unmount } = render(<Menu menu={two} />)
    expect(screen.queryByRole('button', { name: 'Reset order' })).not.toBeInTheDocument()
    unmount()
    render(<Menu menu={two} order={['sale']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset order' }))
    expect(setMyMenuOrder).toHaveBeenCalledWith([])
    await waitFor(() => expect(tileNames()).toEqual(['crm', 'sale', 'settings']))
    expect(screen.queryByRole('button', { name: 'Reset order' })).not.toBeInTheDocument()
  })
})

const searchMenu = [
  { name: 'crm', displayName: 'CRM', routes: [{ path: '/crm/contacts', descriptor }] },
  { name: 'sale', routes: [{ path: '/sale/quotes', descriptor, navQuery: undefined }] },
] as unknown as MenuModule[]

const searchHeaderMenus = [
  {
    module: 'crm',
    menus: [
      {
        name: '/crm/contacts',
        label: 'Contacts',
        entries: [
          { kind: 'line', label: 'Contacts', path: '/crm/contacts' },
          { kind: 'line', label: 'Secret', path: '/crm/secret', permission: 'crm:secret:read' },
          { kind: 'line', label: 'One contact', path: '/crm/contacts/:id' },
          {
            kind: 'group',
            label: 'More',
            children: [
              { kind: 'line', label: 'Reports', path: '/crm/reports' },
              { kind: 'line', label: 'Hidden report', path: '/crm/hidden', permission: 'crm:hidden:read' },
            ],
          },
        ],
      },
    ],
  },
  {
    module: 'stock',
    menus: [{ name: 'x', label: 'X', entries: [{ kind: 'line', label: 'Stock', path: '/stock' }] }],
  },
] as unknown as ModuleHeaderMenus[]

describe('buildHomeSearchIndex', () => {
  it('emits a module entry per module plus the Settings entry', () => {
    const entries = buildHomeSearchIndex(searchMenu, searchHeaderMenus, ['crm:contacts:read'])

    const crm = entries.find((entry) => entry.id === 'module:crm')
    expect(crm).toMatchObject({
      kind: 'module',
      label: 'CRM',
      moduleName: 'crm',
      moduleLabel: 'CRM',
      href: '/crm/contacts',
    })
    const sale = entries.find((entry) => entry.id === 'module:sale')
    expect(sale).toMatchObject({
      kind: 'module',
      label: 'Sale',
      moduleName: 'sale',
      moduleLabel: 'Sale',
      href: '/sale/quotes',
    })
    expect(entries.find((entry) => entry.id === 'module:settings')).toMatchObject({
      kind: 'module',
      label: 'Settings',
      moduleName: 'settings',
      moduleLabel: 'Settings',
      href: '/settings',
    })
  })

  it('omits header menus for modules absent from the menu', () => {
    const entries = buildHomeSearchIndex(searchMenu, searchHeaderMenus, ['crm:contacts:read'])
    expect(entries.some((entry) => entry.moduleName === 'stock')).toBe(false)
    expect(entries.map((entry) => entry.label)).not.toContain('Stock')
  })

  it('drops permission-gated page lines while group siblings survive', () => {
    const entries = buildHomeSearchIndex(searchMenu, searchHeaderMenus, ['crm:contacts:read'])
    expect(entries.map((entry) => entry.label)).not.toContain('Secret')
    expect(entries.map((entry) => entry.label)).not.toContain('Hidden report')
    expect(entries.find((entry) => entry.label === 'Reports')).toMatchObject({
      kind: 'page',
      moduleName: 'crm',
      moduleLabel: 'CRM',
      href: '/crm/reports',
    })
  })

  it('drops parameterised paths', () => {
    const entries = buildHomeSearchIndex(searchMenu, searchHeaderMenus, ['crm:contacts:read'])
    expect(entries.map((entry) => entry.label)).not.toContain('One contact')
    expect(entries.some((entry) => entry.href.includes(':'))).toBe(false)
  })

  it('does not offer a page twice when its href duplicates a module href', () => {
    const entries = buildHomeSearchIndex(searchMenu, searchHeaderMenus, ['crm:contacts:read'])
    const duplicates = entries.filter((entry) => entry.href === '/crm/contacts')
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]).toMatchObject({ kind: 'module', id: 'module:crm' })
  })

  it('emits a page only once when two page lines share the same path', () => {
    const dupHeaderMenus = [
      {
        module: 'crm',
        menus: [
          {
            name: '/crm/dup',
            label: 'Dup',
            entries: [
              { kind: 'line', label: 'First Dup', path: '/crm/dup' },
              { kind: 'line', label: 'Second Dup', path: '/crm/dup' },
            ],
          },
        ],
      },
    ] as unknown as ModuleHeaderMenus[]
    const entries = buildHomeSearchIndex(searchMenu, dupHeaderMenus, ['crm:contacts:read'])
    const duplicates = entries.filter((entry) => entry.href === '/crm/dup')
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]).toMatchObject({ kind: 'page', label: 'First Dup', id: 'page:crm:/crm/dup' })
    expect(entries.map((entry) => entry.label)).not.toContain('Second Dup')
  })

  it('does not offer a page whose path duplicates the Settings href', () => {
    const settingsHeaderMenus = [
      {
        module: 'crm',
        menus: [
          {
            name: '/settings',
            label: 'Settings page',
            entries: [{ kind: 'line', label: 'Settings Page', path: '/settings' }],
          },
        ],
      },
    ] as unknown as ModuleHeaderMenus[]
    const entries = buildHomeSearchIndex(searchMenu, settingsHeaderMenus, ['crm:contacts:read'])
    const duplicates = entries.filter((entry) => entry.href === '/settings')
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]).toMatchObject({ kind: 'module', id: 'module:settings', label: 'Settings' })
    expect(entries.map((entry) => entry.label)).not.toContain('Settings Page')
  })

  it('skips a module with no routes instead of throwing', () => {
    const routeLessMenu = [
      { name: 'empty', displayName: 'Empty', routes: [] },
    ] as unknown as MenuModule[]
    expect(() => buildHomeSearchIndex(routeLessMenu, [], [])).not.toThrow()
    const entries = buildHomeSearchIndex(routeLessMenu, [], [])
    expect(entries.find((entry) => entry.id === 'module:empty')).toBeUndefined()
    const modules = entries.filter((entry) => entry.kind === 'module')
    expect(modules).toHaveLength(1)
    expect(modules[0]).toMatchObject({ kind: 'module', id: 'module:settings', href: '/settings' })
    // The settings catalog follows, whatever the menu holds.
    expect(entries.some((entry) => entry.kind === 'setting' && entry.label === 'Favicon')).toBe(true)
  })

  it('appends a first-route navQuery to the module href', () => {
    const navQueryMenu = [
      {
        name: 'sale',
        routes: [
          { path: '/sale/quotes', descriptor: { ...descriptor, navQuery: '?filter[active]=true' } },
        ],
      },
    ] as unknown as MenuModule[]
    const entries = buildHomeSearchIndex(navQueryMenu, [], [])
    expect(entries.find((entry) => entry.id === 'module:sale')).toMatchObject({
      href: '/sale/quotes?filter[active]=true',
    })
  })
})
