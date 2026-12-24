import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ViewDescriptor } from '../views/descriptor'
import { headerMenuRegistry, registerHeaderMenu } from '../views/header-menu-registry'
import { DEFAULT_REPORT_NAME, type ReportDescriptor } from '../views/report-descriptor'
import { ModuleRegistry, type FrontModule } from './registry'

const formDescriptor: ViewDescriptor = {
  entity: 'crm',
  viewType: 'form',
  fields: [{ name: 'name', label: 'Name', type: 'text' }],
}
const treeDescriptor: ViewDescriptor = { ...formDescriptor, viewType: 'tree' }

const crm: FrontModule = {
  name: 'crm',
  routes: [
    { path: '/crm/contacts', descriptor: treeDescriptor, permission: 'crm:contacts:read' },
    { path: '/crm/contacts/:id', descriptor: formDescriptor, permission: 'crm:contacts:read' },
  ],
}

describe('ModuleRegistry', () => {
  it('flattens a module into guarded route configs, preserving order', () => {
    const registry = new ModuleRegistry()
    registry.register(crm)

    const map = registry.buildRegistry()
    expect([...map.keys()]).toEqual(['/crm/contacts', '/crm/contacts/:id'])

    const list = map.get('/crm/contacts')
    expect(list).toEqual({
      module: 'crm',
      descriptor: treeDescriptor,
      permission: 'crm:contacts:read',
    })
  })

  it('merges multiple modules in registration order', () => {
    const inventory: FrontModule = {
      name: 'inventory',
      routes: [{ path: '/inventory/items', descriptor: treeDescriptor }],
    }
    const registry = new ModuleRegistry()
    registry.register(crm).register(inventory)

    expect([...registry.buildRegistry().keys()]).toEqual([
      '/crm/contacts',
      '/crm/contacts/:id',
      '/inventory/items',
    ])
  })

  it('keeps permission undefined when a route declares none', () => {
    const registry = new ModuleRegistry()
    registry.register({ name: 'misc', routes: [{ path: '/misc', descriptor: formDescriptor }] })
    expect(registry.buildRegistry().get('/misc')?.permission).toBeUndefined()
  })

  it('is idempotent by module name — both manifests may evaluate during SSR', () => {
    const registry = new ModuleRegistry()
    registry.register(crm, { appMode: true })
    // The client manifest re-registering the same module is a no-op: routes are
    // not duplicated and the first registration's metadata (appMode) stands.
    registry.register(crm)
    expect([...registry.buildRegistry().keys()]).toEqual(['/crm/contacts', '/crm/contacts/:id'])
    expect(registry.menu()).toHaveLength(1)
  })

  it('resolves the first registered form descriptor for an entity', () => {
    const registry = new ModuleRegistry().register(crm)
    expect(registry.formDescriptorFor('crm')).toBe(formDescriptor)
    // Unknown entities (or entities with no form view) resolve to null — the
    // relation create wizard then falls back to its one-field labelField form.
    expect(registry.formDescriptorFor('tag')).toBeNull()
  })

  it("resolves an entity's formPath off its LIST view, not its form view", () => {
    // formDescriptor itself declares no formPath (same as every real module's
    // form view — see crm_views.ts) — only its list route does.
    const listWithPath: ViewDescriptor = { ...treeDescriptor, formPath: '/crm/:id' }
    const registry = new ModuleRegistry().register({
      name: 'crm',
      routes: [
        { path: '/crm/contacts', descriptor: listWithPath },
        { path: '/crm/contacts/:id', descriptor: formDescriptor },
      ],
    })
    expect(registry.formPathFor('crm')).toBe('/crm/:id')
    expect(registry.formPathFor('tag')).toBeNull()
  })

  it('resolves which module owns an entity, by displayName when registered with one', () => {
    const registry = new ModuleRegistry()
    registry.register(crm, { displayName: 'Customers' })
    registry.register({
      name: 'inventory',
      routes: [{ path: '/inventory/items', descriptor: { ...treeDescriptor, entity: 'item' } }],
    })
    expect(registry.moduleForEntity('crm')).toEqual({ name: 'crm', displayName: 'Customers' })
    expect(registry.moduleForEntity('item')).toEqual({ name: 'inventory', displayName: undefined })
    expect(registry.moduleForEntity('no-such-entity')).toBeNull()
  })

  it('rejects a descriptor whose widget the field type forbids, naming module and route', () => {
    const bad: FrontModule = {
      name: 'broken',
      routes: [
        {
          path: '/broken',
          descriptor: {
            ...formDescriptor,
            fields: [{ name: 'rating', label: 'Rating', type: 'text', widget: 'stars' }],
          },
        },
      ],
    }
    expect(() => new ModuleRegistry().register(bad)).toThrowError(
      /module "broken", route "\/broken": field "rating"/,
    )
  })
})

