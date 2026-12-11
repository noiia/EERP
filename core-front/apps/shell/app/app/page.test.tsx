import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { MenuModule } from '@eerp/core-front'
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
