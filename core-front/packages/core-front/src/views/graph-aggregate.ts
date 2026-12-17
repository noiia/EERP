// Pure aggregate/bucket math for Graph widgets (docs/roadmaps/list-view-modes.md,
// Phase 5). No React, no rendering — kept separate so the numbers are testable
// without mounting anything, and so widget components stay thin dispatchers
// over these functions.

export type NumericAggregate = 'sum' | 'avg' | 'mean' | 'count'
export type FullAggregate = NumericAggregate | 'median'

/** Coerce a record field value to a finite number, or null if it isn't one
 * (missing, non-numeric text, NaN/Infinity). */
export function toNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * sum / avg(=mean) / count / median over a list of numbers. Median SORTS for a
 * real middle value (or the average of the two middles on an even count) —
 * never an approximation (the roadmap's Phase 5 prompt calls this out
 * explicitly). Empty input aggregates to 0 for every kind except count.
 */
export function aggregate(values: number[], kind: FullAggregate): number {
  switch (kind) {
    case 'count':
      return values.length
    case 'sum':
      return values.reduce((a, b) => a + b, 0)
    case 'avg':
    case 'mean':
      return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length
    case 'median': {
      if (values.length === 0) return 0
      const sorted = [...values].sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
    }
  }
}

export type BucketGranularity = 'day' | 'week' | 'month'

/**
 * Local-time bucket key for a stored 'YYYY-MM-DD' date value. Deliberately
 * NEVER `new Date('YYYY-MM-DD')` (parses as UTC midnight — the classic
 * off-by-one-local-day bug this codebase's Calendar renderer already avoids;
 * see the roadmap's Pitfalls). Returns null for a value that isn't a plain
 * date string — the caller skips it rather than guessing.
 * 'week' buckets to that ISO-ish week's Monday (a grouping key, not a full
 * ISO-8601 week-number implementation — see the roadmap's Pitfalls).
 */
export function bucketKey(value: string, granularity: BucketGranularity): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  if (granularity === 'day') return `${y}-${match[2]}-${match[3]}`
  if (granularity === 'month') return `${y}-${match[2]}`
  const date = new Date(y, m - 1, d)
  const dow = date.getDay() // 0=Sun..6=Sat
  date.setDate(date.getDate() + ((dow === 0 ? -6 : 1) - dow)) // back to Monday
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export interface XyPoint {
  bucket: string
  value: number
}

/** xy widget config: one point per bucket of `xField`, `yField` aggregated
 * within it. Records missing either field, or whose `xField` isn't a plain
 * date string, are skipped (not zero-filled). */
export function xyPoints<T>(
  records: T[],
  config: { xField: string; yField: string; aggregate: NumericAggregate; bucket: BucketGranularity },
): XyPoint[] {
  const groups = new Map<string, number[]>()
  for (const record of records) {
    const rawX = (record as Record<string, unknown>)[config.xField]
    if (typeof rawX !== 'string') continue
    const key = bucketKey(rawX, config.bucket)
    if (key == null) continue
    const y = toNumber((record as Record<string, unknown>)[config.yField])
    if (y == null) continue
    const bucketValues = groups.get(key) ?? []
    bucketValues.push(y)
    groups.set(key, bucketValues)
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) // 'YYYY-MM[-DD]' sorts chronologically as text
    .map(([bucket, values]) => ({ bucket, value: aggregate(values, config.aggregate) }))
}

/** bar widget config: side-by-side bars per bucket ('grouped'), or one bar per
 * bucket split into stacked segments, one per series ('stacked'). Purely a
 * layout choice — `xySeries()` produces the same data either way. */
export type BarMode = 'grouped' | 'stacked'

export interface XySeries {
  /** Empty string for the implicit single-series case (no `seriesField`) —
   * callers treat an empty label as "don't show a legend", not a real group. */
  label: string
  points: XyPoint[]
}

/**
 * Like `xyPoints`, but splits `records` into one series per distinct value of
 * `seriesField` first (e.g. a status column), aggregating each independently
 * — a multi-line chart, one color per value. Records with no value in
 * `seriesField` are skipped, same posture as `pieSlices`' `groupByField`. No
 * `seriesField` ⇒ a single implicit series (empty label), identical to
 * calling `xyPoints` directly.
 */