describe('ModuleRegistry reports', () => {
  const statement: ReportDescriptor = {
    name: 'crm.statement',
    entity: 'crm',
    permissions: ['crm:crm:read'],
    layout: [{ kind: 'field', name: 'name' }],
  }
  const names = (registry: ModuleRegistry) => [...registry.buildReportRegistry().keys()].sort()

  it('resolves a registered report by name, not by path', () => {
    const registry = new ModuleRegistry()
    registry.register({ ...crm, reports: [statement] })
    expect(registry.buildReportRegistry().get('crm.statement')).toMatchObject(statement)
  })

  it('always holds the built-in default report, abstract', () => {
    const registry = new ModuleRegistry().register(crm)
    expect(names(registry)).toEqual([DEFAULT_REPORT_NAME])
    expect(registry.buildReportRegistry().get(DEFAULT_REPORT_NAME)).toMatchObject({
      abstract: true,
      chrome: { header: true, footer: true },
    })
  })

  it('is idempotent by module name, same as routes', () => {
    const registry = new ModuleRegistry()
    registry.register({ ...crm, reports: [statement] })
    registry.register({ ...crm, reports: [statement] })
    expect(names(registry)).toEqual(['core.default', 'crm.statement'])
  })

  it('flattens inheritance: a report extending the default gets its header and footer', () => {
    const registry = new ModuleRegistry().register({ ...crm, reports: [{ ...statement, extends: DEFAULT_REPORT_NAME }] })
    const resolved = registry.buildReportRegistry().get('crm.statement')!
    expect(resolved.chrome).toEqual({ header: true, footer: true })
    expect(resolved.layout).toEqual(statement.layout)
    expect(resolved.extends).toBeUndefined()
  })

  it('a report may extend one that a later-registered module ships', () => {
    const base: ReportDescriptor = { name: 'tag.base', abstract: true, entity: '', permissions: [], layout: [], chrome: { header: true } }
    const registry = new ModuleRegistry()
    registry.register({ ...crm, reports: [{ ...statement, extends: 'tag.base' }] })
    registry.register({ name: 'tag', routes: [], reports: [base] })
    expect(registry.buildReportRegistry().get('crm.statement')?.chrome).toEqual({ header: true })
  })

  it('refuses to replace the built-in base, and an unknown parent fails the build', () => {
    expect(() =>
      new ModuleRegistry().register({ ...crm, reports: [{ ...statement, name: DEFAULT_REPORT_NAME }] }),
    ).toThrowError(/built-in base report/)
    const registry = new ModuleRegistry().register({ ...crm, reports: [{ ...statement, extends: 'nope' }] })
    expect(() => registry.buildReportRegistry()).toThrowError(/extends unknown report "nope"/)
  })

  it('rejects a report descriptor with an invalid node, naming module and report', () => {
    const bad: FrontModule = {
      ...crm,
      reports: [
        {
          name: 'crm.broken',
          entity: 'crm',
          permissions: [],
          layout: [{ kind: 'field', name: '' }],
        },
      ],
    }
    expect(() => new ModuleRegistry().register(bad)).toThrowError(
      /module "crm", report "crm.broken": a "field" node requires a name/,
    )
  })

  it('reportForEntity resolves the first printable report over that entity, null otherwise', () => {
    const registry = new ModuleRegistry()
    registry.register({ ...crm, reports: [statement] })
    expect(registry.reportForEntity('crm')).toMatchObject(statement)
    expect(registry.reportForEntity('tag')).toBeNull()
    expect(registry.reportForEntity('')).toBeNull() // the abstract default has no entity
  })
})

