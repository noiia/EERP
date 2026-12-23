'use client'
import { Fragment, useEffect, useId, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTheme } from '@mui/material/styles'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import type { GridColDef } from '@mui/x-data-grid'
import { DataGrid } from './lazy-widgets'
import type { Tile } from '../api/graph'
import { useRelationOps, type RelationRecord } from './relation-ops'
import {
  OTHER_LABEL,
  niceRange,
  niceTicks,
  outlierFences,
  pieSlices,
  selectionSlices,
  statValue,
  xySeries,
  type BarMode,
  type BucketGranularity,
  type FullAggregate,
  type NumericAggregate,
  type PieSlice,
  type XySeries,
} from './graph-aggregate'
import { fieldLabel, type ViewDescriptor } from './descriptor'
import { useNumberFormat } from './format-store'
import { useI18nStore } from '../i18n/i18n-store'
import { useT } from '../i18n/translate'
import { useUiStore } from './ui-store'
import type { HasId } from './stores'
import { erpColors, withAlpha } from './tokens'
import type { ServerTileData, ServerTileState } from './graph-server'

// Graph tile widget BODIES (docs/roadmaps/list-view-modes.md, Phase 5) — what
// Phase 4's scaffold left as a type-labeled placeholder. xy/pie/stat aggregate
// CLIENT-SIDE over the already-fetched page (the same `records` Kanban/
// Calendar render from — no new fetch); `list` is the one exception, reusing
// RelationOps (an entity-generic Server Action the host already provides) to
// run a real server-side `filter[col]=value` query, per the contracts table.

// ── categorical palette (dataviz skill's validated reference instance —
// this project has no chart-specific categorical palette of its own yet, only
// a 5-slot UI brand palette; see references/palette.md for the source and
// validation status) ─────────────────────────────────────────────────────────

// Exported (not just used here) so a host's own plain-SVG charts can reuse
// the validated palette instead of inventing colors (WP10's Portfolio page).
export const CATEGORICAL_LIGHT = [
  '#2a78d6',
  '#1baf7a',
  '#eda100',
  '#008300',
  '#4a3aa7',
  '#e34948',
  '#e87ba4',
  '#eb6834',
]
export const CATEGORICAL_DARK = [
  '#3987e5',
  '#199e70',
  '#c98500',
  '#008300',
  '#9085e9',
  '#e66767',
  '#d55181',
  '#d95926',
]
// Chart chrome is not data: ink, muted labels and axis strokes map to the
// semantic ERP roles (DESIGN.md Colors), so they hold 4.5:1 text / 3:1 stroke
// contrast on every surface in both modes, including resolved custom colors.
export const CHROME_LIGHT = { primaryInk: erpColors.light.ink, mutedInk: erpColors.light.secondary, baseline: erpColors.light.outline }
export const CHROME_DARK = { primaryInk: erpColors.dark.ink, mutedInk: erpColors.dark.secondary, baseline: erpColors.dark.outline }

/** The validated categorical palette for the current theme; exported so the
 * diagram boxes can fill a single series (a progress bar) with its first hue. */
// Exported so the Insights mode's charts (views/insights/*, views/charts/*)
// reuse the SAME light/dark categorical palette as the graph widgets.
export function useGraphPalette() {
  const mode = useUiStore((s) => s.theme)
  const theme = useTheme()
  const categorical = mode === 'dark' ? CATEGORICAL_DARK : CATEGORICAL_LIGHT
  // A buildAppTheme theme carries the resolved (possibly custom) roles on
  // theme.erp; plain themes fall back to the paired mode constants above.
  if (theme.erp) {
    return {
      categorical,
      chrome: { primaryInk: theme.erp.ink, mutedInk: theme.erp.secondary, baseline: theme.erp.outline },
    }
  }
  return mode === 'dark' ? { categorical, chrome: CHROME_DARK } : { categorical, chrome: CHROME_LIGHT }
}

export const SERIES_MARKER_SHAPES = ['circle', 'square', 'diamond', 'triangle', 'cross'] as const
export type SeriesMarkerShape = (typeof SERIES_MARKER_SHAPES)[number]

export function markerShapeFor(index: number): SeriesMarkerShape {
  return SERIES_MARKER_SHAPES[index % SERIES_MARKER_SHAPES.length]!
}

/** One series' point, drawn in a shape distinct from the other series'
 * (color alone never carries the series identity). `className` carries the
 * caller's hook (graph-point / lc-point). */
export function SeriesMarker({
  x,
  y,
  fill,
  shape,
  className,
}: {
  x: number
  y: number
  fill: string
  shape: SeriesMarkerShape
  className?: string
}) {
  const common = { className, 'data-marker-shape': shape, fill }
  if (shape === 'square') return <rect {...common} x={x - 3.5} y={y - 3.5} width={7} height={7} />
  if (shape === 'diamond') return <polygon {...common} points={`${x},${y - 4.5} ${x + 4.5},${y} ${x},${y + 4.5} ${x - 4.5},${y}`} />
  if (shape === 'triangle') return <polygon {...common} points={`${x},${y - 4.5} ${x + 4.5},${y + 3.5} ${x - 4.5},${y + 3.5}`} />
  if (shape === 'cross')
    return (
      <path
        className={className}
        data-marker-shape={shape}
        d={`M ${x - 4},${y} H ${x + 4} M ${x},${y - 4} V ${y + 4}`}
        stroke={fill}
        strokeWidth={2}
        strokeLinecap="round"
        fill="none"
      />
    )
  return <circle {...common} cx={x} cy={y} r={3.5} />
}

