import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import Menu, { menuIconColor } from './Menu'
import { CATEGORICAL_LIGHT } from '@eerp/core-front'
import type { IconDefinition, MenuModule } from '@eerp/core-front'
import type { HomeSearchEntry } from './home-search'

const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

const handshake = {
  prefix: 'fas',
  iconName: 'handshake',
  icon: [512, 512, [], '', 'M0 0h512v512H0z'],
} as IconDefinition

const searchEntries: HomeSearchEntry[] = [
  {
    id: 'module:crm',
    kind: 'module',
    label: 'Crm',
    moduleName: 'crm',
    moduleLabel: 'Crm',
    href: '/crm/contacts',
  },
  {
    id: 'module:sale',
    kind: 'module',
    label: 'Sale',
    moduleName: 'sale',
    moduleLabel: 'Sale',
    href: '/sale',
  },
  {
    id: 'page:crm:/crm/dashboard',
    kind: 'page',
    label: 'Dashboard',
    moduleName: 'crm',
    moduleLabel: 'Crm',
    href: '/crm/dashboard',
  },
  {
    id: 'page:sale:/sale/taxes',
    kind: 'page',
    label: 'Taxes',
    moduleName: 'sale',
    moduleLabel: 'Sale',
    href: '/sale/taxes',
  },
]

const descriptor = { entity: 'x', viewType: 'tree', fields: [] }
const menu = [
  { name: 'crm', routes: [{ path: '/crm', descriptor }] },
  { name: 'stock_manager', routes: [{ path: '/stock', descriptor }] },
] as unknown as MenuModule[]

