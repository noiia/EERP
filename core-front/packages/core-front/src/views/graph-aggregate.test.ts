import { describe, expect, it } from 'vitest'
import {
  calcKeysIn,
  expandCalcFormula,
  seriesFromCells,
  slicesFromCells,
  expandByChildren,
  evalFormula,
  withCalculatedFields,
  aggregate,
  bucketKey,
  MAX_PIE_SLICES,
  niceRange,
  niceTicks,
  outlierFences,
  OTHER_LABEL,
  pieSlices,
  selectionSlices,
  statValue,
  toNumber,
  xyPoints,
  xySeries,
} from './graph-aggregate'

describe('toNumber', () => {
  it('accepts a finite number as-is', () => {
    expect(toNumber(42)).toBe(42)
    expect(toNumber(-3.5)).toBe(-3.5)
  })
  it('parses a numeric string', () => {
    expect(toNumber('42')).toBe(42)
    expect(toNumber('  3.5  ')).toBe(3.5)
  })
  it('rejects non-numeric, NaN, Infinity, null, undefined, empty string', () => {
    expect(toNumber('abc')).toBeNull()
    expect(toNumber('')).toBeNull()
    expect(toNumber(NaN)).toBeNull()
    expect(toNumber(Infinity)).toBeNull()
    expect(toNumber(null)).toBeNull()
    expect(toNumber(undefined)).toBeNull()
  })
})

describe('aggregate', () => {
  it('count is the length, ignoring values', () => {
    expect(aggregate([1, 2, 3], 'count')).toBe(3)
    expect(aggregate([], 'count')).toBe(0)
  })
  it('sum adds', () => {
    expect(aggregate([1, 2, 3], 'sum')).toBe(6)
    expect(aggregate([], 'sum')).toBe(0)
  })
  it('avg and mean are the same math', () => {
    expect(aggregate([1, 2, 3, 4], 'avg')).toBe(2.5)
    expect(aggregate([1, 2, 3, 4], 'mean')).toBe(2.5)
    expect(aggregate([], 'mean')).toBe(0)
  })
  it('median sorts for the real middle value, odd count', () => {
    expect(aggregate([5, 1, 3], 'median')).toBe(3)
  })
  it('median averages the two middles on an even count', () => {
    expect(aggregate([1, 2, 3, 4], 'median')).toBe(2.5)
  })
  it('median is unaffected by input order (proves it sorts, not indexes blindly)', () => {
    expect(aggregate([100, 1, 2, 3, 4], 'median')).toBe(3)
  })
  it('median of empty is 0', () => {
    expect(aggregate([], 'median')).toBe(0)
  })
})

describe('bucketKey', () => {
  it('day returns the date unchanged', () => {
    expect(bucketKey('2024-03-15', 'day')).toBe('2024-03-15')
  })
  it('month truncates to year-month', () => {
    expect(bucketKey('2024-03-15', 'month')).toBe('2024-03')
  })
  it('week buckets to that week\'s Monday', () => {
    // 2024-03-15 is a Friday; Monday of that week is 2024-03-11.
    expect(bucketKey('2024-03-15', 'week')).toBe('2024-03-11')
    // A Monday buckets to itself.
    expect(bucketKey('2024-03-11', 'week')).toBe('2024-03-11')
    // A Sunday belongs to the PRECEDING Monday's week, not the next one.
    expect(bucketKey('2024-03-17', 'week')).toBe('2024-03-11')
  })
  it('handles a week bucket that crosses a month boundary', () => {
    // 2024-03-01 is a Friday; that week's Monday is 2024-02-26.
    expect(bucketKey('2024-03-01', 'week')).toBe('2024-02-26')
  })
  it('returns null for a non-date string', () => {
    expect(bucketKey('not-a-date', 'day')).toBeNull()
    expect(bucketKey('', 'month')).toBeNull()
  })
})

interface Deal {
  id: string
  closed_at?: string | null
  amount?: number | null
  status?: string | null
}

