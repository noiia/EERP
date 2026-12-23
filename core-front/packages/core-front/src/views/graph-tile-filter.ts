import type { EntityListOptions } from '../api/list-options'

// A Graph tile's own filters (stat/xy/bar/pie), on top of the list's search
// bar: e.g. revenue counting neither draft nor cancelled invoices. Sent to Go's
// aggregate as filter/in/nin params, and applied the same way to the fetched
// page when the tile aggregates client-side.

export type TileFilterOp = 'eq' | 'neq' | 'in' | 'nin'
export interface TileFilter {
  field: string
  op: TileFilterOp
  values: string[]
}

const OPS: TileFilterOp[] = ['eq', 'neq', 'in', 'nin']

/** The tile config's well-formed filters (anything else is dropped). */
export function tileFilters(config: unknown): TileFilter[] {
  const raw = (config as { filters?: unknown } | null)?.filters
  if (!Array.isArray(raw)) return []
  return raw.flatMap((f): TileFilter[] => {
    const { field, op, values } = (f ?? {}) as Partial<TileFilter>
    if (typeof field !== 'string' || !field || !OPS.includes(op as TileFilterOp) || !Array.isArray(values)) return []
    const vals = values.filter((v): v is string => typeof v === 'string' && v !== '')
    return vals.length > 0 ? [{ field, op: op as TileFilterOp, values: vals }] : []
  })
}

/** The filters as list params: eq/in → in[], neq/nin → nin[]. */
export function tileListOptions(filters: TileFilter[]): EntityListOptions | undefined {
  if (filters.length === 0) return undefined
  const out: EntityListOptions = {}
  for (const f of filters) {
    const key = f.op === 'eq' || f.op === 'in' ? 'in' : 'nin'
    const values = f.op === 'eq' || f.op === 'neq' ? f.values.slice(0, 1) : f.values
    out[key] = { ...out[key], [f.field]: values }
  }
  return out
}

/** Client-side twin of tileListOptions (NULL/'' pass a "not" filter, like Go). */
export function matchesTileFilters(record: Record<string, unknown>, filters: TileFilter[]): boolean {
  return filters.every((f) => {
    const values = f.op === 'eq' || f.op === 'neq' ? f.values.slice(0, 1) : f.values
    const v = record[f.field]
    const hit = v != null && values.includes(String(v))
    return f.op === 'eq' || f.op === 'in' ? hit : !hit
  })
}