export function colorFor(index: number, palette: readonly string[]): string {
  return palette[index % palette.length]!
}

/**
 * Tracks a ref'd element's OWN rendered pixel size (ResizeObserver), so a
 * chart's SVG can be sized 1:1 to its real container instead of a fixed
 * literal — the fix for "resize the tile and the chart stays the same size."
 * Starts at `fallback` (a sane default, never 0×0) and stays there until the
 * first real measurement arrives — jsdom's ResizeObserver stub (this repo's
 * test setup) never actually fires, so component tests render at `fallback`
 * forever, which is fine: real responsiveness is a real-browser concern (see
 * the roadmap's testing-strategy notes on this same tradeoff for RGL). The
 * caller must render the ref'd element UNCONDITIONALLY from the first render
 * (never behind an early return): the observer attaches once, on mount, to
 * whatever `ref.current` is at that moment — if that's still null because
 * the element only appears on a later render, it never retries (the exact
 * bug graph-renderer.tsx's own container hit earlier in this effort).
 */
function useElementSize<T extends HTMLElement>(
  fallback: { width: number; height: number },
): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null)
  const [size, setSize] = useState(fallback)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, size]
}

// ── shared bits ────────────────────────────────────────────────────────────

const AGGREGATE_LABELS: Record<FullAggregate, string> = {
  sum: 'Sum',
  avg: 'Average',
  mean: 'Mean',
  count: 'Count',
  median: 'Median',
}

/**
 * Visible when the tile's `records` are a page_size-truncated slice of a
 * larger total — never silently aggregate a partial set unlabeled (the
 * roadmap's Phase 5 contract). `total` may be undefined ("unknown"), which
 * is treated the same as "possibly partial", not "definitely complete".
 */
/** Instant hover pop-up on one chart mark (point, bar or slice). Replaces the native
 * SVG <title>, which shows only after ~1 s and is easy to miss on a small point. A
 * string title also becomes the mark's aria-label. */
function ChartTip({ title, children }: { title: string; children: ReactElement }) {
  return (
    <Tooltip title={title} followCursor disableInteractive enterDelay={0} leaveDelay={0}>
      {children}
    </Tooltip>
  )
}

function PartialDataBadge({ shown, total }: { shown: number; total: number | undefined }) {
  const t = useT()
  if (total == null || total <= shown) return null
  return (
    <Chip
      size="small"
      color="warning"
      variant="outlined"
      label={t(`Partial data: ${shown} of ${total}`)}
      sx={{ mb: 0.5, alignSelf: 'flex-start' }}
    />
  )
}

/** Centered within whatever space is available — every widget's "nothing to
 * show" state renders the same way, regardless of how large the tile is. */
function NoData() {
  const t = useT()
  return (
    <Box sx={{ height: '100%', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <Typography variant="caption" color="text.secondary">
        {t('No data')}
      </Typography>
    </Box>
  )
}

// ── stat ─────────────────────────────────────────────────────────────────

function StatWidgetBody<T extends HasId>({
  tile,
  records,
  recordTotal,
  server,
}: {
  tile: Tile
  records: T[]
  recordTotal: number | undefined
  server?: ServerTileData
}) {
  const t = useT()
  const { format } = useNumberFormat()
  const config = tile.config as { field?: string; aggregate?: FullAggregate; source?: { unit?: string } }
  // An indicator tile (graph-indicators.ts) shows the module's figure, never the rows'.
  if (config.source) {
    if (server?.stat == null) return <NoData />
  } else if (!config.field || !config.aggregate) return <NoData />
  const value = server?.stat ?? statValue(records, { field: config.field!, aggregate: config.aggregate! })
  return (
    <Stack spacing={0.25} sx={{ height: '100%', width: '100%' }}>
      {!server && <PartialDataBadge shown={records.length} total={recordTotal} />}
      {/* Centered, not pinned to the top-left — a big resized tile shouldn't
          leave the number stranded in one corner. */}
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
        }}
      >
        {config.aggregate ? (
          <Typography variant="caption" color="text.secondary">
            {t(AGGREGATE_LABELS[config.aggregate])}
          </Typography>
        ) : null}
        <Typography variant="h3" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {format(value, { decimals: config.source ? 1 : 2 })}
          {config.source?.unit ? ` ${t(config.source.unit)}` : ''}
        </Typography>
      </Box>
    </Stack>
  )
}

// ── xy (line chart — one series, or one per distinct value of a "series"
// field, e.g. a status column: docs/roadmaps/list-view-modes.md's Phase 5.1
// multi-series upgrade). Axis gridlines/labels + a legend (multi-series only)
// + smoothed lines, sized 1:1 to the tile's OWN measured pixels via
// useElementSize — never a fixed literal, so resizing the tile visibly
// resizes the chart instead of leaving it stranded at its original size. ──

