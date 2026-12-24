import { hasPermission } from '../auth/permissions'
import { buildBehaviorPlan } from '../views/behaviors'
import {
  normalizeLayout,
  validateCatalogDescriptor,
  validateDescriptorWidgets,
  validateInlineEditDescriptor,
  validateSearchDescriptor,
  validateStatusBarDescriptor,
  type ViewDescriptor,
} from '../views/descriptor'
import { headerMenuRegistry, type HeaderMenu } from '../views/header-menu-registry'
import { validateHeaderButtons } from '../views/header-button-actions'
import { validateMenuActions } from '../views/menu-actions'
import {
  defaultReport,
  resolveReports,
  validateReportDescriptor,
  type ReportDescriptor,
} from '../views/report-descriptor'
import { applyExtension, type ViewExtension } from './extensions'

// The frontend module contract + registry. A module contributes DESCRIPTORS ONLY:
// it default-exports a FrontModule listing routes, each a path + descriptor (+ optional
// permission), and optionally `extends` — view EXTENSIONS reshaping ANOTHER module's
// (or its own) already-registered routes (docs/roadmaps/view-customization.md, Phase 3).
// The engine derives the server loader, the Zustand store, and the renderer from the
// RESOLVED descriptor — modules never ship loaders/stores/renderers (CONVENTIONS.md —
// Module FE contract). The build-time discovery registers every module's default
// export in `depends` topological order, then the catch-all route consumes
// buildRegistry().

export interface FrontRoute {
  /** App Router pathname this route serves, e.g. '/crm/contacts'. */
  path: string
  descriptor: ViewDescriptor
  /** Permission required to view; the server guard enforces it. */
  permission?: string
}

export interface FrontModule {
  name: string
  routes: FrontRoute[]
  /** View extensions this module contributes over already-registered routes
   * (its own or another module's) — see ViewExtension (extensions.ts). */
  extends?: ViewExtension[]
  /** PDF reports this module contributes (docs/roadmaps/pdf-reports.md) —
   * resolved by NAME (not path) via buildReportRegistry(), unlike routes. */
  reports?: ReportDescriptor[]
}

/**
 * Build-time metadata attached when a module is registered — sourced from the module's
 * `module.json`, not from the FrontModule itself (the views file stays descriptors-only;
 * how the module presents in the shell is deployment metadata, so it lives in the same
 * manifest the Go backend reads).
 */
export interface RegisterOptions {
  /**
   * `module.json` `app_mode`: the module is a full application and gets a tile on the
   * landing menu. Default false — its routes stay registered and navigable (deep links,
   * cross-module formPath targets), it just has no home-page entry.
   */
  appMode?: boolean
  /**
   * `module.json` `depends`: the OTHER modules this one declares a relationship to
   * (the same field the Go loader reads). Discovery registers modules in `depends`
   * topological order, so a module's extensions always find their target already
   * registered. Also the input to the depends-coverage warning: `register()` warns
   * (does not throw — this is a hygiene check, not a correctness gate) when a
   * module's `extends` targets a path owned by a module absent from this list.
   */
  depends?: string[]
  /**
   * `module.json` `menu_icon`: a Font Awesome solid icon name (`byPrefixAndName.fas`
   * key, e.g. `'warehouse'`) for this module's landing-menu tile. Separate from
   * module.json's own `icon` field (the App Store catalog's plain-text/emoji avatar
   * for the module's own row — a multi-char FA name would render badly there).
   * Omitted ⇒ the tile falls back to its monogram letter.
   */
  icon?: string
  /** `module.json` `menu_color`: the tile icon's `#rrggbb` color; anything else (or
   * omitted) ⇒ the menu picks a stable palette color from the module name. */
  color?: string
  /**
   * `module.json` `display_name`: the human-readable label for this module's landing-menu
   * tile (Go defaults it to `name` server-side when blank — `readModuleJSON`, `core/
   * internal/module/manager.go` — the discovery script mirrors that same fallback here so
   * the tile label matches the App Store's own display of the module). Omitted only for
   * modules registered outside the generated manifest (tests, hand-written `register()`
   * calls); the menu falls back to a titleized `name` in that case.
   */
  displayName?: string
}