export function xySeries<T>(
  records: T[],
  config: {
    xField: string
    yField: string
    aggregate: NumericAggregate
    bucket: BucketGranularity
    seriesField?: string
    /** Several Y fields = several lines on the same chart (ignored when
     * `seriesField` is set — one split dimension at a time). */
    yFields?: string[]
    yLabels?: Record<string, string>
  },
): XySeries[] {
  if (!config.seriesField && config.yFields && config.yFields.length > 1) {
    return config.yFields.map((y) => ({
      label: config.yLabels?.[y] ?? y,
      points: xyPoints(records, { ...config, yField: y }),
    }))
  }
  if (!config.seriesField) {
    return [{ label: '', points: xyPoints(records, config) }]
  }
  const seriesField = config.seriesField
  const groups = new Map<string, T[]>()
  for (const record of records) {
    const raw = (record as Record<string, unknown>)[seriesField]
    if (raw == null || raw === '') continue
    const label = String(raw)
    const group = groups.get(label) ?? []
    group.push(record)
    groups.set(label, group)
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([label, groupRecords]) => ({ label, points: xyPoints(groupRecords, config) }))
}

export interface PieSlice {
  label: string
  /** Slice SIZE — always the record COUNT for this group. Two groups with the
   * same number of records always render as equally-sized slices, regardless
   * of `valueField` — grouping is a categorical split, not a value-weighted
   * one (a company with one $3 deal and a company with one $2 deal are each
   * "one company," not "3 parts vs 2 parts" of the pie). */
  count: number
  /** What the tooltip shows: `valueField`'s SUM for this group when
   * configured, otherwise the same as `count` (nothing else to show). Purely
   * a display annotation — never affects slice size. */
  displayValue: number
  /** The slice's own `#rrggbb` (a color group), over the categorical palette. */
  color?: string
}

/** Sentinel label for the folded "everything past the palette's slot count"
 * slice — never a real group value, so widgets can localize it at render
 * time without guessing whether a group happens to be named "Other". */
export const OTHER_LABEL = ' other'

/** The categorical palette has this many hue slots (docs/roadmaps/
 * list-view-modes.md cites dataviz's validated 8-hue palette) — a 9th
 * distinct group folds into OTHER_LABEL rather than reusing a hue. */
export const MAX_PIE_SLICES = 8

/**
 * pie widget config: one EQUALLY-SIZED-BY-DEFAULT slice per distinct
 * `groupByField` value — size is always the group's record count, so a pie
 * is always "what share of records fall in each group," never accidentally
 * value-weighted. `valueField` (optional) adds a displayed SUM per slice
 * (the tooltip), independent of sizing — picking one field to group by and a
 * different field to also show never secretly changes which slice is
 * bigger. Slices beyond MAX_PIE_SLICES-1 fold into one OTHER_LABEL slice,
 * ranked by count so the folded slices are always the smallest groups.
 */
export function pieSlices<T>(records: T[], config: { groupByField: string; valueField?: string }): PieSlice[] {
  const groups = new Map<string, { count: number; sum: number }>()
  for (const record of records) {
    const raw = (record as Record<string, unknown>)[config.groupByField]
    if (raw == null || raw === '') continue
    const label = String(raw)
    const entry = groups.get(label) ?? { count: 0, sum: 0 }
    entry.count += 1
    if (config.valueField) {
      const v = toNumber((record as Record<string, unknown>)[config.valueField])
      if (v != null) entry.sum += v
    }
    groups.set(label, entry)
  }
  return foldPieSlices(
    Array.from(groups.entries()).map(([label, { count, sum }]) => ({
      label,
      count,
      displayValue: config.valueField ? sum : count,
    })),
  )
}

/** Sort slices by count (largest first) and fold everything past
 * MAX_PIE_SLICES-1 into one OTHER_LABEL slice — shared by the client-side
 * pieSlices and the server-aggregated path. */