/** 'YYYY-MM' or 'YYYY-MM-DD' bucket key → a short localized label ("août 25"
 * for a month bucket, "10 août" for a day/week bucket) — never re-parsed via
 * `new Date('YYYY-MM-DD')` (UTC-midnight parsing, the classic wrong-local-day
 * bug this codebase's Calendar renderer already avoids); built from the
 * numeric constructor throughout, same discipline as `bucketKey` itself. */
function formatBucketLabel(bucket: string, granularity: BucketGranularity, locale: string | undefined): string {
  const parts = bucket.split('-').map(Number)
  if (granularity === 'month') {
    const [y, m] = parts as [number, number]
    return new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit' }).format(new Date(y, m - 1, 1))
  }
  const [y, m, d] = parts as [number, number, number]
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(y, m - 1, d))
}

/** A smooth (not straight-segment) path through `coords`, via a cubic Bézier
 * per segment with horizontally-offset control points — a standard, simple
 * "smooth line" construction (no full spline library needed) that reads as a
 * curve without ever overshooting a data point's own y value. */
function smoothPath(coords: { x: number; y: number }[]): string {
  if (coords.length === 0) return ''
  if (coords.length === 1) return `M ${coords[0]!.x},${coords[0]!.y}`
  let d = `M ${coords[0]!.x},${coords[0]!.y}`
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i]!
    const p1 = coords[i + 1]!
    const dx = (p1.x - p0.x) / 2
    d += ` C ${p0.x + dx},${p0.y} ${p1.x - dx},${p1.y} ${p1.x},${p1.y}`
  }
  return d
}

const AXIS_PADDING = { top: 10, right: 12, bottom: 22, left: 34 }

/** Height of the band beyond a plot edge holding cropped points' value labels. */
const CROP_LABEL_BAND = 14

/** A point whose value lies far outside the axis: an arrowhead on the plot
 * edge, pointing the way the real value lies, with that value written beyond
 * the edge — the point stays visible without stretching the axis. */
function CroppedPoint({
  x,
  y,
  direction,
  color,
  label,
}: {
  x: number
  y: number
  direction: 'high' | 'low'
  color: string
  label: string
}) {
  const s = direction === 'high' ? -1 : 1
  return (
    <g className="graph-point graph-point-cropped" data-direction={direction}>
      <path d={`M ${x - 4.5},${y - s} L ${x},${y + 6 * s} L ${x + 4.5},${y - s} Z`} fill={color} />
      <text x={x} y={direction === 'high' ? y - 8 : y + 16} textAnchor="middle" fontSize={10} fontWeight={600} fill={color}>
        {label}
      </text>
    </g>
  )
}

/** The usual "broken axis" double slash, marking an edge the axis was cut at. */
function AxisBreak({ x, y, color }: { x: number; y: number; color: string }) {
  return (
    <g stroke={color} strokeWidth={1}>
      <line x1={x - 4} y1={y + 1} x2={x + 4} y2={y - 3} />
      <line x1={x - 4} y1={y + 4} x2={x + 4} y2={y} />
    </g>
  )
}