describe('ModuleRegistry.menu', () => {
  it('lists navigable routes per app-mode module, dropping :param routes', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true })
    const menu = registry.menu()

    expect(menu).toEqual([
      {
        name: 'crm',
        routes: [
          { path: '/crm/contacts', descriptor: treeDescriptor, permission: 'crm:contacts:read' },
        ],
      },
    ])
  })

  it('carries the color option through to the menu entry', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true, color: '#123456' })
    expect(registry.menu()[0].color).toBe('#123456')
  })

  it('carries the icon option through to the menu entry', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true, icon: 'handshake' })
    expect(registry.menu()[0].icon).toBe('handshake')
  })

  it('carries the displayName option through to the menu entry', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true, displayName: 'CRM' })
    expect(registry.menu()[0].displayName).toBe('CRM')
  })

  it('omits modules not registered as applications, keeping their routes reachable', () => {
    const registry = new ModuleRegistry().register(crm)
    expect(registry.menu()).toEqual([])
    // No tile, but the routes are still registered and navigable.
    expect(registry.buildRegistry().has('/crm/contacts')).toBe(true)
  })

  it('omits app-mode modules whose every route needs a :param', () => {
    const registry = new ModuleRegistry().register(
      {
        name: 'detail-only',
        routes: [{ path: '/thing/:id', descriptor: formDescriptor }],
      },
      { appMode: true },
    )
    expect(registry.menu()).toEqual([])
  })

  it('preserves module registration order', () => {
    const inventory: FrontModule = {
      name: 'inventory',
      routes: [{ path: '/inventory/items', descriptor: treeDescriptor }],
    }
    const registry = new ModuleRegistry()
      .register(crm, { appMode: true })
      .register(inventory, { appMode: true })
    expect(registry.menu().map((m) => m.name)).toEqual(['crm', 'inventory'])
  })

  it('callerPermissions: drops a route the caller lacks permission for', () => {
    const twoRoutes: FrontModule = {
      name: 'crm2',
      routes: [
        { path: '/crm2/contacts', descriptor: treeDescriptor, permission: 'crm2:contacts:read' },
        { path: '/crm2/leads', descriptor: treeDescriptor, permission: 'crm2:leads:read' },
      ],
    }
    const registry = new ModuleRegistry().register(twoRoutes, { appMode: true })
    const menu = registry.menu(['crm2:contacts:read'])
    expect(menu).toHaveLength(1)
    expect(menu[0].routes.map((r) => r.path)).toEqual(['/crm2/contacts'])
  })

  it('callerPermissions: drops the whole tile when every route is denied', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true })
    expect(registry.menu(['unrelated:module:read'])).toEqual([])
  })

  it('callerPermissions: keeps a route with no declared permission regardless', () => {
    const open: FrontModule = {
      name: 'open',
      routes: [{ path: '/open', descriptor: treeDescriptor }],
    }
    const registry = new ModuleRegistry().register(open, { appMode: true })
    expect(registry.menu(['unrelated:module:read'])).toHaveLength(1)
  })

  it('callerPermissions: a wildcard grant keeps every route', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true })
    expect(registry.menu(['*:*:*'])).toHaveLength(1)
  })

  it('omitting callerPermissions keeps every route, unfiltered', () => {
    const registry = new ModuleRegistry().register(crm, { appMode: true })
    expect(registry.menu()).toHaveLength(1)
  })
})

