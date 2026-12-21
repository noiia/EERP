import { fold } from '@/lib/fold'

export interface HomeSearchEntry {
  id: string
  kind: 'module' | 'page'
  label: string
  moduleName: string
  moduleLabel: string
  href: string
}

const MAX_MODULES = 6
const MAX_PAGES = 8

const scoreLabel = (foldedLabel: string, firstToken: string): number => {
  if (foldedLabel.startsWith(firstToken)) return 0
  const words = foldedLabel.split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some((word) => word.startsWith(firstToken))) return 1
  if (foldedLabel.includes(firstToken)) return 2
  return 3
}

export function searchHome(
  query: string,
  entries: HomeSearchEntry[],
  t: (s: string) => string,
): HomeSearchEntry[] {
  const tokens = fold(query).split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []

  const scored = entries.flatMap((entry) => {
    const labelT = t(entry.label)
    const foldedLabel = fold(labelT)
    const foldedModuleLabel = fold(t(entry.moduleLabel))
    const matches = tokens.every(
      (token) =>
        foldedLabel.includes(token) || (entry.kind === 'page' && foldedModuleLabel.includes(token)),
    )
    if (!matches) return []
    return [{ entry, labelT, score: scoreLabel(foldedLabel, tokens[0]) }]
  })

  scored.sort((a, b) => {
    const kindRank = (a.entry.kind === 'module' ? 0 : 1) - (b.entry.kind === 'module' ? 0 : 1)
    if (kindRank !== 0) return kindRank
    if (a.score !== b.score) return a.score - b.score
    return a.labelT.localeCompare(b.labelT)
  })

  return [
    ...scored.filter((item) => item.entry.kind === 'module').slice(0, MAX_MODULES),
    ...scored.filter((item) => item.entry.kind === 'page').slice(0, MAX_PAGES),
  ].map((item) => item.entry)
}