function XyChart({
  series,
  bucket,
  format,
}: {
  series: XySeries[]
  bucket: BucketGranularity
  format: (v: number) => string
}) {
  const t = useT()
  const palette = useGraphPalette()
  const locale = useI18nStore((s) => s.locale) ?? undefined
  const [chartRef, { width, height }] = useElementSize<HTMLDivElement>({ width: 260, height: 120 })

  const hasData = series.some((s) => s.points.length > 0)
  const showLegend = series.length > 1 && hasData

  // Shared X domain: every bucket that appears in ANY series, chronologically
  // (bucket keys are 'YYYY-MM[-DD]', which sorts correctly as plain text).
  const buckets = Array.from(new Set(series.flatMap((s) => s.points.map((p) => p.bucket)))).sort()
  // The axis covers every value except the ones far from all the others
  // (outlierFences), which would otherwise squash the rest against one edge;
  // those are drawn cropped on the plot's edge instead (CroppedPoint).
  const allValues = series.flatMap((s) => s.points.map((p) => p.value))
  const { low, high } = outlierFences(allValues)
  const inliers = allValues.filter((v) => v >= low && v <= high)
  const ticks = niceRange(Math.min(0, ...inliers), Math.max(0, ...inliers))
  const domainMin = ticks[0]!
  const domainMax = ticks.length > 1 ? ticks[ticks.length - 1]! : domainMin + 1
  const cropOf = (v: number): 'high' | 'low' | null => (v > domainMax ? 'high' : v < domainMin ? 'low' : null)
  const hasHigh = allValues.some((v) => cropOf(v) === 'high')
  const hasLow = allValues.some((v) => cropOf(v) === 'low')

  const legendHeight = showLegend ? 22 : 0
  const innerW = Math.max(1, width - AXIS_PADDING.left - AXIS_PADDING.right)
  // A cropped point's value label sits in a band reserved beyond the edge.
  const plotTop = AXIS_PADDING.top + (hasHigh ? CROP_LABEL_BAND : 0)
  const plotBottom = Math.max(
    plotTop + 1,
    height - legendHeight - AXIS_PADDING.bottom - (hasLow ? CROP_LABEL_BAND : 0),
  )
  const innerH = plotBottom - plotTop
  const xForIndex = (i: number) =>
    AXIS_PADDING.left + (buckets.length > 1 ? (i * innerW) / (buckets.length - 1) : innerW / 2)
  const yForValue = (v: number) => {
    const crop = cropOf(v)
    if (crop) return crop === 'high' ? plotTop : plotBottom
    return plotBottom - ((v - domainMin) / (domainMax - domainMin)) * innerH
  }

  const bucketIndex = new Map(buckets.map((b, i) => [b, i]))

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%', minHeight: 0 }}>
      <Box ref={chartRef} sx={{ flex: 1, minHeight: 0, width: '100%' }}>
        {!hasData ? (
          <NoData />
        ) : (
          <svg width={width} height={height} role="img" aria-label={t('Line chart')}>
            {/* Y-axis gridlines + numeric labels. */}
            {ticks.map((tick) => {
              const y = yForValue(tick)
              return (
                <g key={tick}>
                  <line
                    x1={AXIS_PADDING.left}
                    y1={y}
                    x2={width - AXIS_PADDING.right}
                    y2={y}
                    stroke={palette.chrome.baseline}
                    strokeWidth={1}
                    opacity={tick === 0 ? 1 : 0.5}
                  />
                  <text x={AXIS_PADDING.left - 8} y={y} textAnchor="end" dominantBaseline="middle" fontSize={10} fill={palette.chrome.mutedInk}>
                    {format(tick)}
                  </text>
                </g>
              )
            })}
            {/* Axis-break marks: the axis is cut on the side holding cropped points. */}
            {hasHigh ? <AxisBreak x={AXIS_PADDING.left} y={plotTop} color={palette.chrome.mutedInk} /> : null}
            {hasLow ? <AxisBreak x={AXIS_PADDING.left} y={plotBottom} color={palette.chrome.mutedInk} /> : null}
            {/* X-axis bucket labels. */}
            {buckets.map((bucketKeyValue, i) => (
              <text
                key={bucketKeyValue}
                x={xForIndex(i)}
                y={height - legendHeight - 6}
                textAnchor="middle"
                fontSize={10}
                fill={palette.chrome.mutedInk}
              >
                {formatBucketLabel(bucketKeyValue, bucket, locale)}
              </text>
            ))}
            {/* One smoothed line + point markers per series. */}
            {series.map((s, seriesIndex) => {
              if (s.points.length === 0) return null
              const color = colorFor(seriesIndex, palette.categorical)
              const coords = s.points.map((p) => ({
                x: xForIndex(bucketIndex.get(p.bucket)!),
                y: yForValue(p.value),
                point: p,
              }))
              // The line runs only between points inside the axis: a segment
              // toward a cropped point would point at a value it can't reach.
              const runs: (typeof coords)[] = []
              let run: typeof coords = []
              for (const c of coords) {
                if (cropOf(c.point.value)) {
                  if (run.length) runs.push(run)
                  run = []
                } else run.push(c)
              }
              if (run.length) runs.push(run)
              return (
                <g key={s.label || seriesIndex}>
                  {runs.map((r) => (
                    <path key={r[0]!.point.bucket} d={smoothPath(r)} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" />
                  ))}
                  {coords.map((c) => {
                    const crop = cropOf(c.point.value)
                    const tip = `${s.label ? `${s.label} — ` : ''}${formatBucketLabel(c.point.bucket, bucket, locale)}: ${format(c.point.value)}`
                    return (
                      <ChartTip key={c.point.bucket} title={tip}>
                        {/* A wider transparent hit area around the small visible point,
                            focusable so keyboard users get the same tip as hover. */}
                        <Box component="g" tabIndex={0} aria-label={tip} sx={{ cursor: 'pointer' }}>
                          <circle cx={c.x} cy={c.y} r={10} fill="transparent" />
                          {crop ? (
                            <CroppedPoint x={c.x} y={c.y} direction={crop} color={color} label={format(c.point.value)} />
                          ) : (
                            <SeriesMarker x={c.x} y={c.y} fill={color} shape={markerShapeFor(seriesIndex)} className="graph-point" />
                          )}
                        </Box>
                      </ChartTip>
                    )
                  })}
                </g>
              )
            })}
          </svg>
        )}
      </Box>
      {showLegend ? (
        <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', px: `${AXIS_PADDING.left}px`, minHeight: legendHeight }}>
          {series.map((s, i) => (
            <Stack key={s.label} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              <svg width={16} height={10} aria-hidden style={{ flexShrink: 0 }}>
                <line x1={0} y1={5} x2={16} y2={5} stroke={colorFor(i, palette.categorical)} strokeWidth={2} strokeLinecap="round" />
                <SeriesMarker x={8} y={5} fill={colorFor(i, palette.categorical)} shape={markerShapeFor(i)} />
              </svg>
              <Typography variant="caption" noWrap color="text.secondary">
                {s.label}
              </Typography>
            </Stack>
          ))}
        </Stack>
      ) : null}
    </Box>
  )
}

// ── bar (grouped or stacked — one bar per bucket, or one segment per series
// stacked within it) reuses xySeries()/niceTicks() exactly like XyChart, just
// rendering <rect> bars instead of a smoothed line. ─────────────────────────

