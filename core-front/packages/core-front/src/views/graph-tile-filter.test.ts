import { describe, expect, it } from 'vitest'
import { matchesTileFilters, tileFilters, tileListOptions } from './graph-tile-filter'

describe('graph tile filters', () => {
  const filters = tileFilters({
    filters: [
      { field: 'status', op: 'nin', values: ['draft', 'cancelled'] },
      { field: 'kind', op: 'eq', values: ['a', 'b'] },
      { field: 'x', op: 'bogus', values: ['1'] },
      { field: 'y', op: 'in', values: [] },
    ],
  })

  it('keeps only well-formed filters', () => {
    expect(filters.map((f) => f.field)).toEqual(['status', 'kind'])
    expect(tileFilters(null)).toEqual([])
  })

  it('maps to in/nin params, eq and neq on their first value', () => {
    expect(tileListOptions(filters)).toEqual({ nin: { status: ['draft', 'cancelled'] }, in: { kind: ['a'] } })
    expect(tileListOptions([{ field: 's', op: 'neq', values: ['x', 'y'] }])).toEqual({ nin: { s: ['x'] } })
    expect(tileListOptions([])).toBeUndefined()
  })

  it('matches records like Go does', () => {
    expect(matchesTileFilters({ status: 'paid', kind: 'a' }, filters)).toBe(true)
    expect(matchesTileFilters({ status: 'draft', kind: 'a' }, filters)).toBe(false)
    expect(matchesTileFilters({ status: null, kind: 'a' }, filters)).toBe(true)
    expect(matchesTileFilters({ status: 'paid', kind: 'b' }, filters)).toBe(false)
  })
})