function foldPieSlices(input: PieSlice[]): PieSlice[] {
  const slices = [...input].sort((a, b) => b.count - a.count)
  if (slices.length <= MAX_PIE_SLICES) return slices
  const kept = slices.slice(0, MAX_PIE_SLICES - 1)
  const folded = slices.slice(MAX_PIE_SLICES - 1)
  const foldedCount = folded.reduce((total, s) => total + s.count, 0)
  const foldedDisplay = folded.reduce((total, s) => total + s.displayValue, 0)
  return [...kept, { label: OTHER_LABEL, count: foldedCount, displayValue: foldedDisplay }]
}

/** A pie grouped by a selection field: slices in the field's option order,
 * each colored by its option's index (so a value keeps its hue whatever the
 * counts) and labeled with its selection label; unknown values and the folded
 * slice go last, keeping the palette's index order. */
export function selectionSlices(
  slices: PieSlice[],
  options: readonly string[],
  labelOf: (option: string) => string,
  palette: readonly string[],
): PieSlice[] {
  const rank = (s: PieSlice) => {
    const i = options.indexOf(s.label)
    return i < 0 ? options.length : i
  }
  return [...slices]
    .sort((a, b) => rank(a) - rank(b))
    .map((s) => {
      const i = options.indexOf(s.label)
      return i < 0 ? s : { ...s, label: labelOf(s.label), color: palette[i % palette.length] }
    })
}

/** stat widget config: one aggregate over `field` (or record count, for
 * `count`, which ignores `field` entirely — "how many records" needs no
 * field). Non-numeric values are skipped for mean/median/sum, same as xy/pie. */
export function statValue<T>(records: T[], config: { field: string; aggregate: FullAggregate }): number {
  if (config.aggregate === 'count') return records.length
  const values = records
    .map((r) => toNumber((r as Record<string, unknown>)[config.field]))
    .filter((v): v is number => v != null)
  return aggregate(values, config.aggregate)
}

/**
 * "Nice" (1/2/5 × 10^n) Y-axis tick values from 0 up to at least `max`,
 * aiming for roughly `targetCount` gridlines — the same rounding families
 * every off-the-shelf chart axis uses, so ticks read as 0/1/2/3/4 or
 * 0/5/10/15/20, never 0/1.37/2.74/…. `max <= 0` still returns a single [0]
 * tick rather than dividing by zero.
 */
export function niceTicks(max: number, targetCount = 4): number[] {
  if (max <= 0) return [0]
  return niceRange(0, max, targetCount)
}

/**
 * "Nice" ticks covering the whole of [min, max] — zero always included, the
 * last tick never below `max` nor the first above `min`, so every value inside
 * the range lands inside the drawn axis (rounding the end down used to leave
 * the highest points above the chart).
 */
export function niceRange(min: number, max: number, targetCount = 4): number[] {
  const lo = Math.min(0, min)
  const hi = Math.max(0, max)
  if (hi - lo <= 0) return [0]
  const roughStep = (hi - lo) / targetCount
  const magnitude = 10 ** Math.floor(Math.log10(roughStep))
  const residual = roughStep / magnitude
  const step = (residual > 5 ? 10 : residual > 2 ? 5 : residual > 1 ? 2 : 1) * magnitude
  const first = Math.floor(lo / step + 1e-9)
  const last = Math.ceil(hi / step - 1e-9)
  const ticks: number[] = []
  for (let i = first; i <= last; i++) ticks.push(Math.round(i * step * 1e6) / 1e6 || 0)
  return ticks
}

/** Tukey fence multiplier: 3 × IQR is the conventional "far out" threshold. */
const OUTLIER_FENCE = 3

/**
 * The range a chart's axis should cover so that a few values far from the
 * rest don't squash every other value against one edge: values outside
 * [low, high] are outliers (Tukey's far-out fences, 3 × IQR beyond the
 * quartiles). Under 4 values there is no meaningful spread, so nothing is an
 * outlier. With a zero IQR (most values equal) the fence falls back to the
 * quartile's own magnitude, so a small wobble around a flat line stays inside.
 * A value must also lie more than one axis span beyond the others (below).
 */