/** Hatch kinds cycled over bar series (index 0 is plain): stacked segments
 * must stay distinguishable when their fills are similar hues. */
const BAR_PATTERN_KINDS = ['plain', 'diag-down', 'diag-up', 'cross', 'dots'] as const

function BarPatternDefs({ prefix, count, ink }: { prefix: string; count: number; ink: string }) {
  return (
    <defs>
      {Array.from({ length: Math.max(0, count - 1) }, (_, k) => k + 1).map((kindIndex) => {
        const id = `${prefix}-bar-${kindIndex % BAR_PATTERN_KINDS.length}`
        const kind = BAR_PATTERN_KINDS[kindIndex % BAR_PATTERN_KINDS.length]
        const strokeProps = { stroke: ink, strokeWidth: 1, opacity: 0.45 }
        return (
          <pattern key={id} id={id} width={6} height={6} patternUnits="userSpaceOnUse">
            {kind === 'diag-down' ? <path d="M 0 6 L 6 0" {...strokeProps} /> : null}
            {kind === 'diag-up' ? <path d="M 0 0 L 6 6" {...strokeProps} /> : null}
            {kind === 'cross' ? (
              <>
                <path d="M 0 6 L 6 0" {...strokeProps} />
                <path d="M 0 0 L 6 6" {...strokeProps} />
              </>
            ) : null}
            {kind === 'dots' ? <circle cx={3} cy={3} r={1.2} fill={ink} opacity={0.5} /> : null}
          </pattern>
        )
      })}
    </defs>
  )
}

