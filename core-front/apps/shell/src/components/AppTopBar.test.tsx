import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  moduleRegistry,
  useBreadcrumbStore,
  useRecordLabelStore,
  useSessionStore,
  type Identity,
  type ModuleHeaderMenus,
} from '@eerp/core-front'

// Real module registration (idempotent by name — see ModuleRegistry.register)
// so the breadcrumb's "Configuration (<display name>)" collapse has a real
// displayName to resolve, exactly as the generated discovery manifest would
// register it from module.json's own display_name.
moduleRegistry.register({ name: 'crm', routes: [] }, { displayName: 'CRM' })

const pathnameMock = vi.fn<() => string>()
const searchMock = vi.fn(() => new URLSearchParams())
const pushMock = vi.fn()
const refreshMock = vi.fn()
vi.mock('next/navigation', () => ({
  usePathname: () => pathnameMock(),
  useRouter: () => ({ push: pushMock, refresh: refreshMock, prefetch: () => {} }),
  useSearchParams: () => searchMock(),
}))

const setActiveCompanyMock = vi.fn()
vi.mock('@/lib/company', () => ({
  setActiveCompany: (companyId: string) => setActiveCompanyMock(companyId),
}))

import { AppTopBar } from './AppTopBar'

const identity: Identity = { userId: 'ada', tenantId: 't1', roles: [], permissions: [] }

const crmHeaderMenus: ModuleHeaderMenus[] = [
  {
    module: 'crm',
    menus: [
      {
        name: '/crm/dashboard',
        label: 'Dashboard',
        entries: [{ kind: 'line', label: 'Dashboard', path: '/crm/dashboard' }],
      },
      {
        name: '/crm/list',
        label: 'List',
        entries: [{ kind: 'line', label: 'List', path: '/crm/list' }],
      },
      {
        name: 'configuration',
        label: 'Configuration',
        entries: [{ kind: 'line', label: 'Settings', path: '/settings/apps/crm' }],
      },
    ],
  },
]

// Long French labels, one permission-gated line the default identity lacks.
const longFrenchHeaderMenus: ModuleHeaderMenus[] = [
  {
    module: 'facturation',
    menus: [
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
    ],
  },
]