export function outlierFences(values: number[]): { low: number; high: number } {
  const none = { low: -Infinity, high: Infinity }
  if (values.length < 4) return none
  const sorted = [...values].sort((a, b) => a - b)
  const q = (p: number) => {
    const i = (sorted.length - 1) * p
    const lo = Math.floor(i)
    return sorted[lo]! + (sorted[Math.ceil(i)]! - sorted[lo]!) * (i - lo)
  }
  const q1 = q(0.25)
  const q3 = q(0.75)
  const spread = q3 - q1 || Math.max(Math.abs(q1), Math.abs(q3))
  if (spread === 0) return none
  const tukeyLow = q1 - OUTLIER_FENCE * spread
  const tukeyHigh = q3 + OUTLIER_FENCE * spread
  // Far in the statistical sense isn't enough: a value is only worth cropping
  // when showing it would at least double the (zero-inclusive) axis the other
  // values need — 40 below a 0–120 axis just extends it a little.
  const inliers = sorted.filter((v) => v >= tukeyLow && v <= tukeyHigh)
  const lo = Math.min(0, inliers[0]!)
  const hi = Math.max(0, inliers[inliers.length - 1]!)
  const span = hi - lo
  return { low: Math.min(tukeyLow, lo - span), high: Math.max(tukeyHigh, hi + span) }
}

// ── Calculated (chart-only) fields ───────────────────────────────────────

/** A calculated field as the GraphOps API returns it. */
export interface CalcField {
  id: string
  key: string
  label: string
  formula: string
  roles: string[]
  dated?: boolean
}

/** Keys a calculated field's key must match (mirrors the Go keyPattern). */
export const CALC_KEY_PREFIX = 'calc_'

/**
 * Evaluate an infix formula (+ - * / parentheses, unary minus, number
 * literals, identifiers looked up in `values`). Hand-rolled recursive descent
 * — never eval/Function, the formula is user-authored text. An unknown
 * identifier reads as 0 (that is how a deleted calculated field "becomes 0"
 * everywhere it was used); division by zero and a malformed formula read as 0.
 */
export function evalFormula(formula: string, values: Record<string, number>): number {
  const tokens = formula.match(/\d+\.?\d*|\.\d+|[A-Za-z_]\w*|[-+*/()]/g) ?? []
  let i = 0
  const primary = (): number => {
    const tok = tokens[i++]
    if (tok === undefined) return 0
    if (tok === '(') {
      const v = expr()
      if (tokens[i] === ')') i++
      return v
    }
    if (tok === '-') return -primary()
    if (tok === '+') return primary()
    if (/^[\d.]/.test(tok)) return Number(tok)
    return values[tok] ?? 0
  }
  const term = (): number => {
    let v = primary()
    while (tokens[i] === '*' || tokens[i] === '/') {
      const op = tokens[i++]
      const r = primary()
      v = op === '*' ? v * r : r === 0 ? 0 : v / r
    }
    return v
  }
  const expr = (): number => {
    let v = term()
    while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? v + term() : v - term()
    return v
  }
  const result = expr()
  return Number.isFinite(result) ? result : 0
}

/**
 * Return `records` with every calculated field added as a plain numeric
 * column, so every widget type reads it like a real one. `referenced` are the
 * calc keys tiles mention (see calcKeysIn): any not in `fields` (deleted, or
 * hidden from this user by role) is filled with 0. Calc-of-calc references
 * resolve in `fields` order; a later/missing one reads 0 (no cycles possible).
 */
export function withCalculatedFields<T>(records: T[], fields: CalcField[], referenced: string[]): T[] {
  const missing = referenced.filter((k) => !fields.some((f) => f.key === k))
  if (fields.length === 0 && missing.length === 0) return records
  return records.map((record) => {
    const values: Record<string, number> = {}
    for (const [k, v] of Object.entries(record as Record<string, unknown>)) {
      const n = toNumber(v)
      if (n != null) values[k] = n
    }
    const out: Record<string, unknown> = { ...(record as Record<string, unknown>) }
    for (const f of fields) {
      const v = evalFormula(f.formula, values)
      values[f.key] = v
      out[f.key] = v
    }
    for (const k of missing) out[k] = 0
    return out as T
  })
}

/** Every calculated-field key a set of tile configs mentions. */
export function calcKeysIn(configs: unknown[]): string[] {
  return Array.from(new Set(JSON.stringify(configs).match(/calc_[a-z0-9_]+/g) ?? []))
}