describe('Menu', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    push.mockReset()
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    errorSpy.mockRestore()
  })

  it('renders one tile per module plus the built-in Settings tile, each linking to its first route', () => {
    render(<Menu menu={menu} />)
    expect(screen.getByRole('link', { name: /crm/i })).toHaveAttribute('href', '/app/crm')
    expect(screen.getByRole('link', { name: /stock manager/i })).toHaveAttribute(
      'href',
      '/app/stock',
    )
    expect(screen.getByRole('link', { name: /settings/i })).toHaveAttribute('href', '/app/settings')
  })

  it('appends the first route\'s navQuery to the tile link', () => {
    const withQuery = [{ name: 'crm', routes: [{ path: '/crm', descriptor: { ...descriptor, navQuery: '?filter[active]=true' } }] }] as unknown as MenuModule[]
    render(<Menu menu={withQuery} />)
    expect(screen.getByRole('link', { name: /crm/i })).toHaveAttribute('href', '/app/crm?filter[active]=true')
  })

  it('renders with stable keys — no React key warning (the key sits on the mapped tile, not an inner child)', () => {
    render(<Menu menu={menu} />)
    const keyWarnings = errorSpy.mock.calls.filter((args: unknown[]) =>
      args.some((a: unknown) => typeof a === 'string' && a.includes('unique "key" prop')),
    )
    expect(keyWarnings).toHaveLength(0)
  })

  it('renders flat 56px links with a 20px icon, 12px gap and a 200px desktop minimum', () => {
    render(<Menu menu={menu} icons={{ crm: handshake }} />)
    const crmLink = screen.getByRole('link', { name: /crm/i })
    expect(getComputedStyle(crmLink).minHeight).toBe('56px')
    expect(getComputedStyle(crmLink).gap).toBe('12px')
    expect(getComputedStyle(crmLink).display).toBe('flex')
    const iconBox = crmLink.querySelector('[aria-hidden]')!
    expect(getComputedStyle(iconBox).fontSize).toBe('20px')
    const grid = crmLink.parentElement!.parentElement!
    expect(getComputedStyle(grid).gridTemplateColumns).toContain('200px')
    expect(getComputedStyle(grid).gap).toBe('8px')
    // Flat, not a raised card: no resting shadow.
    expect(getComputedStyle(crmLink).boxShadow).toContain('none')
  })

  it('gives every tile exactly one label, always inside the tile', () => {
    render(<Menu menu={menu} />)
    // 2 modules + Settings = 3 tiles; each contributes exactly one label —
    // no below-tile duplicate: even the compact 75px phone tier holds
    // icon/monogram + label together, just sized down to fit.
    expect(screen.getAllByText('Stock Manager')).toHaveLength(1)
  })

  it('module tiles with no icon get a monogram so the compact tile is never blank', () => {
    render(<Menu menu={menu} />)
    const crmLink = screen.getByRole('link', { name: /crm/i })
    expect(crmLink).toHaveTextContent(/^C/)
  })

  it('a module whose menu_icon the server resolved renders it instead of the monogram', () => {
    const menuWithIcon = [
      { name: 'crm', routes: [{ path: '/crm', descriptor }], icon: 'handshake' },
    ] as unknown as MenuModule[]
    render(<Menu menu={menuWithIcon} icons={{ crm: handshake }} />)
    const crmLink = screen.getByRole('link', { name: /crm/i })
    expect(crmLink.querySelector('svg')).toBeInTheDocument()
    expect(crmLink).not.toHaveTextContent(/^C\s/)
  })

  it('a menu_icon the server could not resolve falls back to the monogram instead of rendering nothing', () => {
    const menuWithBadIcon = [
      { name: 'crm', routes: [{ path: '/crm', descriptor }], icon: 'not-a-real-icon' },
    ] as unknown as MenuModule[]
    render(<Menu menu={menuWithBadIcon} />)
    const crmLink = screen.getByRole('link', { name: /crm/i })
    expect(crmLink.querySelector('svg')).not.toBeInTheDocument()
    expect(crmLink).toHaveTextContent(/^C/)
  })

  it('menuIconColor: a valid menu_color wins, anything else falls back to a stable palette color', () => {
    expect(menuIconColor('crm', '#123456', CATEGORICAL_LIGHT)).toBe('#123456')
    const fallback = menuIconColor('crm', undefined, CATEGORICAL_LIGHT)
    expect(CATEGORICAL_LIGHT).toContain(fallback)
    expect(menuIconColor('crm', undefined, CATEGORICAL_LIGHT)).toBe(fallback)
    expect(menuIconColor('crm', 'red', CATEGORICAL_LIGHT)).toBe(fallback)
    expect(menuIconColor('crm', '#abc', CATEGORICAL_LIGHT)).toBe(fallback)
  })

  it('draws the icon and the monogram in the module color', () => {
    const colored = [
      { name: 'crm', routes: [{ path: '/crm', descriptor }], icon: 'handshake', color: '#123456' },
      { name: 'stock', routes: [{ path: '/stock', descriptor }], color: '#654321' },
    ] as unknown as MenuModule[]
    render(<Menu menu={colored} icons={{ crm: handshake }} />)
    const svg = screen.getByRole('link', { name: /crm/i }).querySelector('svg')!
    expect(getComputedStyle(svg).color).toBe('rgb(18, 52, 86)')
    const monogram = screen.getByRole('link', { name: /stock/i }).querySelector('[aria-hidden]')!
    expect(getComputedStyle(monogram).color).toBe('rgb(101, 67, 33)')
  })

  it('prefers displayName over the titleized name when set', () => {
    const menuWithDisplayName = [
      {
        name: 'propertymanagement',
        routes: [{ path: '/pm', descriptor }],
        displayName: 'Real Estate',
      },
    ] as unknown as MenuModule[]
    render(<Menu menu={menuWithDisplayName} />)
    expect(screen.getByRole('link', { name: /real estate/i })).toBeInTheDocument()
    expect(screen.queryByText('Propertymanagement')).not.toBeInTheDocument()
  })

  it('shows the empty-state message when no applications are installed (Settings still listed)', () => {
    render(<Menu menu={[]} />)
    expect(screen.getByText('No applications are available for your account.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /settings/i })).toHaveAttribute('href', '/app/settings')
  })

  const openSearch = (key: string) => fireEvent.keyDown(document.body, { key })

  it('shows no search bar until the user types, then opens it seeded with the key', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    expect(screen.queryByLabelText(/search applications, pages and settings/i)).not.toBeInTheDocument()
    openSearch('c')
    expect(screen.getByLabelText(/search applications, pages and settings/i)).toHaveValue('c')
  })

  it('ignores modifier shortcuts and keys typed into a field', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true })
    fireEvent.keyDown(document.body, { key: 'Shift' })
    const field = document.createElement('input')
    document.body.appendChild(field)
    fireEvent.keyDown(field, { key: 'c' })
    field.remove()
    expect(screen.queryByLabelText(/search applications, pages and settings/i)).not.toBeInTheDocument()
  })

  it('typing a query lists applications before pages, with the application as a page secondary label', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    openSearch('c')
    const input = screen.getByLabelText(/search applications, pages and settings/i)
    fireEvent.change(input, { target: { value: 'crm' } })
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(options[0]).toHaveTextContent('Crm')
    expect(options[0]).not.toHaveTextContent('Dashboard')
    expect(options[1]).toHaveTextContent('Dashboard')
    expect(options[1]).toHaveTextContent('Crm')
    expect(screen.getByText('Applications')).toBeInTheDocument()
    expect(screen.getByText('Pages')).toBeInTheDocument()
  })

  it('choosing a page navigates once to its erpPath and closes the pop-up', async () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    openSearch('t')
    fireEvent.change(screen.getByLabelText(/search applications, pages and settings/i), { target: { value: 'taxes' } })
    fireEvent.click(screen.getByRole('option', { name: /taxes/i }))
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith('/app/sale/taxes')
    await waitFor(() =>
      expect(screen.queryByLabelText(/search applications, pages and settings/i)).not.toBeInTheDocument(),
    )
  })

  it('Escape closes the pop-up', async () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    openSearch('c')
    fireEvent.keyDown(screen.getByLabelText(/search applications, pages and settings/i), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByLabelText(/search applications, pages and settings/i)).not.toBeInTheDocument(),
    )
  })

  it('typing opens nothing without searchEntries', () => {
    render(<Menu menu={menu} />)
    openSearch('c')
    expect(screen.queryByLabelText(/search applications, pages and settings/i)).not.toBeInTheDocument()
  })

  it('typing opens nothing while reordering', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reorder' }))
    openSearch('c')
    expect(screen.queryByLabelText(/search applications, pages and settings/i)).not.toBeInTheDocument()
  })

  it('lists settings under their own group with the page they sit on', () => {
    const withSetting: HomeSearchEntry[] = [
      ...searchEntries,
      { id: 'setting:favicon', kind: 'setting', label: 'Favicon', moduleName: 'settings', moduleLabel: 'Global settings', href: '/settings/appearance' },
    ]
    render(<Menu menu={menu} searchEntries={withSetting} />)
    openSearch('f')
    fireEvent.change(screen.getByLabelText(/search applications, pages and settings/i), { target: { value: 'favicon' } })
    const [option] = screen.getAllByRole('option')
    expect(option).toHaveTextContent('Favicon')
    expect(option).toHaveTextContent('Global settings')
    expect(screen.getByText('Settings', { selector: '.MuiAutocomplete-groupLabel' })).toBeInTheDocument()
  })

  it('Tab completes the box from the highlighted result', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    openSearch('t')
    const input = screen.getByLabelText(/search applications, pages and settings/i)
    fireEvent.change(input, { target: { value: 'tax' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input).toHaveValue('Taxes')
    expect(push).not.toHaveBeenCalled()
  })

  it('Tab on an application scopes the search into it', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    openSearch('c')
    const input = screen.getByLabelText(/search applications, pages and settings/i)
    fireEvent.change(input, { target: { value: 'crm' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input).toHaveValue('Crm: ')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('Dashboard')])
  })

  it('Tab completes from the row picked with the arrow keys', () => {
    render(<Menu menu={menu} searchEntries={searchEntries} />)
    openSearch('d')
    const input = screen.getByLabelText(/search applications, pages and settings/i)
    fireEvent.change(input, { target: { value: 'crm' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input).toHaveValue('Dashboard')
  })
})
