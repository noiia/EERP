import 'server-only'

import { hasPermission, type MenuModule, type ModuleHeaderMenus } from '@eerp/core-front/server'
import { titleize } from '@/lib/titleize'
import type { HomeSearchEntry } from './home-search'
import { settingsSearchEntries } from './settings-search'

// Server-only builder for the home-page search index: `page.tsx` builds it once
// from the already permission- and active-filtered menu plus the registry's
// header menus, and hands the serializable entries to the client search.
// Kept out of `home-search.ts` (client-safe) because it needs `hasPermission`
// from the server barrel.

type HeaderMenuLine = Extract<
  ModuleHeaderMenus['menus'][number]['entries'][number],
  { kind: 'line' }
>

function flattenLines(
  entries: ModuleHeaderMenus['menus'][number]['entries'],
): HeaderMenuLine[] {
  return entries.flatMap((entry) => (entry.kind === 'line' ? [entry] : entry.children))
}

export function buildHomeSearchIndex(
  menu: MenuModule[],
  headerMenus: ModuleHeaderMenus[],
  permissions: string[],
): HomeSearchEntry[] {
  const entries: HomeSearchEntry[] = []
  const seenHrefs = new Set<string>()
  const byName = new Map(menu.map((module) => [module.name, module]))

  for (const module of menu) {
    const first = module.routes[0]
    if (!first) continue
    const label = module.displayName || titleize(module.name)
    const href = first.path + (first.descriptor.navQuery ?? '')
    entries.push({
      id: `module:${module.name}`,
      kind: 'module',
      label,
      moduleName: module.name,
      moduleLabel: label,
      href,
    })
    seenHrefs.add(href)
  }

  // Settings is a built-in shell application, always available.
  entries.push({
    id: 'module:settings',
    kind: 'module',
    label: 'Settings',
    moduleName: 'settings',
    moduleLabel: 'Settings',
    href: '/settings',
  })
  seenHrefs.add('/settings')

  for (const group of headerMenus) {
    const module = byName.get(group.module)
    if (!module) continue
    const moduleLabel = module.displayName || titleize(module.name)
    for (const headerMenu of group.menus) {
      for (const line of flattenLines(headerMenu.entries)) {
        if (line.permission && !hasPermission(permissions, line.permission)) continue
        if (line.path.includes(':')) continue
        if (seenHrefs.has(line.path)) continue
        seenHrefs.add(line.path)
        entries.push({
          id: `page:${module.name}:${line.path}`,
          kind: 'page',
          label: line.label,
          moduleName: module.name,
          moduleLabel,
          href: line.path,
        })
      }
    }
  }

  entries.push(...settingsSearchEntries())
  return entries
}