describe('ModuleRegistry.headerMenus', () => {
  afterEach(() => headerMenuRegistry.clear())

  const dashboardDescriptor: ViewDescriptor = { ...formDescriptor, viewType: 'dashboard' }
  const catalogDescriptor: ViewDescriptor = {
    ...formDescriptor,
    viewType: 'catalog',
    catalog: { title: 'name' },
  }
  const navModule: FrontModule = {
    name: 'crm',
    routes: [
      { path: '/crm/dashboard', descriptor: dashboardDescriptor, permission: 'crm:contacts:read' },
      { path: '/crm/list', descriptor: treeDescriptor, permission: 'crm:contacts:read' },
      { path: '/crm/:id', descriptor: formDescriptor, permission: 'crm:contacts:read' },
    ],
  }

  it('auto-generates one menu per tree/catalog/dashboard route, each a single self-pointing line, and always appends Configuration', () => {
    const menus = new ModuleRegistry().register(navModule).headerMenus()
    expect(menus).toEqual([
      {
        module: 'crm',
        menus: [
          {
            name: '/crm/dashboard',
            label: 'Dashboard',
            entries: [
              {
                kind: 'line',
                label: 'Dashboard',
                path: '/crm/dashboard',
                permission: 'crm:contacts:read',
              },
            ],
          },
          {
            name: '/crm/list',
            label: 'Crm',
            entries: [
              { kind: 'line', label: 'Crm', path: '/crm/list', permission: 'crm:contacts:read' },
            ],
          },
          {
            name: 'configuration',
            label: 'Configuration',
            entries: [{ kind: 'line', label: 'Settings', path: '/settings/apps/crm' }],
          },
        ],
      },
    ])
  })

  it('appends a route\'s navQuery to its menu line', () => {
    const menus = new ModuleRegistry()
      .register({ name: 'crm', routes: [{ path: '/crm/list', descriptor: { ...treeDescriptor, navQuery: '?filter[active]=true' } }] })
      .headerMenus()
    expect(menus[0].menus[0].entries).toEqual([{ kind: 'line', label: 'Crm', path: '/crm/list?filter[active]=true' }])
  })

  it('includes a catalog route and drops form routes (no :param, no plain routes either)', () => {
    const menus = new ModuleRegistry()
      .register({
        name: 'appstore',
        routes: [{ path: '/appstore', descriptor: catalogDescriptor }],
      })
      .headerMenus()
    expect(menus[0].menus[0]).toEqual({
      name: '/appstore',
      label: 'Crm',
      entries: [{ kind: 'line', label: 'Crm', path: '/appstore' }],
    })
  })

  it('uses navLabel over the humanized entity when declared', () => {
    const menus = new ModuleRegistry()
      .register({
        name: 'sale',
        routes: [
          {
            path: '/sale/tax',
            descriptor: { ...treeDescriptor, entity: 'sale_tax', navLabel: 'Taxes' },
          },
        ],
      })
      .headerMenus()
    expect(menus[0].menus[0].label).toBe('Taxes')
  })

  it('excludes a route flagged hideFromTopBar', () => {
    const menus = new ModuleRegistry()
      .register({
        name: 'sale',
        routes: [{ path: '/sale/tax', descriptor: { ...treeDescriptor, hideFromTopBar: true } }],
      })
      .headerMenus()
    expect(menus[0].menus).toEqual([
      {
        name: 'configuration',
        label: 'Configuration',
        entries: [{ kind: 'line', label: 'Settings', path: '/settings/apps/sale' }],
      },
    ])
  })

  it('merges registerHeaderMenu entries into the Configuration menu, after the default Settings line', () => {
    registerHeaderMenu('sale', 'configuration', {
      entries: [
        { kind: 'line', label: 'Taxes', path: '/sale/taxes', permission: 'sale_tax:sale_tax:read' },
      ],
    })
    const menus = new ModuleRegistry().register({ name: 'sale', routes: [] }).headerMenus()
    expect(menus[0].menus).toEqual([
      {
        name: 'configuration',
        label: 'Configuration',
        entries: [
          { kind: 'line', label: 'Settings', path: '/settings/apps/sale' },
          {
            kind: 'line',
            label: 'Taxes',
            path: '/sale/taxes',
            permission: 'sale_tax:sale_tax:read',
          },
        ],
      },
    ])
  })

  it('renders a custom-named header menu before Configuration, in registration order', () => {
    registerHeaderMenu('sale', 'reporting', {
      label: 'Reporting',
      entries: [{ kind: 'line', label: 'Sales', path: '/sale/report' }],
    })
    const menus = new ModuleRegistry().register({ name: 'sale', routes: [] }).headerMenus()
    expect(menus[0].menus.map((m) => m.name)).toEqual(['reporting', 'configuration'])
  })

  it('gives every module at least the Configuration menu, even with zero browsable routes', () => {
    const menus = new ModuleRegistry()
      .register({ name: 'crm', routes: [{ path: '/crm/:id', descriptor: formDescriptor }] })
      .headerMenus()
    expect(menus[0].menus.map((m) => m.name)).toEqual(['configuration'])
  })
})

describe('ModuleRegistry.listViews', () => {
  it('returns only the tree views of the named module', () => {
    const dashboardDescriptor: ViewDescriptor = { ...formDescriptor, viewType: 'dashboard' }
    const registry = new ModuleRegistry().register({
      name: 'crm',
      routes: [
        { path: '/crm/dashboard', descriptor: dashboardDescriptor },
        { path: '/crm/list', descriptor: treeDescriptor, permission: 'crm:contacts:read' },
        { path: '/crm/:id', descriptor: formDescriptor },
      ],
    })
    expect(registry.listViews('crm')).toEqual([
      { path: '/crm/list', descriptor: treeDescriptor, permission: 'crm:contacts:read' },
    ])
  })

  it('returns an empty list for an unknown module', () => {
    expect(new ModuleRegistry().listViews('nope')).toEqual([])
  })
})