beforeEach(() => {
  searchMock.mockReturnValue(new URLSearchParams())
  pushMock.mockReset()
  refreshMock.mockReset()
  setActiveCompanyMock.mockReset()
  setActiveCompanyMock.mockResolvedValue({ ok: true })
  useSessionStore.getState().setIdentity(identity)
  useRecordLabelStore.setState({ id: null, label: null })
  useBreadcrumbStore.setState({ trail: [] })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 })),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('AppTopBar', () => {
  it('shows the current page rooted at the menu, on a fresh (first) visit', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} />)

    expect(screen.getByRole('link', { name: /menu/i })).toHaveAttribute('href', '/app')
    // The current (only, on a first visit) crumb is plain text, not a link.
    expect(screen.queryByRole('link', { name: 'Contacts' })).not.toBeInTheDocument()
    expect(screen.getByText('Contacts')).toBeInTheDocument()
  })

  it('gives the current crumb stronger weight and a selected fill, unlike its ancestors', () => {
    pathnameMock.mockReturnValue('/app/crm/list')
    const { rerender } = render(<AppTopBar identity={identity} />)
    pathnameMock.mockReturnValue('/app/crm/contacts')
    rerender(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    const current = breadcrumb.getByText('Contacts')
    expect(current).toHaveStyle({ fontWeight: '700', backgroundColor: 'rgba(0, 0, 0, 0.08)' })
    expect(breadcrumb.getByRole('link', { name: 'Crm - List' })).not.toHaveStyle({
      fontWeight: '700',
    })
  })

  it('marks the root Menu crumb as current on /app, like the last trail crumb', () => {
    pathnameMock.mockReturnValue('/app')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    const root = breadcrumb.getByText('Menu')
    expect(root).toHaveAttribute('aria-current', 'page')
    expect(root).toHaveStyle({ fontWeight: '700', backgroundColor: 'rgba(0, 0, 0, 0.08)' })
    expect(breadcrumb.queryByRole('link', { name: 'Menu' })).not.toBeInTheDocument()
  })

  it('keeps long French menus with restricted permissions: bell and company reachable, unauthorized destination absent, previous path kept', () => {
    pathnameMock.mockReturnValue('/app/facturation/accueil')
    const { rerender } = render(
      <AppTopBar identity={identity} headerMenus={longFrenchHeaderMenus} activeCompany={acme} companies={[acme]} />,
    )
    pathnameMock.mockReturnValue('/app/facturation/factures')
    rerender(
      <AppTopBar identity={identity} headerMenus={longFrenchHeaderMenus} activeCompany={acme} companies={[acme]} />,
    )
    expect(screen.getByRole('button', { name: 'Gestion des factures fournisseurs très longues' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fiches clients et historique des paiements anciens' })).toBeInTheDocument()
    const bell = screen.getByRole('button', { name: 'Notifications' })
    const company = screen.getByRole('button', { name: /acme corp/i })
    const nav = screen.getByRole('navigation', { name: /module pages/i })
    expect(nav.compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bell.nextElementSibling).toBe(company)
    // Previous path remains a reachable ancestor crumb.
    expect(within(screen.getByRole('navigation', { name: 'breadcrumb' })).getByRole('link', { name: 'Accueil' })).toHaveAttribute('href', '/app/facturation/accueil')
    // The gated line is absent from the dropdown; the permitted line is present.
    fireEvent.click(screen.getByRole('button', { name: 'Gestion des factures fournisseurs très longues' }))
    expect(screen.getByRole('menuitem', { name: 'Factures fournisseurs en attente de validation' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /rapprochements bancaires/i })).not.toBeInTheDocument()
  })

  it('renders a surface bar at 48 px with an equal flow spacer and the page inset per breakpoint', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    const { container } = render(<AppTopBar identity={identity} />)
    const appBar = container.querySelector('.MuiAppBar-root') as HTMLElement
    expect(appBar).toHaveStyle({ backgroundColor: 'rgb(255, 255, 255)', boxShadow: 'none' })
    const toolbars = [...container.querySelectorAll('.MuiToolbar-root')] as HTMLElement[]
    expect(toolbars).toHaveLength(2)
    for (const toolbar of toolbars) {
      expect(toolbar).toHaveStyle({ height: '48px', minHeight: '48px' })
    }
    // The responsive px rules (12 below 600, 16 from 600, 24 from 1200)
    // live in @media blocks jsdom does not apply at its 1024 px viewport,
    // so read them from the emitted CSS, as page.test.tsx does.
    const paddingLefts = new Set<string>()
    const collect = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) collect(rule.cssRules)
        else if (
          rule instanceof CSSStyleRule &&
          toolbars.some((t) => [...t.classList].some((c) => rule.selectorText.includes(c))) &&
          rule.style.paddingLeft
        ) {
          paddingLefts.add(rule.style.paddingLeft)
        }
      }
    }
    for (const sheet of document.styleSheets) collect(sheet.cssRules)
    expect(paddingLefts).toEqual(new Set(['12px', '16px', '24px']))
  })

  it('keeps the notification bell after the module menus and before the company switcher', () => {
    pathnameMock.mockReturnValue('/app/crm/list')
    render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} activeCompany={acme} companies={[acme]} />)
    const nav = screen.getByRole('navigation', { name: /module pages/i })
    const bell = screen.getByRole('button', { name: 'Notifications' })
    expect(nav.compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bell.nextElementSibling).toBe(screen.getByRole('button', { name: /acme corp/i }))
  })

  it("shows the record's real name on a form route once record-label-store reports it, instead of the raw id", () => {
    pathnameMock.mockReturnValue('/app/crm/contacts/3fa85f64-5717-4562-b3fc-2c963f66afa6')
    useRecordLabelStore.getState().setLabel('3fa85f64-5717-4562-b3fc-2c963f66afa6', 'Ada Lovelace')
    render(<AppTopBar identity={identity} />)

    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument()
    expect(screen.queryByText('3fa85f64-5717-4562-b3fc-2c963f66afa6')).not.toBeInTheDocument()
  })

  it('falls back to the titleized (garbled) id segment when record-label-store has no matching entry yet', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts/3fa85f64-5717-4562-b3fc-2c963f66afa6')
    render(<AppTopBar identity={identity} />)

    // The exact bug being fixed: with no record-label-store entry, the raw uuid
    // segment gets run through the crumb titleizer and comes out garbled.
    expect(screen.getByText('3fa85f64 5717 4562 B3fc 2c963f66afa6')).toBeInTheDocument()
  })

  it('ignores a stale record-label-store entry left over from a different record', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts/new-record-id')
    useRecordLabelStore.getState().setLabel('some-other-id', 'Stale Name')
    render(<AppTopBar identity={identity} />)

    expect(screen.queryByText('Stale Name')).not.toBeInTheDocument()
    expect(screen.getByText('New Record Id')).toBeInTheDocument()
  })

  it('a form reached directly (e.g. clicking a row in an unrelated record\'s embedded relation grid) shows only its own crumb — no "List" ancestor for a page never visited', () => {
    pathnameMock.mockReturnValue('/app/crm/42')
    render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)

    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    // The user never visited "/crm/list" in this session, so it must not
    // appear at all — not as a link, not as text.
    expect(breadcrumb.queryByText('Crm - List')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('List', { exact: false })).not.toBeInTheDocument()
    expect(breadcrumb.queryByRole('link', { name: 'Crm' })).not.toBeInTheDocument()
    expect(breadcrumb.getByText('42')).toBeInTheDocument()
  })

  it('a form reached BY WAY of its list keeps the list\'s own crumb — because the user actually visited it, not because it\'s inferred from the URL', () => {
    pathnameMock.mockReturnValue('/app/crm/list')
    const { rerender } = render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)

    // Now the user clicks a row: navigates on to the record's own form.
    pathnameMock.mockReturnValue('/app/crm/42')
    rerender(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)

    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByRole('link', { name: 'Crm - List' })).toHaveAttribute('href', '/app/crm/list')
    expect(breadcrumb.getByText('42')).toBeInTheDocument()
  })

  it('a filtered list keeps its query in its crumb, so coming back from a record restores the filters', () => {
    pathnameMock.mockReturnValue('/app/crm/list')
    searchMock.mockReturnValue(new URLSearchParams('filter[project_id]=p1'))
    const { rerender } = render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)
    pathnameMock.mockReturnValue('/app/crm/42')
    searchMock.mockReturnValue(new URLSearchParams())
    rerender(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByRole('link', { name: 'Crm - List' })).toHaveAttribute('href', '/app/crm/list?filter%5Bproject_id%5D=p1')
  })

  it('being on a list page itself shows its own merged "<Entity> - List" crumb, not two separate crumbs', () => {
    pathnameMock.mockReturnValue('/app/crm/list')
    render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    // The trailing crumb is the plain-text current page — one merged crumb,
    // not a link, and not two separate "Crm"/"List" crumbs.
    expect(breadcrumb.queryByRole('link', { name: /crm|list/i })).not.toBeInTheDocument()
    expect(breadcrumb.getByText('Crm - List')).toBeInTheDocument()
  })

  it('nested shape: "/sale/quote/list" reads as "Quote - List" on a fresh visit — no "Sale" ancestor the user never passed through', () => {
    pathnameMock.mockReturnValue('/app/sale/quote/list')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.queryByRole('link', { name: 'Sale' })).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Sale')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Quote', { exact: true })).not.toBeInTheDocument()
    expect(breadcrumb.getByText('Quote - List')).toBeInTheDocument()
  })

  it('roots a Teams sub-page under "Teams" when the trail is empty', () => {
    useBreadcrumbStore.getState().reset()
    pathnameMock.mockReturnValue('/app/teams/t1/channels/c1')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByRole('link', { name: 'Teams' })).toHaveAttribute('href', '/app/teams')
  })

  it('the trail is exactly the sequence of pages actually visited — a deep jump straight to a nested form shows only that form, an earlier real visit is remembered', () => {
    pathnameMock.mockReturnValue('/app/sale/orders/quote/99')
    const { rerender } = render(<AppTopBar identity={identity} />)
    let breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.queryByText('Sale')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Orders')).not.toBeInTheDocument()
    expect(breadcrumb.getByText('99')).toBeInTheDocument()

    // A genuinely separate real visit still accumulates onto the trail.
    pathnameMock.mockReturnValue('/app/settings')
    rerender(<AppTopBar identity={identity} />)
    breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByRole('link', { name: '99' })).toHaveAttribute(
      'href',
      '/app/sale/orders/quote/99',
    )
    expect(breadcrumb.getByText('Settings')).toBeInTheDocument()
  })

  it('collapses older crumbs under a single "…" once more real visits accumulate than fit, leaving "… > parent > current"', () => {
    // Five genuinely separate real visits (not one deep URL) build a trail
    // long enough to exceed maxItems.
    pathnameMock.mockReturnValue('/app/crm')
    const { rerender } = render(<AppTopBar identity={identity} />)
    for (const page of ['/app/sale', '/app/settings', '/app/propertymanagement', '/app/appstore']) {
      pathnameMock.mockReturnValue(page)
      rerender(<AppTopBar identity={identity} />)
    }
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.queryByRole('link', { name: 'Menu' })).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Crm')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Sale')).not.toBeInTheDocument()
    expect(breadcrumb.getByRole('link', { name: 'Property Management' })).toHaveAttribute(
      'href',
      '/app/propertymanagement',
    )
    expect(breadcrumb.getByText('Appstore')).toBeInTheDocument()
  })

  describe('compact top bar (below layout.topBarCompactWidth)', () => {
    const realMatchMedia = window.matchMedia
    beforeEach(() => {
      // Simulate every media query matching (i.e. "compact") — AppTopBar only
      // ever queries the one topBarCompactWidth breakpoint, so a single stub
      // covers both the breadcrumb collapse and the company switcher below.
      window.matchMedia = ((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as typeof window.matchMedia
    })
    afterEach(() => {
      window.matchMedia = realMatchMedia
    })

    it('collapses to ONE bare trail-summary icon button — no separate home button, no text at all', () => {
      pathnameMock.mockReturnValue('/app/crm/contacts')
      render(<AppTopBar identity={identity} />)

      expect(screen.getByRole('button', { name: /breadcrumb trail/i })).toBeInTheDocument()
      // No dedicated home/Menu button beside it — the trail Menu's own first
      // line (asserted below) is still the way home.
      expect(screen.queryByRole('link', { name: /menu/i })).not.toBeInTheDocument()
      expect(screen.queryByText('Crm')).not.toBeInTheDocument()
      // The current-page title is gone too — replaced by the bare trail icon.
      expect(screen.queryByText('Contacts')).not.toBeInTheDocument()
    })

    it('never collapses the bare root — nothing to summarize on the menu page itself', () => {
      pathnameMock.mockReturnValue('/app')
      render(<AppTopBar identity={identity} />)

      expect(screen.queryByRole('button', { name: /breadcrumb trail/i })).not.toBeInTheDocument()
      expect(screen.getByText('Menu')).toBeInTheDocument()
    })

    it('clicking the summary button lists every VISITED page as a VERTICAL menu, current page non-clickable', () => {
      pathnameMock.mockReturnValue('/app/crm')
      const { rerender } = render(<AppTopBar identity={identity} />)
      pathnameMock.mockReturnValue('/app/crm/contacts')
      rerender(<AppTopBar identity={identity} />)
      fireEvent.click(screen.getByRole('button', { name: /breadcrumb trail/i }))

      expect(screen.getByRole('menuitem', { name: 'Menu' })).toHaveAttribute('href', '/app')
      expect(screen.getByRole('menuitem', { name: 'Crm' })).toHaveAttribute('href', '/app/crm')
      const current = screen.getByRole('menuitem', { name: 'Contacts' })
      expect(current).not.toHaveAttribute('href')
    })

    it('grows the building icon by 3px per side on a phone', () => {
      pathnameMock.mockReturnValue('/app/crm/contacts')
      render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)
      expect(screen.getByTestId('company-building-icon')).toHaveStyle({ fontSize: '20px' })
    })

    it('compacts breadcrumb and company below 768 independently of the 600 px phone switch', () => {
      // Only the 768 px topBarCompactWidth query matches; the 599.95 px
      // phone query does not, so the building icon stays at its wide size.
      window.matchMedia = ((query: string) => ({
        matches: query.includes('768'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as typeof window.matchMedia
      pathnameMock.mockReturnValue('/app/crm/contacts')
      render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)
      expect(screen.getByRole('button', { name: /breadcrumb trail/i })).toBeInTheDocument()
      expect(screen.queryByText('Acme Corp')).not.toBeInTheDocument()
      expect(screen.getByTestId('company-building-icon')).toHaveStyle({ fontSize: '14px' })
    })

    it('keeps bell and company reachable with long French labels at the 768 compact breakpoint, unauthorized destination absent', () => {
      window.matchMedia = ((query: string) => ({
        matches: query.includes('768'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as typeof window.matchMedia
      pathnameMock.mockReturnValue('/app/facturation/factures')
      render(
        <AppTopBar identity={identity} headerMenus={longFrenchHeaderMenus} activeCompany={acme} companies={[acme]} />,
      )
      expect(screen.getByRole('button', { name: 'Gestion des factures fournisseurs très longues' })).toBeInTheDocument()
      const bell = screen.getByRole('button', { name: 'Notifications' })
      const company = screen.getByRole('button', { name: /acme corp/i })
      expect(bell.nextElementSibling).toBe(company)
      expect(screen.queryByText('Acme Corp')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Gestion des factures fournisseurs très longues' }))
      expect(screen.getByRole('menuitem', { name: 'Factures fournisseurs en attente de validation' })).toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: /rapprochements bancaires/i })).not.toBeInTheDocument()
    })

    it('drops the company-name text, keeping the building icon accessible via aria-label', () => {
      pathnameMock.mockReturnValue('/app/crm/contacts')
      render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)

      // Still findable by its accessible name (explicit aria-label, not the
      // now-absent visible text) — same query the wide-layout test above uses.
      expect(screen.getByRole('button', { name: /acme corp/i })).toBeInTheDocument()
      expect(screen.queryByText('Acme Corp')).not.toBeInTheDocument()
    })
  })

  it('remembers the prior app when navigating into an unrelated section, appending rather than replacing', () => {
    pathnameMock.mockReturnValue('/app/sale')
    const { rerender } = render(<AppTopBar identity={identity} />)

    // Jump to Settings — an unrelated section, not a child of /sale.
    pathnameMock.mockReturnValue('/app/settings')
    rerender(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    // The prior "Sale" crumb is still there (now clickable), with the new
    // "Settings" page appended as the current (non-link) crumb.
    expect(breadcrumb.getByRole('link', { name: 'Sale' })).toHaveAttribute('href', '/app/sale')
    expect(breadcrumb.getByText('Settings')).toBeInTheDocument()
    expect(breadcrumb.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
  })

  it('clicking an earlier crumb truncates the forward history instead of leaving it dangling', () => {
    pathnameMock.mockReturnValue('/app/sale')
    const { rerender } = render(<AppTopBar identity={identity} />)

    pathnameMock.mockReturnValue('/app/settings')
    rerender(<AppTopBar identity={identity} />)

    // Simulate following the "Sale" crumb back — the pathname returns to a
    // page already in the trail, so it should truncate rather than append.
    pathnameMock.mockReturnValue('/app/sale')
    rerender(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.queryByText('Settings')).not.toBeInTheDocument()
    expect(breadcrumb.getByText('Sale')).toBeInTheDocument()
  })

  it('collapses "/settings/apps/:module" to one "Configuration (<display name>)" crumb instead of the full Settings > Apps > Crm path', () => {
    pathnameMock.mockReturnValue('/app/settings/apps/crm')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))

    expect(breadcrumb.getByText('Configuration (CRM)')).toBeInTheDocument()
    expect(breadcrumb.queryByText('Settings')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Apps')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Crm')).not.toBeInTheDocument()
  })

  it('falls back to a titleized module slug in the collapsed Configuration crumb when the module has no registered display name', () => {
    pathnameMock.mockReturnValue('/app/settings/apps/unregisteredmod')
    render(<AppTopBar identity={identity} />)
    expect(
      within(screen.getByRole('navigation', { name: 'breadcrumb' })).getByText(
        'Configuration (Unregisteredmod)',
      ),
    ).toBeInTheDocument()
  })

  it("keeps a record's resolved display name once the user navigates away from its form, instead of falling back to the raw id", () => {
    pathnameMock.mockReturnValue('/app/crm/42')
    useRecordLabelStore.getState().setLabel('42', 'Widget Co')
    const { rerender } = render(<AppTopBar identity={identity} />)

    pathnameMock.mockReturnValue('/app/settings')
    rerender(<AppTopBar identity={identity} />)

    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByRole('link', { name: 'Widget Co' })).toHaveAttribute('href', '/app/crm/42')
    expect(breadcrumb.queryByText('42')).not.toBeInTheDocument()
  })

  it('labels the /settings/appearance crumb "Global settings", not the titleized "Appearance" slug', () => {
    pathnameMock.mockReturnValue('/app/settings/appearance')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByText('Global settings')).toBeInTheDocument()
    expect(breadcrumb.queryByText('Appearance')).not.toBeInTheDocument()
  })

  it('labels the /propertymanagement crumb "Property Management - List", not the titleized "Propertymanagement" slug', () => {
    pathnameMock.mockReturnValue('/app/propertymanagement/list')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByText('Property Management - List')).toBeInTheDocument()
    expect(breadcrumb.queryByText('Propertymanagement', { exact: false })).not.toBeInTheDocument()
  })

  it('never shows the "page-formats" segment itself (no page of its own — the list is embedded in Global settings)', () => {
    // Cold/direct load: no "page-formats" text, and no "Global settings"
    // ancestor either, since this render never actually visited it.
    pathnameMock.mockReturnValue('/app/settings/appearance/page-formats/42')
    render(<AppTopBar identity={identity} />)
    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.queryByText('Page Formats')).not.toBeInTheDocument()
    expect(breadcrumb.queryByText(/page.?formats/i)).not.toBeInTheDocument()
    expect(breadcrumb.queryByText('Global settings')).not.toBeInTheDocument()
    expect(breadcrumb.getByText('42')).toBeInTheDocument()
  })

  it('shows "Global settings" as an ancestor for a page-format record when the user actually visited it first (the only real way to get there)', () => {
    pathnameMock.mockReturnValue('/app/settings/appearance')
    const { rerender } = render(<AppTopBar identity={identity} />)
    // A page-format row embedded there opens its own record form.
    pathnameMock.mockReturnValue('/app/settings/appearance/page-formats/42')
    rerender(<AppTopBar identity={identity} />)

    const breadcrumb = within(screen.getByRole('navigation', { name: 'breadcrumb' }))
    expect(breadcrumb.getByRole('link', { name: 'Global settings' })).toHaveAttribute(
      'href',
      '/app/settings/appearance',
    )
    expect(breadcrumb.getByText('42')).toBeInTheDocument()
  })

  it('shows the current module header menus next to the breadcrumb, each navigable', () => {
    pathnameMock.mockReturnValue('/app/crm/list')
    render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)

    expect(screen.getByRole('button', { name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'List' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Configuration' })).toBeInTheDocument()

    // A single-line menu (Dashboard/List here) navigates straight from the
    // button — no dropdown for a list of exactly one item.
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(pushMock).toHaveBeenCalledWith('/app/crm/list')
  })

  const acme = { id: 'co-1', name: 'Acme Corp' }
  const globex = { id: 'co-2', name: 'Globex' }

  it('shows the active company name as a button, not a plain link', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)
    expect(screen.getByRole('button', { name: /acme corp/i })).toBeInTheDocument()
  })

  it('puts the notification bell just left of the company switcher', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)
    const bell = screen.getByRole('button', { name: 'Notifications' })
    const company = screen.getByRole('button', { name: /acme corp/i })
    const crumbs = screen.getByRole('navigation', { name: 'breadcrumb' })
    // After the breadcrumbs (the right-hand side of the bar), right before the switcher.
    expect(crumbs.compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bell.nextElementSibling).toBe(company)
  })

  it('keeps the same wide gap between the company switcher and the account menu, building 14px', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)
    expect(screen.getByRole('button', { name: /acme corp/i })).toHaveStyle({ marginRight: '24px' })
    expect(screen.getByTestId('company-building-icon')).toHaveStyle({ fontSize: '14px' })
  })

  it('gives the company switcher a 44 px touch target inside the 48 px bar', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme]} />)
    expect(screen.getByRole('button', { name: /acme corp/i })).toHaveStyle({
      minWidth: '44px',
      minHeight: '44px',
    })
  })

  it('renders no company switcher when the active company is unknown', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} />)
    expect(screen.queryByRole('button', { name: /acme corp/i })).not.toBeInTheDocument()
  })

  it('opens a menu listing every company, with a link to manage them', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme, globex]} />)
    fireEvent.click(screen.getByRole('button', { name: /acme corp/i }))

    expect(screen.getByRole('menuitem', { name: 'Acme Corp' })).toHaveClass('Mui-selected')
    expect(screen.getByRole('menuitem', { name: 'Globex' })).not.toHaveClass('Mui-selected')
    const manage = screen.getByRole('menuitem', { name: /manage companies/i })
    expect(manage).toHaveAttribute('href', '/app/settings/company')
  })

  it('switching to a different company calls setActiveCompany and refreshes', async () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme, globex]} />)
    fireEvent.click(screen.getByRole('button', { name: /acme corp/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Globex' }))

    await waitFor(() => expect(setActiveCompanyMock).toHaveBeenCalledWith('co-2'))
    await waitFor(() => expect(refreshMock).toHaveBeenCalled())
  })

  it('clicking the already-active company is a no-op', async () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} activeCompany={acme} companies={[acme, globex]} />)
    fireEvent.click(screen.getByRole('button', { name: /acme corp/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Acme Corp' }))

    expect(setActiveCompanyMock).not.toHaveBeenCalled()
  })

  it('shows no header menu buttons for a route outside the registered modules', () => {
    // The "module pages" nav landmark still renders (it doubles as the
    // Toolbar's flex-grow spacer, keeping CompanySwitcher/UserMenu pinned
    // right even off a module route) but stays empty — no header menus.
    pathnameMock.mockReturnValue('/app/settings')
    render(<AppTopBar identity={identity} headerMenus={crmHeaderMenus} />)
    const nav = screen.getByRole('navigation', { name: /module pages/i })
    expect(nav).toBeEmptyDOMElement()
  })

  it('is hidden without a session', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    const { container } = render(<AppTopBar identity={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is hidden on the login page', () => {
    pathnameMock.mockReturnValue('/app/login')
    const { container } = render(<AppTopBar identity={identity} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('logs out: revokes at the BFF, clears the session mirror, redirects to the ERP login', async () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} />)

    fireEvent.click(screen.getByRole('button', { name: /account menu/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /logout/i }))

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/app/login'))
    expect(fetch).toHaveBeenCalledWith('/api/v1/auth/logout', { method: 'POST' })
    expect(useSessionStore.getState().identity).toBeNull()
  })

  it('shows the caller\'s email after "Signed in as" — the closest thing to a display name this schema has', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} email="ada@example.test" />)
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }))
    expect(screen.getByText(/signed in as/i)).toHaveTextContent('Signed in as ada@example.test')
  })

  it('shows the caller photo when preferences say they have one', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} email="ada@example.test" hasAvatar />)
    expect(screen.getByRole('button', { name: /account menu/i }).querySelector('img')).toHaveAttribute(
      'src',
      `/api/avatars/${identity.userId}`,
    )
  })

  it('falls back to the raw user id when email has not resolved yet', () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} />)
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }))
    expect(screen.getByText(/signed in as/i)).toHaveTextContent(`Signed in as ${identity.userId}`)
  })

  it('picking "Busy" from the account menu PUTs the override and closes the menu', async () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} />)
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^busy$/i }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/v1/presence',
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ status: 'busy' }) }),
      ),
    )
    expect(screen.queryByRole('menuitem', { name: /^busy$/i })).not.toBeInTheDocument()
  })

  it('picking "Online" clears the override (sends an empty status)', async () => {
    pathnameMock.mockReturnValue('/app/crm/contacts')
    render(<AppTopBar identity={identity} />)
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^online$/i }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/v1/presence',
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ status: '' }) }),
      ),
    )
  })
})
