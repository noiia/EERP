import { fold } from '@/lib/fold'

export interface HomeSearchEntry {
  id: string
  kind: 'module' | 'page' | 'setting'
  label: string
  moduleName: string
  /** The owning application's label — for a setting, the page it sits on. */
  moduleLabel: string
  href: string
  /** Extra msgid the search also matches (a settings description). */
  keywords?: string
}

/**
 * The msgid holding an entry's search aliases: `search:<label>`, translated in a
 * language's .po as comma-separated words (`search:Taxes` → `TVA, taxe`). A
 * language without it adds nothing.
 */
export const aliasMsgid = (label: string) => `search:${label}`

type Translate = (s: string) => string

/** What an entry is found by in one language: its label, then its aliases. */
function textsIn(tr: Translate, label: string): string[] {
  const key = aliasMsgid(label)
  const aliases = tr(key)
  return [fold(tr(label)), ...(aliases === key ? [] : aliases.split(',').map((a) => fold(a).trim()).filter(Boolean))]
}

const LIMITS: Record<HomeSearchEntry['kind'], number> = { module: 6, page: 8, setting: 8 }
const KIND_RANK: Record<HomeSearchEntry['kind'], number> = { module: 0, page: 1, setting: 2 }
/** A scoped query lists a whole module's content, so it gets a roomier cap. */
const SCOPED_LIMIT = 50

const scoreLabel = (foldedLabel: string, firstToken: string | undefined): number => {
  if (!firstToken || foldedLabel.startsWith(firstToken)) return 0
  const words = foldedLabel.split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some((word) => word.startsWith(firstToken))) return 1
  if (foldedLabel.includes(firstToken)) return 2
  return 3
}

/** `crm: dash` → the module named or labeled `crm` (exact first, else prefix), and
 * `dash`. No such module → the whole query searches as usual. */
function resolveScope(
  query: string,
  entries: HomeSearchEntry[],
  t: (s: string) => string,
): { scope?: string; rest: string } {
  const colon = query.indexOf(':')
  if (colon < 0) return { rest: query }
  const wanted = fold(query.slice(0, colon)).trim()
  if (!wanted) return { rest: query }
  const modules = entries.filter((e) => e.kind === 'module')
  const names = (e: HomeSearchEntry) => [fold(e.moduleName), fold(t(e.label))]
  const hit =
    modules.find((e) => names(e).includes(wanted)) ??
    modules.find((e) => names(e).some((n) => n.startsWith(wanted)))
  return hit ? { scope: hit.moduleName, rest: query.slice(colon + 1) } : { rest: query }
}

const inScope = (entry: HomeSearchEntry, scope: string) =>
  entry.kind !== 'module' &&
  (entry.moduleName === scope || (scope === 'settings' && entry.href.startsWith('/settings')))

/**
 * `languages`: the other languages the entries are also found in — every enabled
 * translation plus the source (English) — beside the active one, `t`.
 */
export function searchHome(
  query: string,
  entries: HomeSearchEntry[],
  t: Translate,
  languages: Translate[] = [],
): HomeSearchEntry[] {
  const { scope, rest } = resolveScope(query, entries, t)
  const tokens = fold(rest).split(/\s+/).filter(Boolean)
  if (tokens.length === 0 && !scope) return []

  const candidates = scope ? entries.filter((e) => inScope(e, scope)) : entries
  const scored = candidates.flatMap((entry) => {
    const labelT = t(entry.label)
    const foldedLabel = fold(labelT)
    // Inside a scope the module is implied, so only the entry's own text counts.
    const extra = [
      ...(entry.kind !== 'module' && !scope ? [fold(t(entry.moduleLabel))] : []),
      ...(entry.keywords ? [fold(t(entry.keywords))] : []),
      ...[t, ...languages].flatMap((tr) => textsIn(tr, entry.label)),
    ]
    const matches = tokens.every(
      (token) => foldedLabel.includes(token) || extra.some((text) => text.includes(token)),
    )
    if (!matches) return []
    return [{ entry, labelT, score: scoreLabel(foldedLabel, tokens[0]) }]
  })

  scored.sort((a, b) => {
    const kindRank = KIND_RANK[a.entry.kind] - KIND_RANK[b.entry.kind]
    if (kindRank !== 0) return kindRank
    if (a.score !== b.score) return a.score - b.score
    return a.labelT.localeCompare(b.labelT)
  })

  return (['module', 'page', 'setting'] as const).flatMap((kind) =>
    scored
      .filter((item) => item.entry.kind === kind)
      .slice(0, scope ? SCOPED_LIMIT : LIMITS[kind])
      .map((item) => item.entry),
  )
}

/** What Tab fills the search box with for `option`, the highlighted result: an
 * application scopes into it (`Crm: `), anything else takes its translated label,
 * keeping a scope the query already has (`crm: Dashboard`). */
export function completeHome(
  query: string,
  option: HomeSearchEntry,
  entries: HomeSearchEntry[],
  t: (s: string) => string,
): string {
  const label = t(option.label)
  if (option.kind === 'module') return `${label}: `
  const { scope } = resolveScope(query, entries, t)
  return scope ? `${query.slice(0, query.indexOf(':') + 1)} ${label}` : label
}
