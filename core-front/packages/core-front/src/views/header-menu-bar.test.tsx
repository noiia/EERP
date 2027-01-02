import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppHeaderMenuBar, HeaderMenuButton } from './header-menu-bar'
import type { HeaderMenu } from './header-menu-registry'
import { useSessionStore, type Identity } from './session-store'

const pushMock = vi.fn()
const pathnameMock = vi.fn<() => string>(() => '/')
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => pathnameMock(),
}))

// Defaults to a wide, non-collapsing container — RTL's own cleanup can
// trigger a stray re-render after a test's `afterEach` already ran, and a
// mock reset to `undefined` would crash that render's destructure.
const useContainerWidthMock = vi.fn(() => ({
  width: 1000,
  containerRef: { current: null },
  mounted: true,
}))
vi.mock('./use-container-width', () => ({
  useContainerWidth: () => useContainerWidthMock(),
}))

function setIdentity(permissions: string[]) {
  const identity: Identity = { userId: 'u1', tenantId: 't1', roles: [], permissions }
  useSessionStore.getState().setIdentity(identity)
}

afterEach(() => {
  pushMock.mockClear()
  pathnameMock.mockReturnValue('/')
  useContainerWidthMock.mockClear()
  useSessionStore.getState().clear()
})

const productsMenu: HeaderMenu = {
  name: '/sale/products',
  label: 'Products',
  entries: [{ kind: 'line', label: 'Products', path: '/sale/products' }],
}

const configurationMenu: HeaderMenu = {
  name: 'configuration',
  label: 'Configuration',
  entries: [
    { kind: 'line', label: 'Settings', path: '/settings/apps/sale' },
    {
      kind: 'group',
      label: 'Finance',
      children: [
        { kind: 'line', label: 'Taxes', path: '/sale/taxes' },
        {
          kind: 'line',
          label: 'Currencies',
          path: '/sale/currencies',
          permission: 'currency:currency:read',
        },
      ],
    },
  ],
}

const longFrenchMenus: HeaderMenu[] = [
  {
    name: 'factures',
    label: 'Gestion des factures fournisseurs très longues',
    entries: [
      { kind: 'line', label: 'Factures fournisseurs en attente de validation', path: '/facturation/factures' },
      { kind: 'line', label: 'Factures clients émises ce mois-ci', path: '/facturation/factures-clients' },
      {
        kind: 'line',
        label: 'Rapprochements bancaires réservés aux comptables',
        path: '/facturation/rapprochements',
        permission: 'facturation:rapprochement:read',
      },
    ],
  },
  {
    name: 'clients',
    label: 'Fiches clients et historique des paiements anciens',
    entries: [{ kind: 'line', label: 'Fiches clients', path: '/facturation/clients' }],
  },
]