// docs/roadmaps/app-store.md, Phase 3: the App Store's Views notebook page
// needs "which paths does this module EDIT" — the other half of "created"
// (buildRegistry()'s own `module` field already answers that, since it stays
// the ORIGINAL registrant through every extension merge).
describe('ModuleRegistry.extendedPaths', () => {
  it("returns the paths a module's own extends targets", () => {
    const registry = new ModuleRegistry()
      .register({
        name: 'crm',
        routes: [
          { path: '/crm/:id', descriptor: formDescriptor },
          { path: '/crm/list', descriptor: treeDescriptor },
        ],
      })
      .register(
        {
          name: 'crminheritdemo',
          routes: [],
          extends: [
            { path: '/crm/:id', operations: [] },
            { path: '/crm/list', operations: [] },
          ],
        },
        { depends: ['crm'] },
      )
    expect(registry.extendedPaths('crminheritdemo')).toEqual(['/crm/:id', '/crm/list'])
  })

  it('is empty for a module with no extends', () => {
    const registry = new ModuleRegistry().register({
      name: 'crm',
      routes: [{ path: '/crm/:id', descriptor: formDescriptor }],
    })
    expect(registry.extendedPaths('crm')).toEqual([])
  })

  it('is empty for an unknown module', () => {
    expect(new ModuleRegistry().extendedPaths('nope')).toEqual([])
  })
})

describe('ModuleRegistry.match', () => {
  const registry = new ModuleRegistry().register({
    name: 'crm',
    routes: [
      { path: '/crm/contacts', descriptor: treeDescriptor, permission: 'crm:contacts:read' },
      { path: '/crm/contacts/:id', descriptor: formDescriptor, permission: 'crm:contacts:read' },
    ],
  })

  it('matches an exact path with no params', () => {
    const match = registry.match('/crm/contacts')
    expect(match?.route.descriptor.viewType).toBe('tree')
    expect(match?.params).toEqual({})
  })

  it('matches a :param pattern and extracts the value', () => {
    const match = registry.match('/crm/contacts/42')
    expect(match?.route.descriptor.viewType).toBe('form')
    expect(match?.params).toEqual({ id: '42' })
  })

  it('returns null for an unregistered path', () => {
    expect(registry.match('/crm')).toBeNull()
    expect(registry.match('/crm/contacts/42/extra')).toBeNull()
  })
})