function BarChart({
  series,
  bucket,
  mode,
  format,
}: {
  series: XySeries[]
  bucket: BucketGranularity
  mode: BarMode
  format: (v: number) => string
}) {
  const t = useT()
  const palette = useGraphPalette()
  const locale = useI18nStore((s) => s.locale) ?? undefined
  const [chartRef, { width, height }] = useElementSize<HTMLDivElement>({ width: 260, height: 120 })
  // Legend hatch ink tracks the chart's own SVG hatch ink (primaryInk), so
  // it stays visible on dark fills in dark mode instead of hardcoding black.
  const hatchInk = withAlpha(palette.chrome.primaryInk, 0.45)
  const patternPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const barPatternId = (seriesIndex: number) => `${patternPrefix}-bar-${seriesIndex % BAR_PATTERN_KINDS.length}`
  const overlayFor = (seriesIndex: number, x: number, y: number, w: number, h: number) =>
    seriesIndex % BAR_PATTERN_KINDS.length === 0 ? null : (
      <rect x={x} y={y} width={w} height={h} fill={`url(#${barPatternId(seriesIndex)})`} pointerEvents="none" aria-hidden />
    )

  const hasData = series.some((s) => s.points.length > 0)
  const showLegend = series.length > 1 && hasData

  const buckets = Array.from(new Set(series.flatMap((s) => s.points.map((p) => p.bucket)))).sort()
  const valueByBucket = new Map(
    buckets.map((b) => [b, series.map((s) => s.points.find((p) => p.bucket === b)?.value ?? 0)]),
  )

  const maxValue =
    mode === 'stacked'
      ? Math.max(0, ...buckets.map((b) => valueByBucket.get(b)!.reduce((sum, v) => sum + v, 0)))
      : Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.value)))
  const ticks = niceTicks(maxValue)
  const domainMax = ticks[ticks.length - 1] || 1

  const legendHeight = showLegend ? 22 : 0
  const innerW = Math.max(1, width - AXIS_PADDING.left - AXIS_PADDING.right)
  const innerH = Math.max(1, height - legendHeight - AXIS_PADDING.top - AXIS_PADDING.bottom)

  const groupWidth = buckets.length > 0 ? innerW / buckets.length : innerW
  const groupPadding = groupWidth * 0.15
  const usableGroupWidth = Math.max(1, groupWidth - groupPadding * 2)
  const barGap = mode === 'grouped' && series.length > 1 ? 2 : 0
  const barWidth =
    mode === 'grouped'
      ? Math.max(1, (usableGroupWidth - barGap * (series.length - 1)) / Math.max(1, series.length))
      : usableGroupWidth

  const xForGroup = (i: number) => AXIS_PADDING.left + i * groupWidth + groupPadding
  const yForValue = (v: number) => AXIS_PADDING.top + innerH - (v / domainMax) * innerH

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%', minHeight: 0 }}>
      <Box ref={chartRef} sx={{ flex: 1, minHeight: 0, width: '100%' }}>
        {!hasData ? (
          <NoData />
        ) : (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={t(mode === 'stacked' ? 'Stacked bar chart' : 'Bar chart')}
          >
            <BarPatternDefs prefix={patternPrefix} count={series.length} ink={palette.chrome.primaryInk} />
            {/* Y-axis gridlines + numeric labels. */}
            {ticks.map((tick) => {
              const y = yForValue(tick)
              return (
                <g key={tick}>
                  <line
                    x1={AXIS_PADDING.left}
                    y1={y}
                    x2={width - AXIS_PADDING.right}
                    y2={y}
                    stroke={palette.chrome.baseline}
                    strokeWidth={1}
                    opacity={tick === 0 ? 1 : 0.5}
                  />
                  <text x={AXIS_PADDING.left - 8} y={y} textAnchor="end" dominantBaseline="middle" fontSize={10} fill={palette.chrome.mutedInk}>
                    {format(tick)}
                  </text>
                </g>
              )
            })}
            {/* X-axis bucket labels. */}
            {buckets.map((bucketKeyValue, i) => (
              <text
                key={bucketKeyValue}
                x={AXIS_PADDING.left + i * groupWidth + groupWidth / 2}
                y={height - legendHeight - 6}
                textAnchor="middle"
                fontSize={10}
                fill={palette.chrome.mutedInk}
              >
                {formatBucketLabel(bucketKeyValue, bucket, locale)}
              </text>
            ))}
            {/* One bar per series per bucket — side-by-side (grouped) or
                stacked segments (stacked). */}
            {buckets.map((bucketKeyValue, bucketIndex) => {
              const values = valueByBucket.get(bucketKeyValue)!
              if (mode === 'stacked') {
                let stackTop = 0
                return (
                  <g key={bucketKeyValue}>
                    {values.map((v, seriesIndex) => {
                      const yTop = yForValue(stackTop + v)
                      const yBottom = yForValue(stackTop)
                      stackTop += v
                      if (v === 0) return null
                      const color = colorFor(seriesIndex, palette.categorical)
                      const tip = `${series[seriesIndex]!.label ? `${series[seriesIndex]!.label} — ` : ''}${formatBucketLabel(bucketKeyValue, bucket, locale)}: ${format(v)}`
                      const h = Math.max(0, yBottom - yTop)
                      return (
                        <Fragment key={seriesIndex}>
                          <ChartTip title={tip}>
                            <rect
                              x={xForGroup(bucketIndex)}
                              y={yTop}
                              width={barWidth}
                              height={h}
                              fill={color}
                              tabIndex={0}
                              aria-label={tip}
                              style={{ cursor: 'pointer' }}
                            />
                          </ChartTip>
                          {overlayFor(seriesIndex, xForGroup(bucketIndex), yTop, barWidth, h)}
                        </Fragment>
                      )
                    })}
                  </g>
                )
              }
              return (
                <g key={bucketKeyValue}>
                  {values.map((v, seriesIndex) => {
                    if (v === 0) return null
                    const x = xForGroup(bucketIndex) + seriesIndex * (barWidth + barGap)
                    const y = yForValue(v)
                    const h = Math.max(0, innerH - (y - AXIS_PADDING.top))
                    const color = colorFor(seriesIndex, palette.categorical)
                    const tip = `${series[seriesIndex]!.label ? `${series[seriesIndex]!.label} — ` : ''}${formatBucketLabel(bucketKeyValue, bucket, locale)}: ${format(v)}`
                    return (
                      <Fragment key={seriesIndex}>
                        <ChartTip title={tip}>
                          <rect
                            x={x}
                            y={y}
                            width={barWidth}
                            height={h}
                            fill={color}
                            tabIndex={0}
                            aria-label={tip}
                            style={{ cursor: 'pointer' }}
                          />
                        </ChartTip>
                        {overlayFor(seriesIndex, x, y, barWidth, h)}
                      </Fragment>
                    )
                  })}
                </g>
              )
            })}
          </svg>
        )}
      </Box>
      {showLegend ? (
        <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', px: `${AXIS_PADDING.left}px`, minHeight: legendHeight }}>
          {series.map((s, i) => {
            const kind = BAR_PATTERN_KINDS[i % BAR_PATTERN_KINDS.length]
            return (
              <Stack key={s.label} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                <Box
                  data-bar-pattern={kind}
                  sx={{
                    width: 10,
                    height: 10,
                    borderRadius: '2px',
                    flexShrink: 0,
                    bgcolor: colorFor(i, palette.categorical),
                    backgroundImage:
                      kind === 'diag-down'
                        ? `repeating-linear-gradient(45deg, transparent 0 3px, ${hatchInk} 3px 4px)`
                        : kind === 'diag-up'
                          ? `repeating-linear-gradient(-45deg, transparent 0 3px, ${hatchInk} 3px 4px)`
                          : kind === 'cross'
                            ? `repeating-linear-gradient(45deg, transparent 0 3px, ${hatchInk} 3px 4px), repeating-linear-gradient(-45deg, transparent 0 3px, ${hatchInk} 3px 4px)`
                            : kind === 'dots'
                              ? `radial-gradient(${hatchInk} 1px, transparent 1.5px)`
                              : undefined,
                    backgroundSize: kind === 'dots' ? '4px 4px' : undefined,
                  }}
                />
                <Typography variant="caption" noWrap color="text.secondary">
                  {s.label}
                </Typography>
              </Stack>
            )
          })}
        </Stack>
      ) : null}
    </Box>
  )
}

