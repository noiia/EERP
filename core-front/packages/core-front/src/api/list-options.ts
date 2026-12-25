// Client-safe list-refinement types. The server ApiClient consumes them to build
// the generic Go list endpoint's query string; relation widgets (client) pass
// them through the RelationOps Server Actions — so the contract must live
// outside the 'server-only' ApiClient module.

/**
 * Server-side list refinements, mapping 1:1 to the generic Go list endpoint:
 * `filter` = exact column match (relation scoping — o2m inverse lists, junction
 * reads); `search` = case-insensitive containment (autocomplete); `in` = one
 * of several values (the search bar's multi-select filter); `gt`/`gte`/`lt`/
 * `lte` = range comparisons (the search bar's number/date range filters,
 * docs/adr/ADR-014-search-filter-bar.md — a "between" is just a gte AND an
 * lte on the same column). Columns must exist on the table AND, when gated,
 * the caller's groups must intersect them — Go answers 400 either way,
 * indistinguishable from an unknown column on purpose.
 */
export interface EntityListOptions {
  filter?: Record<string, string>
  search?: Record<string, string>
  in?: Record<string, string[]>
  /** None of the values (`nin[col]=a,b`; NULL and '' kept) — "not equal". */
  nin?: Record<string, string[]>
  gt?: Record<string, string>
  gte?: Record<string, string>
  lt?: Record<string, string>
  lte?: Record<string, string>
  /** Geo params (ADR-029), keyed by column: near "lon,lat" (nearest first,
   * adds `_distance_m`), within "lon,lat,meters", covers "lon,lat" (shape
   * column), inside "table:id:shape_column" (point column). */
  near?: Record<string, string>
  within?: Record<string, string>
  covers?: Record<string, string>
  inside?: Record<string, string>
  /** Columns that must be NULL or '' (`empty[col]=1`) — an empty `filter`
   * value means "no filter", so this is the only way to ask for "unset". */
  empty?: string[]
  /** Sort: comma-separated `[-]col` terms (`-` = descending; a many2one as
   * `col:entity.label` sorts by its label), id as tiebreak — needed to page
   * through a list reliably: without it Go returns rows in no defined order. */
  order?: string
  page?: number
  pageSize?: number
}

const MAP_KEYS = ['filter', 'search', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'near', 'within', 'covers', 'inside'] as const

/**
 * Layer `extra` over `base` (e.g. the search bar's filters over a route's
 * fixed `descriptor.listFilter`): every condition map is merged key by key,
 * `extra` winning on a shared column; page/pageSize come from `extra` when set.
 */
export function mergeListOptions(
  base: EntityListOptions | undefined,
  extra: EntityListOptions | undefined,
): EntityListOptions | undefined {
  if (!base) return extra
  if (!extra) return base
  const out: EntityListOptions = { ...base, ...extra }
  for (const key of MAP_KEYS) {
    if (base[key] || extra[key]) Object.assign(out, { [key]: { ...base[key], ...extra[key] } })
  }
  if (base.empty || extra.empty) out.empty = [...new Set([...(base.empty ?? []), ...(extra.empty ?? [])])]
  return out
}