/**
 * Dated variables: replace each record by one row per dated child row
 * (e.g. each rent receipt of a property). The child's own columns win over the
 * parent's (a receipt's snapshotted rent_price is the historical figure), the
 * parent's id is kept, and a record with no child rows drops out (no date to
 * plot it at). `lastPerDay` keeps only the latest child per record per
 * calendar day of `dateField`.
 */
export function expandByChildren<T extends { id: string }>(
  records: T[],
  children: Record<string, unknown>[],
  link: string,
  opts: { dateField: string; lastPerDay: boolean },
): T[] {
  const byParent = new Map<string, Record<string, unknown>[]>()
  for (const child of children) {
    const parent = String(child[link] ?? '')
    byParent.set(parent, [...(byParent.get(parent) ?? []), child])
  }
  const out: T[] = []
  for (const record of records) {
    let rows = byParent.get(record.id) ?? []
    if (opts.lastPerDay) {
      const latest = new Map<string, Record<string, unknown>>()
      for (const row of rows) {
        const stamp = String(row[opts.dateField] ?? '')
        const day = stamp.slice(0, 10)
        const cur = latest.get(day)
        if (!cur || stamp > String(cur[opts.dateField] ?? '')) latest.set(day, row)
      }
      rows = [...latest.values()]
    }
    for (const row of rows) out.push({ ...record, ...row, id: record.id } as T)
  }
  return out
}

// ── Server-side aggregation (docs/adr/ADR-023-graph-server-aggregation.md) ──

const FORMULA_TOKEN = /\d+\.?\d*|\.\d+|[A-Za-z_]\w*|[-+*/()]/g

/**
 * The formula Go should aggregate for a tile's field: a plain column stays
 * its name; a calculated field becomes its formula with every calc_
 * reference inlined (parenthesized), recursively — Go knows columns, not
 * calculated fields. Mirrors withCalculatedFields exactly: a reference to a
 * calc field declared LATER (or missing, or hidden by role) reads 0, which
 * also makes cycles impossible.
 */
export function expandCalcFormula(key: string, fields: CalcField[]): string {
  if (!key.startsWith(CALC_KEY_PREFIX)) return key
  const index = fields.findIndex((f) => f.key === key)
  if (index < 0) return '0'
  const expand = (formula: string, upTo: number): string =>
    (formula.match(FORMULA_TOKEN) ?? [])
      .map((tok) => {
        if (!tok.startsWith(CALC_KEY_PREFIX)) return tok
        const ref = fields.findIndex((f) => f.key === tok)
        return ref >= 0 && ref < upTo ? `(${expand(fields[ref]!.formula, ref)})` : '0'
      })
      .join(' ')
  return expand(fields[index]!.formula, index)
}

/** A server-aggregated cell (GraphAggregateRow, redeclared structurally to
 * keep this module free of API imports). */
export interface AggregateCell {
  x?: string
  group?: string
  value: number
  count: number
}

/** Chart points per series from server cells: one series per distinct
 * `group` (sorted, like xySeries), or a single unnamed series when the
 * request had no group. Points sort chronologically by bucket. */
export function seriesFromCells(cells: AggregateCell[], label = ''): XySeries[] {
  const bySeries = new Map<string, XyPoint[]>()
  for (const cell of cells) {
    if (cell.x == null || cell.x === '') continue
    const name = cell.group ?? label
    bySeries.set(name, [...(bySeries.get(name) ?? []), { bucket: cell.x, value: cell.value }])
  }
  return Array.from(bySeries.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, points]) => ({
      label: name,
      points: points.sort((a, b) => (a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0)),
    }))
}

/** Pie slices from server cells: size = row count, display = the summed
 * value when a valueField was requested (pieSlices' contract). */
export function slicesFromCells(cells: AggregateCell[], hasValue: boolean): PieSlice[] {
  return foldPieSlices(
    cells
      .filter((c) => c.group != null && c.group !== '')
      .map((c) => ({ label: c.group!, count: c.count, displayValue: hasValue ? c.value : c.count })),
  )
}