describe('xyPoints', () => {
  const records: Deal[] = [
    { id: '1', closed_at: '2024-01-05', amount: 100 },
    { id: '2', closed_at: '2024-01-20', amount: 50 },
    { id: '3', closed_at: '2024-02-10', amount: 200 },
    { id: '4', closed_at: null, amount: 999 }, // no date -> skipped
    { id: '5', closed_at: '2024-02-11', amount: null }, // no y value -> skipped
  ]

  it('buckets and aggregates yField per xField bucket, sorted chronologically', () => {
    expect(
      xyPoints(records, { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' }),
    ).toEqual([
      { bucket: '2024-01', value: 150 },
      { bucket: '2024-02', value: 200 },
    ])
  })

  it('supports avg and count aggregates', () => {
    expect(
      xyPoints(records, { xField: 'closed_at', yField: 'amount', aggregate: 'avg', bucket: 'month' }),
    ).toEqual([
      { bucket: '2024-01', value: 75 },
      { bucket: '2024-02', value: 200 },
    ])
    expect(
      xyPoints(records, { xField: 'closed_at', yField: 'amount', aggregate: 'count', bucket: 'month' }),
    ).toEqual([
      { bucket: '2024-01', value: 2 },
      { bucket: '2024-02', value: 1 },
    ])
  })

  it('skips records with no date or no numeric y value', () => {
    const points = xyPoints(records, { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'day' })
    expect(points.reduce((n, p) => n + p.value, 0)).toBe(350) // 100+50+200, never 999
  })

  it('returns an empty array when nothing matches', () => {
    expect(xyPoints([], { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'day' })).toEqual([])
  })
})

describe('xySeries', () => {
  const records: Deal[] = [
    { id: '1', closed_at: '2024-01-05', amount: 100, status: 'won' },
    { id: '2', closed_at: '2024-01-20', amount: 50, status: 'lost' },
    { id: '3', closed_at: '2024-02-10', amount: 200, status: 'won' },
    { id: '4', closed_at: '2024-02-11', amount: 999, status: null }, // no series value -> skipped
  ]

  it('with no seriesField, returns a single implicit series identical to xyPoints', () => {
    const result = xySeries(records, { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' })
    expect(result).toEqual([
      {
        label: '',
        points: xyPoints(records, { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' }),
      },
    ])
  })

  it('with a seriesField, splits into one series per distinct value, each independently aggregated', () => {
    const result = xySeries(records, {
      xField: 'closed_at',
      yField: 'amount',
      seriesField: 'status',
      aggregate: 'sum',
      bucket: 'month',
    })
    expect(result).toEqual([
      { label: 'lost', points: [{ bucket: '2024-01', value: 50 }] },
      { label: 'won', points: [{ bucket: '2024-01', value: 100 }, { bucket: '2024-02', value: 200 }] },
    ])
  })

  it('skips records with no value in seriesField, never a phantom series', () => {
    const result = xySeries(records, {
      xField: 'closed_at',
      yField: 'amount',
      seriesField: 'status',
      aggregate: 'count',
      bucket: 'month',
    })
    expect(result.every((s) => s.label !== '' && s.label !== 'null')).toBe(true)
  })
})

describe('niceTicks', () => {
  it('returns [0] for a non-positive max', () => {
    expect(niceTicks(0)).toEqual([0])
    expect(niceTicks(-5)).toEqual([0])
  })

  it('picks round (1/2/5 × 10^n) steps, starting at 0, covering max', () => {
    const ticks = niceTicks(4)
    expect(ticks[0]).toBe(0)
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]! - ticks[i - 1]!).toBeCloseTo(ticks[1]! - ticks[0]!)
    }
  })

  it('scales sensibly for a much larger max, staying within a handful of ticks', () => {
    const ticks = niceTicks(9500)
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(9500)
    expect(ticks.length).toBeLessThanOrEqual(6)
  })
})

describe('niceRange', () => {
  it('never ends below the max (4.4 used to stop at 4, drawing the top point off the chart)', () => {
    const ticks = niceRange(0, 4.4)
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(4.4)
    expect(niceTicks(4.4)[niceTicks(4.4).length - 1]).toBeGreaterThanOrEqual(4.4)
  })

  it('covers negative values and always includes zero', () => {
    const ticks = niceRange(-35, 120)
    expect(ticks[0]).toBeLessThanOrEqual(-35)
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(120)
    expect(ticks).toContain(0)
    expect(niceRange(50, 80)[0]).toBe(0)
  })

  it('returns [0] for an all-zero range', () => {
    expect(niceRange(0, 0)).toEqual([0])
  })
})

describe('outlierFences', () => {
  it('flags only values far from the rest', () => {
    const { low, high } = outlierFences([100, 120, 90, 110, 105, 95, 100000])
    expect(high).toBeLessThan(100000)
    expect(high).toBeGreaterThan(120)
    expect(low).toBeLessThan(90)
  })

  it('flags nothing under 4 values, or when every value is equal', () => {
    expect(outlierFences([1, 2, 1000])).toEqual({ low: -Infinity, high: Infinity })
    expect(outlierFences([0, 0, 0, 0, 1000])).toEqual({ low: -Infinity, high: Infinity })
  })

  it('keeps a small wobble around a flat line inside the fences', () => {
    const { low, high } = outlierFences([50, 50, 50, 50, 51, 49])
    expect(low).toBeLessThan(49)
    expect(high).toBeGreaterThan(51)
  })
})

describe('pieSlices', () => {
  const records: Deal[] = [
    { id: '1', status: 'open', amount: 100 },
    { id: '2', status: 'open', amount: 50 },
    { id: '3', status: 'won', amount: 200 },
    { id: '4', status: null, amount: 10 }, // no group value -> skipped
  ]

  it('sizes slices by record count per group, displayValue equal to count with no valueField', () => {
    expect(pieSlices(records, { groupByField: 'status' })).toEqual([
      { label: 'open', count: 2, displayValue: 2 },
      { label: 'won', count: 1, displayValue: 1 },
    ])
  })

  it('a valueField only changes displayValue (the tooltip) — slice SIZE stays count-based', () => {
    // 'won' has the bigger amount SUM (200 vs 150) but FEWER records (1 vs 2) —
    // sizing must follow record count, so 'open' (count 2) sorts/sizes first,
    // not 'won'. This is the exact bug report this test guards against: two
    // groups with one record each must always render as EQUAL slices, no
    // matter how their valueField sums compare.
    expect(pieSlices(records, { groupByField: 'status', valueField: 'amount' })).toEqual([
      { label: 'open', count: 2, displayValue: 150 },
      { label: 'won', count: 1, displayValue: 200 },
    ])
  })

  it('two groups with one record each are exactly equal-sized slices, regardless of their valueField values', () => {
    const twoCompanies: Deal[] = [
      { id: '1', status: 'Acme', amount: 3 },
      { id: '2', status: 'Michel Corp.', amount: 2 },
    ]
    const slices = pieSlices(twoCompanies, { groupByField: 'status', valueField: 'amount' })
    expect(slices.map((s) => s.count)).toEqual([1, 1])
    // The differing amounts still show up as the displayed (tooltip) value.
    expect(slices.find((s) => s.label === 'Acme')?.displayValue).toBe(3)
    expect(slices.find((s) => s.label === 'Michel Corp.')?.displayValue).toBe(2)
  })

  it('sorts slices descending by count', () => {
    const slices = pieSlices(records, { groupByField: 'status', valueField: 'amount' })
    expect(slices[0]?.label).toBe('open')
  })

  it('folds groups past MAX_PIE_SLICES into one OTHER_LABEL slice, keeping the largest COUNTS individually', () => {
    const many: Deal[] = []
    for (let i = 0; i < MAX_PIE_SLICES + 3; i++) {
      // Group i has (i + 1) records — distinct counts, so "largest kept" is
      // meaningful (unlike all-equal-count groups, where sort order would
      // just reflect insertion order).
      for (let j = 0; j <= i; j++) {
        many.push({ id: `${i}-${j}`, status: `g${i}` })
      }
    }
    const slices = pieSlices(many, { groupByField: 'status' })
    expect(slices).toHaveLength(MAX_PIE_SLICES)
    expect(slices[slices.length - 1]?.label).toBe(OTHER_LABEL)
    // 11 groups with counts 1..11. Top (MAX_PIE_SLICES - 1) = 7 kept
    // individually (counts 11..5), the remaining 4 smallest (counts 4,3,2,1)
    // fold together = 10.
    expect(slices[slices.length - 1]?.count).toBe(10)
  })
})

describe('statValue', () => {
  const records: Deal[] = [
    { id: '1', amount: 10 },
    { id: '2', amount: 20 },
    { id: '3', amount: 30 },
    { id: '4', amount: null },
  ]

  it('count ignores the field entirely — every record counts', () => {
    expect(statValue(records, { field: 'amount', aggregate: 'count' })).toBe(4)
  })

  it('mean/median/sum skip non-numeric values', () => {
    expect(statValue(records, { field: 'amount', aggregate: 'sum' })).toBe(60)
    expect(statValue(records, { field: 'amount', aggregate: 'mean' })).toBe(20)
    expect(statValue(records, { field: 'amount', aggregate: 'median' })).toBe(20)
  })
})

describe('calculated fields', () => {
  it('evaluates precedence, parentheses, unary minus and literals', () => {
    expect(evalFormula('rent - loan * 2', { rent: 10, loan: 3 })).toBe(4)
    expect(evalFormula('(rent - loan) * 2 + 0.5', { rent: 10, loan: 3 })).toBe(14.5)
    expect(evalFormula('-rent', { rent: 4 })).toBe(-4)
  })
  it('reads unknown identifiers, division by zero and junk as 0', () => {
    expect(evalFormula('gone + 1', {})).toBe(1)
    expect(evalFormula('5 / zero', { zero: 0 })).toBe(0)
    expect(evalFormula('', {})).toBe(0)
  })
  it('adds live fields and zero-fills referenced-but-deleted ones', () => {
    const fields = [{ id: '1', key: 'calc_profit', label: 'Profit', formula: 'rent - loan', roles: [] }]
    const out = withCalculatedFields([{ rent: 10, loan: 4 }], fields, ['calc_profit', 'calc_gone'])
    expect(out).toEqual([{ rent: 10, loan: 4, calc_profit: 6, calc_gone: 0 }])
    expect(calcKeysIn([{ yField: 'calc_gone', yFields: ['calc_a1'] }]).sort()).toEqual(['calc_a1', 'calc_gone'])
  })
  it('draws one line per yField', () => {
    const recs = [{ d: '2026-01-05', a: 1, b: 2 }]
    const s = xySeries(recs, { xField: 'd', yField: 'a', yFields: ['a', 'b'], aggregate: 'sum', bucket: 'month' })
    expect(s.map((x) => x.points[0]!.value)).toEqual([1, 2])
  })
})

describe('expandByChildren', () => {
  const props = [{ id: 'p1', loan: 100 }, { id: 'p2', loan: 5 }]
  const rows = [
    { id: 'r1', pid: 'p1', at: '2026-01-05T08:00:00Z', rent: 10 },
    { id: 'r2', pid: 'p1', at: '2026-01-05T17:00:00Z', rent: 12 },
    { id: 'r3', pid: 'p1', at: '2026-02-05T08:00:00Z', rent: 11 },
  ]
  it('emits one row per child, child values win, parent id kept, childless parents drop', () => {
    const out = expandByChildren(props, rows, 'pid', { dateField: 'at', lastPerDay: false })
    expect(out.map((r) => [r.id, (r as Record<string, unknown>).rent, r.loan])).toEqual([
      ['p1', 10, 100], ['p1', 12, 100], ['p1', 11, 100],
    ])
  })
  it('keeps only the latest child per day when lastPerDay', () => {
    const out = expandByChildren(props, rows, 'pid', { dateField: 'at', lastPerDay: true })
    expect(out.map((r) => (r as Record<string, unknown>).rent)).toEqual([12, 11])
  })
})

describe('expandCalcFormula', () => {
  const fields = [
    { id: '1', key: 'calc_tax', label: 'Tax', formula: 'total - subtotal', roles: [] },
    { id: '2', key: 'calc_rate', label: 'Rate', formula: 'calc_tax / subtotal * 100', roles: [] },
    { id: '3', key: 'calc_loop', label: 'Loop', formula: 'calc_later + 1', roles: [] },
    { id: '4', key: 'calc_later', label: 'Later', formula: 'calc_loop * 2', roles: [] },
  ]

  it('leaves a plain column untouched', () => {
    expect(expandCalcFormula('total', fields)).toBe('total')
  })

  it('inlines earlier calc fields recursively, parenthesized', () => {
    expect(expandCalcFormula('calc_rate', fields)).toBe('(total - subtotal) / subtotal * 100')
  })

  it('reads a later or missing calc field as 0, like withCalculatedFields (no cycles)', () => {
    expect(expandCalcFormula('calc_loop', fields)).toBe('0 + 1')
    expect(expandCalcFormula('calc_later', fields)).toBe('(0 + 1) * 2')
    expect(expandCalcFormula('calc_gone', fields)).toBe('0')
  })

  it('evaluates to the same number client-side as the expanded server formula would', () => {
    const record = { total: 120, subtotal: 100 }
    const [withCalc] = withCalculatedFields([record], fields, [])
    expect(evalFormula(expandCalcFormula('calc_rate', fields), record)).toBe((withCalc as Record<string, number>).calc_rate)
  })
})

describe('seriesFromCells / slicesFromCells', () => {
  it('builds one sorted series per group, points in bucket order', () => {
    expect(
      seriesFromCells([
        { x: '2026-02', group: 'paid', value: 2, count: 1 },
        { x: '2026-01', group: 'paid', value: 1, count: 1 },
        { x: '2026-01', group: 'draft', value: 5, count: 1 },
      ]),
    ).toEqual([
      { label: 'draft', points: [{ bucket: '2026-01', value: 5 }] },
      { label: 'paid', points: [{ bucket: '2026-01', value: 1 }, { bucket: '2026-02', value: 2 }] },
    ])
  })

  it('uses one unnamed series when the request had no group', () => {
    expect(seriesFromCells([{ x: '2026-01', value: 3, count: 2 }])).toEqual([
      { label: '', points: [{ bucket: '2026-01', value: 3 }] },
    ])
  })

  it('sizes slices by row count, shows the summed value, folds past the palette', () => {
    const cells = Array.from({ length: 10 }, (_, i) => ({ group: `g${i}`, value: i * 10, count: 10 - i }))
    const slices = slicesFromCells(cells, true)
    expect(slices).toHaveLength(MAX_PIE_SLICES)
    expect(slices[0]).toEqual({ label: 'g0', count: 10, displayValue: 0 })
    expect(slices.at(-1)).toEqual({ label: OTHER_LABEL, count: 3 + 2 + 1, displayValue: 70 + 80 + 90 })
    expect(slicesFromCells([{ group: 'a', value: 9, count: 4 }], false)).toEqual([{ label: 'a', count: 4, displayValue: 4 }])
  })
})

describe('selectionSlices', () => {
  const options = ['delay', 'cost', 'quality']
  const palette = ['#a', '#b', '#c', '#d']
  const label = (o: string) => o.toUpperCase()

  it('orders by option, keeps each option its own color and labels it', () => {
    const slices = pieSlices(
      [{ i: 'quality' }, { i: 'quality' }, { i: 'cost' }, { i: '' }, { i: null }],
      { groupByField: 'i' },
    )
    expect(selectionSlices(slices, options, label, palette)).toEqual([
      { label: 'COST', count: 1, displayValue: 1, color: '#b' },
      { label: 'QUALITY', count: 2, displayValue: 2, color: '#c' },
    ])
  })

  it('puts unknown values last, untouched, and is empty for no slices', () => {
    const slices = [
      { label: 'other', count: 5, displayValue: 5 },
      { label: 'delay', count: 1, displayValue: 1 },
    ]
    expect(selectionSlices(slices, options, label, palette)).toEqual([
      { label: 'DELAY', count: 1, displayValue: 1, color: '#a' },
      { label: 'other', count: 5, displayValue: 5 },
    ])
    expect(selectionSlices([], options, label, palette)).toEqual([])
  })
})