/** What the catch-all page resolves per path: the owning module + how to render it. */
export interface RouteConfig {
  module: string
  descriptor: ViewDescriptor
  permission?: string
}

/** A resolved route plus the `:param` values extracted from the concrete pathname. */
export interface RouteMatch {
  route: RouteConfig
  params: Record<string, string>
}

/** A directly navigable view in the application menu (a concrete path, no `:param`). */
export interface MenuRoute {
  path: string
  descriptor: ViewDescriptor
  permission?: string
}

/** An installed application and its navigable views, for the landing menu. */
export interface MenuModule {
  name: string
  routes: MenuRoute[]
  /** Font Awesome solid icon name for the tile (RegisterOptions.icon), or undefined
   * to fall back to the tile's monogram letter. */
  icon?: string
  /** Tile icon color (RegisterOptions.color), or undefined for the palette fallback. */
  color?: string
  /** Tile label (RegisterOptions.displayName), or undefined to fall back to a
   * titleized `name`. */
  displayName?: string
}

/** A module paired with the header menus it exposes, for the top bar (see
 * ModuleRegistry.headerMenus()). */
export interface ModuleHeaderMenus {
  module: string
  menus: HeaderMenu[]
}

/** The reserved name every module's Configuration dropdown lives under —
 * ModuleRegistry.headerMenus() always seeds one per module; a module adds to
 * it via `registerHeaderMenu(module, CONFIGURATION_MENU_NAME, {...})`. */
const CONFIGURATION_MENU_NAME = 'configuration'

/** View types whose route earns an automatic top-bar header menu (see
 * ModuleRegistry.headerMenus()) — a browsable index (tree/catalog) or a
 * module's own landing dashboard. */
const HEADER_MENU_VIEW_TYPES: ReadonlySet<ViewDescriptor['viewType']> = new Set([
  'tree',
  'catalog',
  'dashboard',
])

/** "sale_tax" -> "Sale Tax" — the default header-menu label when a route
 * declares no `navLabel` of its own. */