function BarWidgetBody<T extends HasId>({
  tile,
  records,
  recordTotal,
  yLabels,
  server,
}: {
  tile: Tile
  records: T[]
  recordTotal: number | undefined
  /** field name → legend label, for the multi-line (`yFields`) case. */
  yLabels?: Record<string, string>
  server?: ServerTileData
}) {
  const { format } = useNumberFormat()
  const config = tile.config as {
    xField?: string
    yField?: string
    yFields?: string[]
    seriesField?: string
    mode?: BarMode
    aggregate?: NumericAggregate
    bucket?: BucketGranularity
  }
  if (!config.xField || !config.yField || !config.aggregate || !config.bucket) return <NoData />
  const series =
    server?.series ??
    xySeries(records, {
      xField: config.xField,
      yField: config.yField,
      yFields: config.yFields,
      yLabels,
      seriesField: config.seriesField,
      aggregate: config.aggregate,
      bucket: config.bucket,
    })
  return (
    <Stack spacing={0.5} sx={{ height: '100%', width: '100%' }}>
      {!server && <PartialDataBadge shown={records.length} total={recordTotal} />}
      <Box sx={{ flex: 1, minHeight: 0, width: '100%' }}>
        <BarChart series={series} bucket={config.bucket} mode={config.mode ?? 'grouped'} format={(v) => format(v, { decimals: 1 })} />
      </Box>
    </Stack>
  )
}

function XyWidgetBody<T extends HasId>({
  tile,
  records,
  recordTotal,
  yLabels,
  server,
}: {
  tile: Tile
  records: T[]
  recordTotal: number | undefined
  /** field name → legend label, for the multi-line (`yFields`) case. */
  yLabels?: Record<string, string>
  server?: ServerTileData
}) {
  const { format } = useNumberFormat()
  const config = tile.config as {
    xField?: string
    yField?: string
    yFields?: string[]
    seriesField?: string
    aggregate?: NumericAggregate
    bucket?: BucketGranularity
  }
  if (!config.xField || !config.yField || !config.aggregate || !config.bucket) return <NoData />
  const series =
    server?.series ??
    xySeries(records, {
      xField: config.xField,
      yField: config.yField,
      yFields: config.yFields,
      yLabels,
      seriesField: config.seriesField,
      aggregate: config.aggregate,
      bucket: config.bucket,
    })
  return (
    <Stack spacing={0.5} sx={{ height: '100%', width: '100%' }}>
      {!server && <PartialDataBadge shown={records.length} total={recordTotal} />}
      <Box sx={{ flex: 1, minHeight: 0, width: '100%' }}>
        <XyChart series={series} bucket={config.bucket} format={(v) => format(v, { decimals: 1 })} />
      </Box>
    </Stack>
  )
}

// ── pie (donut, categorical hues in fixed order + a legend) — slices are
// ALWAYS sized by record count per group (equal groups render as equal
// slices); an optional valueField only annotates the tooltip, it never skews
// slice size (docs/roadmaps/list-view-modes.md's Phase 5.2 fix). ──────────

function PieChart({ slices, format }: { slices: PieSlice[]; format: (v: number) => string }) {
  const t = useT()
  const palette = useGraphPalette()
  const [containerRef, { width, height }] = useElementSize<HTMLDivElement>({ width: 200, height: 84 })
  const total = slices.reduce((sum, s) => sum + s.count, 0)

  // The donut scales with whichever dimension is tighter (a short-wide tile
  // is height-bound, a narrow-tall one is width-bound) — never a fixed
  // literal, so resizing the tile visibly resizes the chart. Stroke width
  // stays proportional (≈24% of the diameter) so a bigger donut doesn't read
  // as a thin ring and a smaller one doesn't read as a solid disk.
  const size = Math.max(32, Math.min(height, width * 0.55))
  const strokeWidth = size * 0.24
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  let offset = 0

  return (
    <Box
      ref={containerRef}
      sx={{ height: '100%', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      {total <= 0 ? (
        <NoData />
      ) : (
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0, maxWidth: '100%' }}>
          <svg
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={t('Pie chart')}
            style={{ flexShrink: 0 }}
          >
            <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
              {slices.map((slice, i) => {
                const length = (slice.count / total) * circumference
                const dashoffset = -offset
                offset += length
                const color =
                  slice.color ?? (slice.label === OTHER_LABEL ? palette.chrome.mutedInk : colorFor(i, palette.categorical))
                const tip = `${slice.label === OTHER_LABEL ? t('Other') : slice.label}: ${format(slice.displayValue)}`
                return (
                  <ChartTip key={slice.label} title={tip}>
                    <circle
                      cx={size / 2}
                      cy={size / 2}
                      r={radius}
                      fill="none"
                      stroke={color}
                      strokeWidth={strokeWidth}
                      strokeDasharray={`${length} ${circumference - length}`}
                      strokeDashoffset={dashoffset}
                      tabIndex={0}
                      aria-label={tip}
                      style={{ cursor: 'pointer' }}
                    />
                  </ChartTip>
                )
              })}
            </g>
          </svg>
          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
            {slices.map((slice, i) => {
              const swatch = slice.color ?? (slice.label === OTHER_LABEL ? palette.chrome.mutedInk : colorFor(i, palette.categorical))
              return (
                <Stack key={slice.label} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                  <svg width={12} height={12} aria-hidden style={{ flexShrink: 0 }}>
                    <SeriesMarker x={6} y={6} fill={swatch} shape={markerShapeFor(i)} />
                  </svg>
                  <Typography variant="caption" noWrap color="text.secondary">
                    {slice.label === OTHER_LABEL ? t('Other') : slice.label}
                  </Typography>
                </Stack>
              )
            })}
          </Stack>
        </Stack>
      )}
    </Box>
  )
}

