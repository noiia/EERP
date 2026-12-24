import { describe, expect, it } from 'vitest'
import { aliasMsgid, completeHome, searchHome } from './home-search'
import type { HomeSearchEntry } from './home-search'

const identity = (s: string) => s

const entries: HomeSearchEntry[] = [
  { id: 'module:crm', kind: 'module', label: 'Crm', moduleName: 'crm', moduleLabel: 'Crm', href: '/crm/contacts' },
  { id: 'module:sale', kind: 'module', label: 'Sale', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/quotes' },
  { id: 'page:sale:taxes', kind: 'page', label: 'Taxes', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/taxes' },
  { id: 'page:sale:dashboard', kind: 'page', label: 'Dashboard', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/dashboard' },
  { id: 'page:crm:dashboard', kind: 'page', label: 'Dashboard', moduleName: 'crm', moduleLabel: 'Crm', href: '/crm/dashboard' },
]

const ids = (results: HomeSearchEntry[]) => results.map((entry) => entry.id)

describe('searchHome', () => {
  it('matches accents and case insensitively', () => {
    const withEcole: HomeSearchEntry[] = [
      ...entries,
      { id: 'page:ecole:home', kind: 'page', label: 'École', moduleName: 'ecole', moduleLabel: 'École', href: '/ecole/home' },
    ]
    expect(ids(searchHome('ecole', withEcole, identity))).toContain('page:ecole:home')
    expect(ids(searchHome('CRM', entries, identity))).toContain('module:crm')
  })

  it('requires every token to match', () => {
    expect(ids(searchHome('sale taxes', entries, identity))).toEqual(['page:sale:taxes'])
    expect(ids(searchHome('sale dashboard', entries, identity))).toEqual([
      'page:sale:dashboard',
    ])
    const bothDashboards = searchHome('dashboard', entries, identity)
    expect(ids(bothDashboards)).toHaveLength(2)
    expect(ids(bothDashboards)).not.toContain('page:sale:taxes')
  })

  it('returns modules before pages, even when a page scores better', () => {
    const retail: HomeSearchEntry[] = [
      { id: 'module:retail', kind: 'module', label: 'Retail', moduleName: 'retail', moduleLabel: 'Retail', href: '/retail' },
      { id: 'page:retail:apples', kind: 'page', label: 'Apples', moduleName: 'retail', moduleLabel: 'Retail', href: '/retail/apples' },
    ]
    // Module "Retail" only contains "a" (score 2); page "Apples" starts with it (score 0).
    expect(ids(searchHome('a', retail, identity))).toEqual(['module:retail', 'page:retail:apples'])

    const byA = searchHome('a', entries, identity)
    expect(byA[0]?.id).toBe('module:sale')
    expect(byA.findIndex((entry) => entry.kind === 'page')).toBeGreaterThan(0)
    expect(ids(byA)).toEqual([
      'module:sale',
      'page:sale:dashboard',
      'page:crm:dashboard',
      'page:sale:taxes',
    ])
  })

  it('includes pages matching only through their application label (score 3)', () => {
    const found = searchHome('sale', entries, identity)
    expect(ids(found)).toContain('page:sale:taxes')
    expect(ids(found)).not.toContain('page:crm:dashboard')
    expect(ids(found)).toEqual(['module:sale', 'page:sale:dashboard', 'page:sale:taxes'])
  })

  it('orders by score: label start, word start, contains, application only', () => {
    const taxEntries: HomeSearchEntry[] = [
      { id: 'page:taxes', kind: 'page', label: 'Taxes', moduleName: 'tax', moduleLabel: 'Tax', href: '/tax/taxes' },
      { id: 'page:taxation', kind: 'page', label: 'My Taxation', moduleName: 'tax', moduleLabel: 'Tax', href: '/tax/taxation' },
      { id: 'page:retax', kind: 'page', label: 'Retax', moduleName: 'tax', moduleLabel: 'Tax', href: '/tax/retax' },
      { id: 'page:dashboard', kind: 'page', label: 'Dashboard', moduleName: 'tax', moduleLabel: 'Tax Office', href: '/tax/dashboard' },
    ]
    expect(ids(searchHome('tax', taxEntries, identity))).toEqual([
      'page:taxes',
      'page:taxation',
      'page:retax',
      'page:dashboard',
    ])
  })

  it('ranks a word-start match ahead of a contains-only match', () => {
    const wordEntries: HomeSearchEntry[] = [
      { id: 'page:retax', kind: 'page', label: 'Retax', moduleName: 'tax', moduleLabel: 'Tax', href: '/tax/retax' },
      { id: 'page:my-taxes', kind: 'page', label: 'My Taxes', moduleName: 'tax', moduleLabel: 'Tax', href: '/tax/my-taxes' },
    ]
    expect(ids(searchHome('tax', wordEntries, identity))).toEqual(['page:my-taxes', 'page:retax'])
  })

  it('caps results at 6 modules and 8 pages', () => {
    const manyModules: HomeSearchEntry[] = Array.from({ length: 8 }, (_, i) => ({
      id: `module:m${i}`,
      kind: 'module' as const,
      label: `Alpha${i}`,
      moduleName: `m${i}`,
      moduleLabel: `Alpha${i}`,
      href: `/m${i}`,
    }))
    const twoPages: HomeSearchEntry[] = [
      { id: 'page:p0', kind: 'page', label: 'PageA', moduleName: 'm0', moduleLabel: 'Alpha0', href: '/m0/a' },
      { id: 'page:p1', kind: 'page', label: 'PageB', moduleName: 'm0', moduleLabel: 'Alpha0', href: '/m0/b' },
    ]
    const result = searchHome('a', [...manyModules, ...twoPages], identity)
    expect(result).toHaveLength(8)
    expect(result.filter((entry) => entry.kind === 'module')).toHaveLength(6)
    expect(result.filter((entry) => entry.kind === 'page')).toHaveLength(2)
    expect(result.slice(0, 6).every((entry) => entry.kind === 'module')).toBe(true)

    const tenPages: HomeSearchEntry[] = Array.from({ length: 10 }, (_, i) => ({
      id: `page:p${i}`,
      kind: 'page' as const,
      label: `Page${i}`,
      moduleName: 'm0',
      moduleLabel: 'Alpha0',
      href: `/m0/p${i}`,
    }))
    expect(searchHome('a', tenPages, identity)).toHaveLength(8)
  })

  it('returns [] for empty or whitespace-only queries', () => {
    expect(searchHome('', entries, identity)).toEqual([])
    expect(searchHome('   ', entries, identity)).toEqual([])
    expect(searchHome(' \t\n ', entries, identity)).toEqual([])
  })

  it('matches and orders by translated labels', () => {
    // Page labels are translated too, inverting their raw order: raw
    // Dashboard < Taxes, but translated Alpha (Taxes) < Zebra (Dashboard).
    const translations: Record<string, string> = {
      Crm: 'Gestion des contacts',
      Sale: 'Ventes',
      Dashboard: 'Zebra',
      Taxes: 'Alpha',
    }
    const t = (s: string) => translations[s] ?? s
    expect(ids(searchHome('ventes', entries, t))).toEqual([
      'module:sale',
      'page:sale:taxes',
      'page:sale:dashboard',
    ])
    expect(ids(searchHome('alpha', entries, t))).toEqual(['page:sale:taxes'])
    expect(ids(searchHome('zebra', entries, t))).toEqual([
      'page:sale:dashboard',
      'page:crm:dashboard',
    ])
    expect(searchHome('sale', entries, t)).toEqual([])
  })

  describe('settings', () => {
    const withSettings: HomeSearchEntry[] = [
      ...entries,
      { id: 'module:settings', kind: 'module', label: 'Settings', moduleName: 'settings', moduleLabel: 'Settings', href: '/settings' },
      { id: 'page:crm:settings', kind: 'page', label: 'Settings', moduleName: 'crm', moduleLabel: 'Crm', href: '/settings/apps/crm' },
      { id: 'setting:favicon', kind: 'setting', label: 'Favicon', moduleName: 'settings', moduleLabel: 'Global settings', href: '/settings/appearance' },
      { id: 'setting:account', kind: 'setting', label: 'Account', moduleName: 'settings', moduleLabel: 'Settings', href: '/settings/account', keywords: 'Your personal preferences, like the display language.' },
    ]

    it('finds a panel by its label and by the page it sits on, after modules and pages', () => {
      expect(ids(searchHome('favicon', withSettings, identity))).toEqual(['setting:favicon'])
      expect(ids(searchHome('global', withSettings, identity))).toEqual(['setting:favicon'])
      expect(ids(searchHome('dashboard', [...withSettings, { id: 'setting:dash', kind: 'setting', label: 'Dashboard look', moduleName: 'settings', moduleLabel: 'Settings', href: '/settings/x' }], identity))).toEqual([
        'page:sale:dashboard',
        'page:crm:dashboard',
        'setting:dash',
      ])
    })

    it('matches a setting by its keywords, translated', () => {
      expect(ids(searchHome('language', withSettings, identity))).toEqual(['setting:account'])
      const t = (s: string) => (s.startsWith('Your personal') ? 'Vos préférences, comme la langue' : s)
      expect(ids(searchHome('langue', withSettings, t))).toEqual(['setting:account'])
    })
  })

  describe('module scope ("module:")', () => {
    const scoped: HomeSearchEntry[] = [
      ...entries,
      { id: 'page:crm:settings', kind: 'page', label: 'Settings', moduleName: 'crm', moduleLabel: 'Crm', href: '/settings/apps/crm' },
      { id: 'module:settings', kind: 'module', label: 'Settings', moduleName: 'settings', moduleLabel: 'Settings', href: '/settings' },
      { id: 'setting:favicon', kind: 'setting', label: 'Favicon', moduleName: 'settings', moduleLabel: 'Global settings', href: '/settings/appearance' },
    ]

    it('lists only the module content, without the module itself', () => {
      expect(ids(searchHome('sale:', scoped, identity))).toEqual(['page:sale:dashboard', 'page:sale:taxes'])
      expect(ids(searchHome('sale: tax', scoped, identity))).toEqual(['page:sale:taxes'])
      expect(ids(searchHome('crm:dash', scoped, identity))).toEqual(['page:crm:dashboard'])
    })

    it('ignores the module label inside the scope', () => {
      expect(searchHome('sale: sale', scoped, identity)).toEqual([])
    })

    it('resolves the scope by translated label, technical name or a prefix, accents and case ignored', () => {
      const t = (s: string) => (s === 'Sale' ? 'Ventes' : s)
      expect(ids(searchHome('VENTES: tax', scoped, t))).toEqual(['page:sale:taxes'])
      expect(ids(searchHome('sale: tax', scoped, t))).toEqual(['page:sale:taxes'])
      expect(ids(searchHome('vén: tax', scoped, t))).toEqual(['page:sale:taxes'])
    })

    it('settings: covers every settings entry, app settings included', () => {
      expect(ids(searchHome('settings:', scoped, identity))).toEqual(['page:crm:settings', 'setting:favicon'])
    })

    it('searches the whole query when no module matches the prefix', () => {
      const withColon: HomeSearchEntry[] = [
        ...entries,
        { id: 'page:sale:ratio', kind: 'page', label: 'Ratio 1:2', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/ratio' },
      ]
      expect(ids(searchHome('ratio 1:2', withColon, identity))).toEqual(['page:sale:ratio'])
      expect(searchHome(':', entries, identity)).toEqual([])
    })
  })

  describe('completeHome', () => {
    const [crm, , taxes] = entries
    const t = (s: string) => (s === 'Taxes' ? 'Taxes FR' : s === 'Crm' ? 'Contacts' : s)

    it('completes an application into its scope, by translated label', () => {
      expect(completeHome('cr', crm, entries, t)).toBe('Contacts: ')
    })

    it('completes a page to its translated label, keeping the scope typed', () => {
      expect(completeHome('ta', taxes, entries, t)).toBe('Taxes FR')
      expect(completeHome('sale:ta', taxes, entries, t)).toBe('sale: Taxes FR')
      expect(completeHome('nope: ta', taxes, entries, t)).toBe('Taxes FR')
    })
  })
})

describe('searchHome across languages and aliases', () => {
  const fr: Record<string, string> = { Taxes: 'Taxes', Dashboard: 'Tableau de bord', [aliasMsgid('Taxes')]: 'TVA, impôt' }
  const de: Record<string, string> = { Dashboard: 'Übersicht' }
  const french = (s: string) => fr[s] ?? s
  const german = (s: string) => de[s] ?? s

  it("finds an entry by an enabled language's alias, accents ignored", () => {
    expect(ids(searchHome('tva', entries, french))).toEqual(['page:sale:taxes'])
    expect(ids(searchHome('impot', entries, identity, [french]))).toEqual(['page:sale:taxes'])
  })

  it('finds an entry by its label in another enabled language or in English', () => {
    expect(ids(searchHome('ubersicht', entries, french, [identity, german]))).toHaveLength(2)
    expect(ids(searchHome('dashboard', entries, french, [identity]))).toHaveLength(2)
    expect(searchHome('ubersicht', entries, french, [identity])).toEqual([])
  })

  it('never matches the alias msgid itself', () => {
    expect(searchHome('search', entries, identity, [identity])).toEqual([])
  })
})