describe('HeaderMenuButton', () => {
  it('navigates directly on click for a single-line menu — no dropdown for a list of one', () => {
    setIdentity([])
    render(<HeaderMenuButton menu={productsMenu} />)
    const button = screen.getByRole('button', { name: 'Products' })
    expect(button).not.toHaveAttribute('aria-haspopup')
    fireEvent.click(button)
    expect(pushMock).toHaveBeenCalledWith('/app/sale/products')
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
  })

  it('opens its dropdown on click and navigates on a line click, for a multi-entry menu', () => {
    setIdentity([])
    render(<HeaderMenuButton menu={configurationMenu} />)
    fireEvent.click(screen.getByRole('button', { name: 'Configuration' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }))
    expect(pushMock).toHaveBeenCalledWith('/app/settings/apps/sale')
  })

  it('renders a group as a labeled cluster of its own lines', () => {
    setIdentity([])
    render(<HeaderMenuButton menu={configurationMenu} />)
    fireEvent.click(screen.getByRole('button', { name: 'Configuration' }))
    expect(screen.getByText('Finance')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Taxes' })).toBeInTheDocument()
  })

  it('hides a permission-gated line the caller cannot use', () => {
    setIdentity([])
    render(<HeaderMenuButton menu={configurationMenu} />)
    fireEvent.click(screen.getByRole('button', { name: 'Configuration' }))
    expect(screen.queryByRole('menuitem', { name: 'Currencies' })).not.toBeInTheDocument()
  })

  it('shows a permission-gated line once the caller has it', () => {
    setIdentity(['currency:currency:read'])
    render(<HeaderMenuButton menu={configurationMenu} />)
    fireEvent.click(screen.getByRole('button', { name: 'Configuration' }))
    expect(screen.getByRole('menuitem', { name: 'Currencies' })).toBeInTheDocument()
  })

  it('renders nothing once every entry is permission-denied', () => {
    setIdentity([])
    const { container } = render(
      <HeaderMenuButton
        menu={{
          name: 'x',
          label: 'X',
          entries: [{ kind: 'line', label: 'X', path: '/x', permission: 'x:x:read' }],
        }}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('marks the current destination with a selected fill and aria-current', () => {
    setIdentity([])
    pathnameMock.mockReturnValue('/app/sale/products')
    const button = render(<HeaderMenuButton menu={productsMenu} />).container.querySelector('button')!
    expect(button).toHaveAttribute('aria-current', 'page')
    expect(button).toHaveStyle({ backgroundColor: 'rgba(0, 0, 0, 0.08)' })
  })

  it('does not mark a menu current when another destination is active', () => {
    setIdentity([])
    pathnameMock.mockReturnValue('/app/sale/other')
    render(<HeaderMenuButton menu={productsMenu} />)
    expect(screen.getByRole('button', { name: 'Products' })).not.toHaveAttribute('aria-current')
  })

  it('marks the current line in a dropdown with a selected fill and aria-current', () => {
    setIdentity([])
    pathnameMock.mockReturnValue('/app/sale/taxes')
    render(<HeaderMenuButton menu={configurationMenu} />)
    fireEvent.click(screen.getByRole('button', { name: 'Configuration' }))
    const taxes = screen.getByRole('menuitem', { name: 'Taxes' })
    expect(taxes).toHaveAttribute('aria-current', 'page')
    expect(taxes).toHaveClass('Mui-selected')
    expect(screen.getByRole('menuitem', { name: 'Settings' })).not.toHaveAttribute('aria-current')
  })
})

describe('AppHeaderMenuBar', () => {
  it('renders one button per menu, side by side, when everything fits', () => {
    setIdentity([])
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    render(<AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />)
    expect(screen.getByRole('button', { name: 'Products' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Configuration' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'App menus' })).not.toBeInTheDocument()
  })

  it('renders nothing once every menu is permission-denied', () => {
    setIdentity([])
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container } = render(
      <AppHeaderMenuBar
        menus={[
          {
            name: 'x',
            label: 'X',
            entries: [{ kind: 'line', label: 'X', path: '/x', permission: 'x:x:read' }],
          },
        ]}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  // Forces the collapsed (icon + drill-down Menu) rendering — see the probe/
  // scrollWidth comment inside the test below for why this needs a rerender.
  function collapse(container: HTMLElement) {
    const probe = container.querySelector('[data-testid="header-menu-probe"]') as HTMLElement
    Object.defineProperty(probe, 'scrollWidth', { value: 2000, configurable: true })
    useContainerWidthMock.mockReturnValue({
      width: 500,
      containerRef: { current: null },
      mounted: true,
    })
  }

  it('collapses to a single icon once the row does not fit', async () => {
    setIdentity([])
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container, rerender } = render(
      <AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />,
    )

    // Force the probe wider than the (new, smaller) measured container so
    // the next layout-effect run detects overflow — jsdom reports 0 for both
    // scrollWidth and the measured width by default, so this simulates a
    // narrow top bar without a real ResizeObserver.
    collapse(container)
    rerender(<AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />)

    await screen.findByRole('button', { name: 'App menus' })
    expect(screen.queryByRole('button', { name: 'Products' })).not.toBeInTheDocument()
  })

  it('picking a lonely-line menu from the overview navigates directly — no one-item drilldown', async () => {
    setIdentity([])
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container, rerender } = render(
      <AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />,
    )
    collapse(container)
    rerender(<AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />)

    fireEvent.click(await screen.findByRole('button', { name: 'App menus' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Products' }))

    expect(pushMock).toHaveBeenCalledWith('/app/sale/products')
    // The menu closed straight to navigation — no lingering "Back" line from
    // a drilldown that was never entered.
    expect(screen.queryByRole('menuitem', { name: 'Back' })).not.toBeInTheDocument()
  })

  it('picking a multi-entry menu from the overview drills into its own entries, with a Back line to return', async () => {
    setIdentity([])
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container, rerender } = render(
      <AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />,
    )
    collapse(container)
    rerender(<AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />)

    fireEvent.click(await screen.findByRole('button', { name: 'App menus' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Configuration' }))

    // Drilldown: Configuration's own entries render, with a Back line above
    // them — the overview's "Products"/"Configuration" titles are gone,
    // replaced entirely (one Menu, swapped content), not a second panel.
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument())
    expect(screen.getByRole('menuitem', { name: 'Back' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Products' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }))
    expect(pushMock).toHaveBeenCalledWith('/app/settings/apps/sale')
  })

  it('the Back line returns to the overview without navigating', async () => {
    setIdentity([])
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container, rerender } = render(
      <AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />,
    )
    collapse(container)
    rerender(<AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />)

    fireEvent.click(await screen.findByRole('button', { name: 'App menus' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Configuration' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Back' }))

    expect(await screen.findByRole('menuitem', { name: 'Products' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Configuration' })).toBeInTheDocument()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('pins long French labels with restricted permissions in the collapsed drilldown: gated line absent, current marked, Back returns', async () => {
    setIdentity([])
    pathnameMock.mockReturnValue('/app/facturation/factures')
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container, rerender } = render(<AppHeaderMenuBar menus={longFrenchMenus} />)
    collapse(container)
    rerender(<AppHeaderMenuBar menus={longFrenchMenus} />)

    fireEvent.click(await screen.findByRole('button', { name: 'App menus' }))
    const factures = await screen.findByRole('menuitem', { name: 'Gestion des factures fournisseurs très longues' })
    expect(factures).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('menuitem', { name: 'Fiches clients et historique des paiements anciens' })).not.toHaveAttribute('aria-current')

    fireEvent.click(factures)
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'Factures fournisseurs en attente de validation' })).toBeInTheDocument(),
    )
    expect(screen.getByRole('menuitem', { name: 'Factures fournisseurs en attente de validation' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('menuitem', { name: /rapprochements bancaires/i })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Back' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Back' }))
    expect(await screen.findByRole('menuitem', { name: 'Fiches clients et historique des paiements anciens' })).toBeInTheDocument()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('marks the collapsed overview entry of the current destination', async () => {
    setIdentity([])
    pathnameMock.mockReturnValue('/app/settings/apps/sale')
    useContainerWidthMock.mockReturnValue({
      width: 1000,
      containerRef: { current: null },
      mounted: true,
    })
    const { container, rerender } = render(
      <AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />,
    )
    collapse(container)
    rerender(<AppHeaderMenuBar menus={[productsMenu, configurationMenu]} />)

    fireEvent.click(await screen.findByRole('button', { name: 'App menus' }))
    expect(await screen.findByRole('menuitem', { name: 'Configuration' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(screen.getByRole('menuitem', { name: 'Products' })).not.toHaveAttribute('aria-current')
  })
})