describe('ModuleRegistry — view extensions (Phase 3)', () => {
  it('a second module reshapes a base view without the base changing', () => {
    const registry = new ModuleRegistry().register(crm)
    const extender: FrontModule = {
      name: 'crminheritdemo',
      routes: [],
      extends: [
        {
          path: '/crm/contacts/:id',
          operations: [
            {
              op: 'addField',
              field: { name: 'date', label: 'Date', type: 'date' },
              target: 'name',
              position: 'after',
            },
            { op: 'setField', name: 'date', patch: { required: true } },
          ],
        },
      ],
    }
    registry.register(extender, { depends: ['crm'] })

    const resolved = registry.buildRegistry().get('/crm/contacts/:id')
    expect(resolved?.descriptor.fields.map((f) => f.name)).toEqual(['name', 'date'])
    expect(resolved?.descriptor.fields.find((f) => f.name === 'date')?.required).toBe(true)
    // The extender doesn't own the path — attribution stays with the base module.
    expect(resolved?.module).toBe('crm')
    // The original module-declared descriptor object is untouched (applyExtension is pure).
    expect(formDescriptor.fields).toHaveLength(1)
  })

  it('extending an unknown path throws, naming the module and path', () => {
    const registry = new ModuleRegistry()
    const extender: FrontModule = {
      name: 'ghost-extender',
      routes: [],
      extends: [
        { path: '/nowhere', operations: [{ op: 'setDescriptor', patch: { formPath: '/x' } }] },
      ],
    }
    expect(() => registry.register(extender)).toThrowError(
      /module "ghost-extender" extends unknown path "\/nowhere"/,
    )
  })

  it('a broken operation throws, wrapped with module + path context', () => {
    const registry = new ModuleRegistry().register(crm)
    const extender: FrontModule = {
      name: 'crminheritdemo',
      routes: [],
      extends: [{ path: '/crm/contacts/:id', operations: [{ op: 'removeField', name: 'ghost' }] }],
    }
    expect(() => registry.register(extender, { depends: ['crm'] })).toThrowError(
      /module "crminheritdemo" extending "\/crm\/contacts\/:id": removeField: field "ghost" not found/,
    )
  })

  it('an extension over an already-extended view composes: A extends B extends base', () => {
    const registry = new ModuleRegistry().register(crm)
    registry.register(
      {
        name: 'moduleB',
        routes: [],
        extends: [
          {
            path: '/crm/contacts/:id',
            operations: [{ op: 'addField', field: { name: 'date', label: 'Date', type: 'date' } }],
          },
        ],
      },
      { depends: ['crm'] },
    )
    registry.register(
      {
        name: 'moduleA',
        routes: [],
        extends: [
          {
            path: '/crm/contacts/:id',
            operations: [
              { op: 'addField', field: { name: 'comment', label: 'Comment', type: 'text' } },
              { op: 'move', name: 'comment', target: 'date', position: 'before' },
            ],
          },
        ],
      },
      { depends: ['moduleB'] },
    )

    const resolved = registry.buildRegistry().get('/crm/contacts/:id')
    expect(resolved?.descriptor.fields.map((f) => f.name)).toEqual(['name', 'date', 'comment'])
  })

  it('warns when a module extends a path it does not declare as a dependency', () => {
    const registry = new ModuleRegistry().register(crm)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registry.register(
      {
        name: 'sloppy',
        routes: [],
        extends: [
          {
            path: '/crm/contacts/:id',
            operations: [{ op: 'setDescriptor', patch: { formPath: '/x' } }],
          },
        ],
      },
      // No `depends` declared at all.
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('module "sloppy" extends path "/crm/contacts/:id"'),
    )
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('without declaring "crm"'))
    warn.mockRestore()
  })

  it('declaring the dependency silences the warning', () => {
    const registry = new ModuleRegistry().register(crm)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registry.register(
      {
        name: 'polite',
        routes: [],
        extends: [
          {
            path: '/crm/contacts/:id',
            operations: [{ op: 'setDescriptor', patch: { formPath: '/x' } }],
          },
        ],
      },
      { depends: ['crm'] },
    )
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('formDescriptorFor resolves the EXTENDED descriptor, not the original', () => {
    const registry = new ModuleRegistry().register(crm)
    registry.register(
      {
        name: 'crminheritdemo',
        routes: [],
        extends: [
          {
            path: '/crm/contacts/:id',
            operations: [
              { op: 'addField', field: { name: 'comment', label: 'Comment', type: 'text' } },
            ],
          },
        ],
      },
      { depends: ['crm'] },
    )
    expect(registry.formDescriptorFor('crm')?.fields.map((f) => f.name)).toEqual([
      'name',
      'comment',
    ])
  })

  it('re-registering the SAME module (idempotency) does not re-apply its extensions', () => {
    const registry = new ModuleRegistry().register(crm)
    const extender: FrontModule = {
      name: 'crminheritdemo',
      routes: [],
      extends: [
        {
          path: '/crm/contacts/:id',
          operations: [{ op: 'addField', field: { name: 'date', label: 'Date', type: 'date' } }],
        },
      ],
    }
    registry.register(extender, { depends: ['crm'] })
    registry.register(extender, { depends: ['crm'] }) // e.g. server + client manifest both evaluating during SSR
    expect(
      registry
        .buildRegistry()
        .get('/crm/contacts/:id')
        ?.descriptor.fields.map((f) => f.name),
    ).toEqual(['name', 'date'])
  })

  it('a REPLACE (duplicate direct route registration) drops prior extensions on that path', () => {
    const registry = new ModuleRegistry().register(crm)
    registry.register(
      {
        name: 'crminheritdemo',
        routes: [],
        extends: [
          {
            path: '/crm/contacts/:id',
            operations: [{ op: 'addField', field: { name: 'date', label: 'Date', type: 'date' } }],
          },
        ],
      },
      { depends: ['crm'] },
    )
    expect(registry.buildRegistry().get('/crm/contacts/:id')?.descriptor.fields).toHaveLength(2)

    // A later module fully replacing the path — the blunt "last wins" escape
    // hatch — is a NEW view, not a merge; the earlier extension doesn't carry over.
    registry.register({
      name: 'replacer',
      routes: [{ path: '/crm/contacts/:id', descriptor: formDescriptor }],
    })
    expect(registry.buildRegistry().get('/crm/contacts/:id')?.descriptor.fields).toHaveLength(1)
  })
})
