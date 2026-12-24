import type { GridSortModel } from '@mui/x-data-grid'
import { isVirtualRelation, type FieldDescriptor } from './descriptor'

// A list's header sort goes to Go as `order=` (ADR-032: a page of a big table
// must be sorted over every matching row, not just the rows on screen). A
// many2one sorts by its related record's label (`col:table.label`, which Go
// falls back to the raw id for when the caller can't list that table).

/** Whether Go can sort by this field: a real column of the record. */
export function isServerSortable(field: FieldDescriptor): boolean {
  return (
    !isVirtualRelation(field) &&
    field.store !== false &&
    !field.compute &&
    field.type !== 'address' &&
    field.type !== 'distance' &&
    field.type !== 'geo' &&
    field.type !== 'totals'
  )
}

/** The `order=` term for one field, without its direction. */
export function sortTerm(field: FieldDescriptor): string {
  if (field.type === 'relation' && field.relation?.kind === 'many2one') {
    return `${field.name}:${field.relation.entity}.${field.relation.labelField ?? 'name'}`
  }
  return field.name
}

/** The grid's sort model as an `order=` value, or undefined for no sort. */
export function orderFromSortModel(
  model: GridSortModel,
  fields: ReadonlyMap<string, FieldDescriptor>,
): string | undefined {
  const terms = model.flatMap((item) => {
    const field = fields.get(item.field)
    if (!field || !item.sort || !isServerSortable(field)) return []
    return [`${item.sort === 'desc' ? '-' : ''}${sortTerm(field)}`]
  })
  return terms.length > 0 ? terms.join(',') : undefined
}

/** The URL's `order=` back into a grid sort model (labels dropped, unknown fields ignored). */
export function sortModelFromOrder(
  order: string | null | undefined,
  fields: ReadonlyMap<string, FieldDescriptor>,
): GridSortModel {
  if (!order) return []
  return order.split(',').flatMap((raw) => {
    const desc = raw.startsWith('-')
    const name = (desc ? raw.slice(1) : raw).split(':')[0]
    return fields.has(name) ? [{ field: name, sort: desc ? ('desc' as const) : ('asc' as const) }] : []
  })
}