function PieWidgetBody<T extends HasId>({
  tile,
  descriptor,
  records,
  recordTotal,
  server,
}: {
  tile: Tile
  descriptor: ViewDescriptor<T>
  records: T[]
  recordTotal: number | undefined
  server?: ServerTileData
}) {
  const { format } = useNumberFormat()
  const t = useT()
  const palette = useGraphPalette()
  const config = tile.config as { groupByField?: string; valueField?: string; source?: unknown }
  // An indicator pie (graph-indicators.ts): the module's slices, labels translated.
  const sourced = config.source ? (server?.slices ?? []).map((s) => ({ ...s, label: t(s.label) })) : null
  if (!sourced && !config.groupByField) return <NoData />
  const grouped = server?.slices ?? pieSlices(records, { groupByField: config.groupByField!, valueField: config.valueField })
  const field = descriptor.fields.find((f) => f.name === config.groupByField)
  const slices =
    sourced ??
    (field?.type === 'selection' && field.selection
      ? selectionSlices(grouped, field.selection.options, (o) => t(field.selection?.labels?.[o] ?? o), palette.categorical)
      : grouped)
  return (
    <Stack spacing={0.5} sx={{ height: '100%', width: '100%' }}>
      {!server && !sourced && <PartialDataBadge shown={records.length} total={recordTotal} />}
      <Box sx={{ flex: 1, minHeight: 0, width: '100%' }}>
        <PieChart slices={slices} format={(v) => format(v, { decimals: config.valueField ? 1 : 0 })} />
      </Box>
    </Stack>
  )
}

// ── list (server-filtered, via RelationOps — not the client-side page) ─────

const LIST_WIDGET_PAGE_SIZE = 20

function ListWidgetBody<T extends HasId>({
  tile,
  descriptor,
}: {
  tile: Tile
  descriptor: ViewDescriptor<T>
}) {
  const t = useT()
  const ops = useRelationOps()
  const config = tile.config as { filterField?: string; filterValue?: string; displayFields?: string[] }
  const [rows, setRows] = useState<RelationRecord[] | null>(null)

  useEffect(() => {
    if (!ops || !config.filterField || config.filterValue == null) {
      setRows([])
      return
    }
    let cancelled = false
    ops
      .list(descriptor.entity, {
        filter: { [config.filterField]: config.filterValue },
        pageSize: LIST_WIDGET_PAGE_SIZE,
      })
      .then((found) => {
        if (!cancelled) setRows(found)
      })
      .catch(() => {
        if (!cancelled) setRows([])
      })
    return () => {
      cancelled = true
    }
  }, [ops, descriptor.entity, config.filterField, config.filterValue])

  if (!ops) {
    return (
      <Typography variant="caption" color="text.secondary">
        {t('Related-record lookups are not available in this deployment.')}
      </Typography>
    )
  }
  if (rows == null) return null

  const displayFields = config.displayFields ?? []
  const fieldsByName = new Map(descriptor.fields.map((f) => [f.name, f]))
  const columns: GridColDef[] = displayFields.map((name) => {
    const field = fieldsByName.get(name)
    return { field: name, headerName: field ? t(fieldLabel(field)) : name, flex: 1 }
  })

  if (rows.length === 0) {
    return (
      <Typography variant="caption" color="text.secondary">
        {t('No matching records.')}
      </Typography>
    )
  }
  return <DataGrid rows={rows} columns={columns} autoHeight hideFooter density="compact" />
}

// ── dispatcher ───────────────────────────────────────────────────────────

export function GraphWidgetBody<T extends HasId>({
  tile,
  descriptor,
  records,
  recordTotal,
  server,
}: {
  tile: Tile
  descriptor: ViewDescriptor<T>
  records: T[]
  recordTotal: number | undefined
  /** Server-aggregated data over every matching row (ADR-023): ready data
   * replaces the client-side aggregation (and its partial-data badge);
   * 'loading' shows a spinner; undefined keeps the client path. */
  server?: ServerTileState
}) {
  const yLabels = Object.fromEntries(descriptor.fields.map((f) => [f.name, fieldLabel(f)]))
  if (server === 'loading' && tile.type !== 'list') {
    return (
      <Box sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <CircularProgress size={20} />
      </Box>
    )
  }
  const data = server === 'loading' ? undefined : server
  switch (tile.type) {
    case 'stat':
      return <StatWidgetBody tile={tile} records={records} recordTotal={recordTotal} server={data} />
    case 'xy':
      return <XyWidgetBody tile={tile} records={records} recordTotal={recordTotal} yLabels={yLabels} server={data} />
    case 'bar':
      return <BarWidgetBody tile={tile} records={records} recordTotal={recordTotal} yLabels={yLabels} server={data} />
    case 'pie':
      return <PieWidgetBody tile={tile} descriptor={descriptor} records={records} recordTotal={recordTotal} server={data} />
    case 'list':
      return <ListWidgetBody tile={tile} descriptor={descriptor} />
  }
}