function humanizeEntity(entity: string): string {
  return entity
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

interface RegisteredModule {
  module: FrontModule
  appMode: boolean
  icon?: string
  color?: string
  displayName?: string
}

/** Validate a descriptor at registration: widget/type pairs, the behavior plan
 * (compute/on_change/defaults), and layout tree consistency (every field-leaf
 * exists, no duplicates, unique ids) — the full "fail loud, not at render"
 * contract, run identically for a base route and an extension's merged result. */
function validateDescriptor(descriptor: ViewDescriptor): void {
  validateDescriptorWidgets(descriptor)
  validateCatalogDescriptor(descriptor)
  validateSearchDescriptor(descriptor)
  validateStatusBarDescriptor(descriptor)
  validateInlineEditDescriptor(descriptor)
  validateMenuActions(descriptor)
  validateHeaderButtons(descriptor)
  buildBehaviorPlan(descriptor)
  normalizeLayout(descriptor)
}

export class ModuleRegistry {
  private readonly entries: RegisteredModule[] = []
  // The descriptor-content source of truth: base routes populate it on
  // registration, then each module's `extends` REPLACES its target path's
  // entry with the merged result — "ModuleRegistry applies all extensions for
  // a path at registration" (the contracts table), so this map already IS the
  // memo; buildRegistry()/menu()/etc. just read it. `entries` stays the
  // source of truth for module identity/order (menu grouping, moduleNav) —
  // the two structures serve different questions ("what did module X ship"
  // vs. "what does path P resolve to right now").
  private readonly resolvedRoutes = new Map<string, RouteConfig>()
  // Report name -> descriptor, populated alongside resolvedRoutes at
  // registration. Reports resolve by NAME, not path — a report has no
  // App Router route of its own to match against, only the print route's
  // :name param — so this is a separate map, not folded into resolvedRoutes.
  // Holds the reports as declared (plus the built-in defaultReport every
  // report extends); inheritance is flattened by buildReportRegistry, so a
  // report may extend one a later-registered module ships.
  private readonly resolvedReports = new Map<string, ReportDescriptor>([[defaultReport.name, defaultReport]])

  register(module: FrontModule, options: RegisterOptions = {}): this {
    // Idempotent by module name: the server manifest and the client manifest
    // (ModulesInit) both evaluate during SSR, where the two barrels resolve to
    // this same registry instance — the second registration of a name is the
    // same manifest running again, not a new module, so it is skipped.
    if (this.entries.some((e) => e.module.name === module.name)) return this

    // Fail loud at registration (build/boot), not at render: a widget the field
    // type forbids, an unregistered compute name, a compute cycle, or a broken
    // layout anchor is a module bug, named module + route + field. Views files
    // register their field functions at import time, so they exist by the time
    // the generated manifest registers the module.
    for (const route of module.routes) {
      try {
        validateDescriptor(route.descriptor)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        throw new Error(`module "${module.name}", route "${route.path}": ${message}`, { cause: e })
      }
      // Base registration (or a deliberate REPLACE of an existing path — "last
      // wins", the blunt escape hatch `extends` exists to make unnecessary).
      // A replace on a path an earlier module extended drops those extensions:
      // a full descriptor swap is a new view, not a merge.
      this.resolvedRoutes.set(route.path, {
        module: module.name,
        descriptor: route.descriptor,
        permission: route.permission,
      })
    }

    // Reports validate and register independently of routes/extends — they
    // have no path to match and no layout-tree merge; their own inheritance
    // (ReportDescriptor.extends) is flattened by buildReportRegistry.
    for (const report of module.reports ?? []) {
      try {
        if (report.name === defaultReport.name) throw new Error(`"${report.name}" is the built-in base report`)
        validateReportDescriptor(report)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        throw new Error(`module "${module.name}", report "${report.name}": ${message}`, {
          cause: e,
        })
      }
      this.resolvedReports.set(report.name, report)
    }

    this.entries.push({
      module,
      appMode: options.appMode === true,
      icon: options.icon,
      color: options.color,
      displayName: options.displayName,
    })

    // Extensions apply AFTER this module's own routes are registered, on top
    // of whatever the target path currently resolves to (the base, or the
    // result of earlier modules' extensions) — "extensions apply after the
    // base and after earlier modules' extensions" (the contracts table).
    // "Already-registered routes" means the target must exist NOW: a base
    // module always registers before its extenders under `depends`
    // topological discovery order, so this is a build-time invariant, not a
    // runtime race.
    for (const ext of module.extends ?? []) {
      const current = this.resolvedRoutes.get(ext.path)
      if (!current) {
        throw new Error(`module "${module.name}" extends unknown path "${ext.path}"`)
      }
      // Hygiene warning, not a hard error: extending a path you don't declare
      // a dependency on works (registration order already guarantees the
      // target exists), but silently coupling to another module's view
      // without recording that relationship in module.json is exactly the
      // "alphabetical order is a landmine" pitfall in a new shape.
      if (current.module !== module.name && !(options.depends ?? []).includes(current.module)) {
        console.warn(
          `[view-extension] module "${module.name}" extends path "${ext.path}" ` +
            `(owned by module "${current.module}") without declaring "${current.module}" ` +
            `in its module.json "depends"`,
        )
      }
      let merged: ViewDescriptor
      try {
        merged = applyExtension(current.descriptor, ext.operations)
        validateDescriptor(merged)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        throw new Error(`module "${module.name}" extending "${ext.path}": ${message}`, { cause: e })
      }
      this.resolvedRoutes.set(ext.path, {
        module: current.module,
        descriptor: merged,
        permission: current.permission,
      })
    }

    return this
  }

  /**
   * The path -> RouteConfig map, already fully resolved (base + every
   * applicable extension) at registration time — this is a cheap accessor,
   * not a recomputation.
   */
  buildRegistry(): Map<string, RouteConfig> {
    return new Map(this.resolvedRoutes)
  }

  /**
   * The report name -> ReportDescriptor map, inheritance flattened
   * (resolveReports: every report carries its parents' chrome, page format
   * and layout) — the print route reads this the same way the catch-all
   * reads buildRegistry(), keyed by ReportDescriptor.name instead of a path.
   * Abstract bases are in it too; the print route refuses to print them.
   */
  buildReportRegistry(): Map<string, ReportDescriptor> {
    return resolveReports(this.resolvedReports.values())
  }

  /**
   * The installed-application menu: every module registered as an application
   * (`module.json` `app_mode: true`) paired with its directly navigable routes — those
   * with no `:param` segment. A form route like '/crm/contacts/:id' needs an id, so it
   * is not a menu entry; the list/tree view that links to it is. Preserves registration
   * order; non-app modules and modules left with no navigable route are omitted (their
   * routes stay reachable — they just get no tile).
   *
   * `callerPermissions`, when given, filters BOTH levels: a route the caller's
   * permissions don't cover (`hasPermission`) is dropped from the module's route
   * list, and a module left with zero routes after that gets no tile at all — the
   * whole point being a role with no rights anywhere in a module shouldn't see its
   * icon on the landing menu. A route with no declared `permission` is always kept
   * (same fail-open posture header-menu-bar.tsx's `permittedEntries` already takes
   * for the per-app dropdown) — omitting it was never a gate. Omitting
   * `callerPermissions` entirely keeps the old unfiltered behavior (every route from
   * every app-mode module), which no caller in this codebase uses anymore but keeps
   * the method callable from a context with no identity to hand it. This is display
   * gating only: the catch-all route's own server-side guard re-authorizes every
   * click regardless of what made it onto this list.
   */
  menu(callerPermissions?: string[]): MenuModule[] {
    const result: MenuModule[] = []
    for (const { module, appMode, icon, color, displayName } of this.entries) {
      if (!appMode) continue
      const routes: MenuRoute[] = []
      for (const route of module.routes) {
        if (hasParam(route.path)) continue
        // Resolved descriptor — an extension may have reshaped this route
        // since the module declared it. Falls back to the declared one in
        // the (unreachable in practice) case a path was never resolved.
        const resolved = this.resolvedRoutes.get(route.path)
        const permission = resolved?.permission ?? route.permission
        if (callerPermissions && permission && !hasPermission(callerPermissions, permission)) continue
        routes.push({
          path: route.path,
          descriptor: resolved?.descriptor ?? route.descriptor,
          permission,
        })
      }
      if (routes.length > 0) result.push({ name: module.name, routes, icon, color, displayName })
    }
    return result
  }

  /**
   * The top-bar header menus: every registered module paired with the Odoo-style
   * menu row it gets — one auto-generated menu per browsable route (`tree`/
   * `catalog`/`dashboard` viewType, unless `hideFromTopBar`), each opening a
   * one-line dropdown pointing at itself — label from `navLabel`, else the
   * literal, translatable "Dashboard" for a `dashboard` route (the module's
   * own landing view — conventionally the FIRST route, per core/CLAUDE.md's
   * "dashboard route pulled out and put first"), else a humanized `entity`
   * for `tree`/`catalog` — any OTHER named menu the module registered via
   * `registerHeaderMenu`, and — always last — a `Configuration` menu seeded
   * with a `Settings` line to this module's Settings -> Apps page, merged
   * with whatever `registerHeaderMenu(module, 'configuration', …)` added
   * (e.g. sale's own Taxes entry). Every module gets at least the
   * Configuration menu, even with zero browsable routes. The shell renders
   * the entry for the module the current route belongs to, next to the
   * breadcrumb.
   */
  headerMenus(): ModuleHeaderMenus[] {
    const result: ModuleHeaderMenus[] = []
    for (const { module } of this.entries) {
      const menus: HeaderMenu[] = []
      const autoNames = new Set<string>()

      for (const route of module.routes) {
        const resolved = this.resolvedRoutes.get(route.path)?.descriptor ?? route.descriptor
        if (!HEADER_MENU_VIEW_TYPES.has(resolved.viewType) || resolved.hideFromTopBar) continue
        const label =
          resolved.navLabel ??
          (resolved.viewType === 'dashboard' ? 'Dashboard' : humanizeEntity(resolved.entity))
        const permission = this.resolvedRoutes.get(route.path)?.permission ?? route.permission
        menus.push({
          name: route.path,
          label,
          entries: [{ kind: 'line', label, path: route.path + (resolved.navQuery ?? ''), permission }],
        })
        autoNames.add(route.path)
      }

      for (const registered of headerMenuRegistry.forModule(module.name)) {
        if (registered.name === CONFIGURATION_MENU_NAME || autoNames.has(registered.name)) continue
        menus.push(registered)
      }

      const configOverride = headerMenuRegistry
        .forModule(module.name)
        .find((m) => m.name === CONFIGURATION_MENU_NAME)
      menus.push({
        // Always literally "Configuration" — a registerHeaderMenu call never
        // needs to (and, via its own label-defaults-to-name fallback, would
        // otherwise get a lowercase "configuration" title if it left `label`
        // unset) rename this one, reserved menu.
        name: CONFIGURATION_MENU_NAME,
        label: 'Configuration',
        entries: [
          { kind: 'line', label: 'Settings', path: `/settings/apps/${module.name}` },
          ...(configOverride?.entries ?? []),
        ],
      })

      result.push({ module: module.name, menus })
    }
    return result
  }

  /**
   * The first registered form-view descriptor over an entity, or null. The
   * relation widgets' create-from-search wizard renders this as the creation
   * form of the aimed table — the entity's own module already declared how the
   * record is edited (extensions included — a record created this way carries
   * whatever fields an extending module added), so creating it reuses the same
   * RESOLVED descriptor. Entities with no form view (e.g. a bare tag table)
   * get the caller's fallback instead.
   */
  formDescriptorFor(entity: string): ViewDescriptor | null {
    for (const { module } of this.entries) {
      for (const route of module.routes) {
        const resolved = this.resolvedRoutes.get(route.path)?.descriptor ?? route.descriptor
        if (resolved.viewType === 'form' && resolved.entity === entity) {
          return resolved
        }
      }
    }
    return null
  }

  /**
   * A registered route's own `formPath` for viewing/editing one record of
   * `entity`, or null. `formPath` is declared on that entity's LIST (tree)
   * view — the route a row-click/Create navigates FROM — never on the form
   * view itself, which has no reason to name its own path. The form record
   * stepper (renderers.tsx's FormListNav) uses this to build prev/next URLs
   * without its own descriptor needing to duplicate the list's formPath.
   * First match wins, same "first registered" rule as formDescriptorFor.
   */
  formPathFor(entity: string): string | null {
    for (const { module } of this.entries) {
      for (const route of module.routes) {
        const resolved = this.resolvedRoutes.get(route.path)?.descriptor ?? route.descriptor
        if (resolved.entity === entity && resolved.formPath) return resolved.formPath
      }
    }
    return null
  }

  /**
   * The module that registers a route over `entity`, or null — "which app
   * owns this entity," derived purely from what's already registered (no
   * server round-trip, no hardcoded module/entity mapping). First match
   * wins, same rule as formDescriptorFor/formPathFor. Used by
   * relation-widgets.tsx's multi-select create wizard
   * (`widgetOptions.multiCreate.groupByModule`) to let an admin filter a
   * picker's rows down to "everything one app owns" — e.g. the Role form's
   * Views table grouping the view catalog by which installed app each view
   * belongs to, entirely client-side.
   */
  moduleForEntity(entity: string): { name: string; displayName?: string } | null {
    for (const { module, displayName } of this.entries) {
      for (const route of module.routes) {
        const resolved = this.resolvedRoutes.get(route.path)?.descriptor ?? route.descriptor
        if (resolved.entity === entity) return { name: module.name, displayName }
      }
    }
    return null
  }

  /**
   * The first registered report over an entity, or null — same "first wins,
   * null if none" shape as formDescriptorFor. The catch-all's form route uses
   * this to decide whether to render an Export-to-PDF action: an entity with
   * no report gets none, same posture a tree view with no formPath gets no
   * Create button.
   */
  reportForEntity(entity: string): ReportDescriptor | null {
    for (const report of this.buildReportRegistry().values()) {
      if (!report.abstract && report.entity === entity) return report
    }
    return null
  }

  /**
   * A module's own display label (RegisterOptions.displayName, module.json's
   * `display_name`) — for naming a module by itself outside its landing-menu
   * tile (e.g. the breadcrumb's collapsed "Configuration (<name>)" crumb for
   * a module's Settings -> Apps page). undefined for an unknown module or one
   * registered with no displayName (caller falls back to a titleized name).
   */
  displayNameFor(moduleName: string): string | undefined {
    return this.entries.find((e) => e.module.name === moduleName)?.displayName
  }

  /**
   * The paths a module's OWN `extends` targets — "which routes does this
   * module EDIT, as opposed to create" (docs/roadmaps/app-store.md, Phase 3's
   * Views notebook page: a route's `RouteConfig.module` stays the ORIGINAL
   * registrant through every extension merge, so `buildRegistry()` entries
   * alone already answer "created"; this is the other half). Empty for an
   * unknown module or one with no `extends`.
   */
  extendedPaths(moduleName: string): string[] {
    const module = this.entries.find((e) => e.module.name === moduleName)?.module
    return module?.extends?.map((ext) => ext.path) ?? []
  }

  /**
   * A module's flat/hierarchical list views (viewType 'tree'). The dashboard rolls these
   * up into one block each (name + entry count), so it needs to know which list views the
   * owning module ships. Empty for an unknown module.
   */
  listViews(moduleName: string): MenuRoute[] {
    const module = this.entries.find((e) => e.module.name === moduleName)?.module
    if (!module) return []
    const result: MenuRoute[] = []
    for (const route of module.routes) {
      const resolved = this.resolvedRoutes.get(route.path)
      const descriptor = resolved?.descriptor ?? route.descriptor
      if (descriptor.viewType !== 'tree') continue
      result.push({
        path: route.path,
        descriptor,
        permission: resolved?.permission ?? route.permission,
      })
    }
    return result
  }

  /**
   * Match a concrete pathname to a registered route, extracting `:param` segments.
   * Exact paths win over patterns; otherwise the first pattern (in registration order)
   * with the same segment count whose literals match is returned. So '/crm/contacts'
   * resolves to the list route and '/crm/contacts/42' to the form route ({ id: '42' }).
   */
  match(pathname: string): RouteMatch | null {
    const map = this.buildRegistry()
    const exact = map.get(pathname)
    if (exact) return { route: exact, params: {} }

    const segments = splitPath(pathname)
    for (const [pattern, route] of map) {
      const patternSegments = splitPath(pattern)
      if (patternSegments.length !== segments.length) continue

      const params: Record<string, string> = {}
      let matched = true
      for (let i = 0; i < patternSegments.length; i++) {
        const part = patternSegments[i]
        if (part.startsWith(':')) params[part.slice(1)] = segments[i]
        else if (part !== segments[i]) {
          matched = false
          break
        }
      }
      if (matched) return { route, params }
    }
    return null
  }
}

function splitPath(path: string): string[] {
  return path.split('/').filter(Boolean)
}

function hasParam(path: string): boolean {
  return splitPath(path).some((segment) => segment.startsWith(':'))
}

/**
 * Shared registry the generated discovery manifest registers modules with and the
 * catch-all route reads. One instance per running app.
 */
export const moduleRegistry = new ModuleRegistry()
