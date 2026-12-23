'use client'
import { useUiStore } from './ui-store'
import { useZones, zoneBand, zoneLanes, zoneLegendItems, zoneTitleColors } from './zones'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useRouter } from 'next/navigation'
import Box from '@mui/material/Box'
import ButtonBase from '@mui/material/ButtonBase'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Collapse from '@mui/material/Collapse'
import IconButton from '@mui/material/IconButton'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Popover from '@mui/material/Popover'
import Select from '@mui/material/Select'
import Slider from '@mui/material/Slider'
import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useTheme, type SxProps, type Theme } from '@mui/material/styles'
import { erpPath } from '../navigation'
import { usePermission } from '../auth/Can'
import { serializeError, toApiError, type SerializedError } from '../api/errors'
import { mergeListOptions, type EntityListOptions } from '../api/list-options'
import { pinnedId, type GanttBaselineConfig, type GanttDependenciesConfig, type GanttExchangeConfig, type GanttMilestonesConfig, type GanttScheduleConfig, type ZonesConfig } from '../api/view-fields'
import { useT } from '../i18n/translate'
import { ganttTree } from './gantt-tree'
import { DIM_OPACITY, relatedIds } from './highlight'
import { GanttRoadmap } from './gantt-roadmap'
import { useUndoToastStore } from './undo-toast'
import type { ViewDescriptor } from './descriptor'
import { BannerScope, BannerSlot } from './banner'
import { colorStripes } from './color-tags'
import { ErrorAlert } from './error-alert'
import { ExchangeMenu, exchangeExportUrl } from './exchange/exchange-menu'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { ExportMenu, ToolButton } from './diagram/toolbar'
import { orderedFields, orderLabel } from './layout-fields'
import { useRelationOps } from './relation-ops'
import { criticalityPresent, criticalityVars, linkClassMark, scheduleDate, scheduleSummary, slackPattern, taskClassMark } from './criticality'
import { useSchedule } from './use-schedule'
import { CriticalPathSettings, CriticalPathSummary } from './critical-path-controls'
import { DependencyWizard, linkLabel, RELATION_LABELS, suggestType, typeFromEdges, type RelationType, type WizardRole, type WizardValue } from './dependency-wizard'
import { RelationProposal } from './relation-proposal'
import { historyKey, useUndoHistory } from './diagram/history'
import { RelationColorTagsWidget } from './relation-widgets'
import type { EntityActions, HasId } from './stores'
import { isEmptyZoneClick, useQuickCreate } from './quick-create'
import { useOptimisticFieldMove } from './use-optimistic-field-move'
import { usePhone } from './use-phone'
import { colorTagsFieldOf, useRecordColors } from './use-record-colors'
import { colorGroupItems, GANTT, markOf } from './legend/legend'
import { LegendBlock, LegendFrame, useLegend } from './legend/legend-view'

// Gantt display mode: one row per record, a bar from its start date field to
// its end date field on a Day / Week / Month timeline. With `serverOptions`
// (TreeRenderer's server-paged mode) it loads only the records overlapping the
// visible range (`lt[start] = range end`, `gte[end] = range start`), paging
// until a short page, plus the records missing either date (`empty[]`) for
// the Unscheduled panel. Dragging a bar shifts both dates by whole days, its
// edge handles move one date, an Unscheduled card dropped on a day schedules
// it there; the write goes through the same optimistic hook Kanban and
// Calendar use. Bars also move from the keyboard (arrows, Shift/Alt + arrows
// resize). A today line and, with `dependencies`, link arrows overlay the
// timeline. With `colorTagsField`, a bar is filled with its record's color
// (equal horizontal stripes for several) and a button beside its name edits
// them. Bars carry no text, so no color can make a label unreadable.

export type Zoom = 'day' | 'week' | 'month'

// The zoom is kept per entity for the browser tab's session, so going to a record and
// back to the Gantt keeps the scale the user picked. Storage can throw (private mode).
const zoomKey = (entity: string) => `eerp.gantt.zoom.${entity}`
function readZoom(entity: string): Zoom {
  try {
    const v = sessionStorage.getItem(zoomKey(entity))
    if (v === 'day' || v === 'week' || v === 'month') return v
  } catch {
    // no storage: default below
  }
  return 'week'
}
function writeZoom(entity: string, zoom: Zoom) {
  try {
    sessionStorage.setItem(zoomKey(entity), zoom)
  } catch {
    // not persisted, still applied
  }
}


// Timeline or Roadmap (the pinned scope's milestones on one line), kept per entity like the zoom.
const roadmapKey = (entity: string) => `eerp.gantt.roadmap.${entity}`
function readRoadmap(entity: string): boolean {
  try {
    return sessionStorage.getItem(roadmapKey(entity)) === '1'
  } catch {
    return false
  }
}
function writeRoadmap(entity: string, on: boolean) {
  try {
    sessionStorage.setItem(roadmapKey(entity), on ? '1' : '0')
  } catch {
    // not persisted, still applied
  }
}

// The rows the user folded (their subtasks hidden), kept per entity for the tab's
// session like the zoom. The plan export folds the same rows in its file.
const collapsedKey = (entity: string) => `eerp.gantt.collapsed.${entity}`
function readCollapsed(entity: string): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(collapsedKey(entity)) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
function writeCollapsed(entity: string, ids: string[]) {
  try {
    sessionStorage.setItem(collapsedKey(entity), JSON.stringify(ids))
  } catch {
    // not persisted, still applied
  }
}

const DAY_MS = 86_400_000
/** Rows per request while paging the visible range. */
const GANTT_PAGE_SIZE = 200
/** Paging stops past this many records; a caption says the range holds more. */
const GANTT_RECORD_CAP = 1000
/** Unscheduled records loaded per missing date field. */
const GANTT_UNSCHEDULED_LIMIT = 50
/** Record ids per dependency-link request (`in[toField]`). */
const GANTT_LINK_CHUNK = 100
/** Task ids per baseline-task request (`in[task_id]`); baselines cap at 20 per project. */
const BASELINE_CHUNK = 100
/** Timeline geometry (px): rows must stay exactly ROW_H tall, the today/arrow overlay is drawn from it. */
const HEADER_H = 24
const ROW_H = 32
const ROW_GAP = 4
/** Dependency arrows (px): line thickness and arrowhead length, drawn as HTML boxes (see the overlay). */
const ARROW_STROKE = 1.5
const ARROW_HEAD = 6
const arrowHead = (side: 'borderLeft' | 'borderRight') =>
  ({
    position: 'absolute',
    width: 0,
    height: 0,
    borderTop: `${ARROW_HEAD / 2}px solid transparent`,
    borderBottom: `${ARROW_HEAD / 2}px solid transparent`,
    [side]: `${ARROW_HEAD}px solid`,
    [`${side}Color`]: 'text.secondary',
  }) as const
const ARROW_HEAD_RIGHT_SX = arrowHead('borderLeft')
const ARROW_HEAD_LEFT_SX = arrowHead('borderRight')

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}

function monday(d: Date): Date {
  return addDays(d, -((d.getDay() + 6) % 7))
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Local whole-day difference (rounded: a DST day is 23 or 25 hours). */
function dayDiff(a: Date, b: Date): number {
  return Math.round((a.getTime() - b.getTime()) / DAY_MS)
}

/** The aligned start a zoom shows by default: the 1st of the month, else Monday. */
function alignAnchor(zoom: Zoom, d: Date): Date {
  return zoom === 'month' ? new Date(d.getFullYear(), d.getMonth(), 1) : monday(d)
}

/** Visible range [start, end) from `anchor` (its first day — any day, the slider
 * and drag-to-pan move it by single days) and its header columns: every day,
 * every Monday, or every 1st of the month inside the range. */
function viewRange(zoom: Zoom, anchor: Date, phone = false) {
  const start = addDays(anchor, 0)
  const end =
    zoom === 'month'
      ? new Date(start.getFullYear(), start.getMonth() + (phone ? 3 : 6), start.getDate())
      : addDays(start, zoom === 'day' ? (phone ? 7 : 14) : phone ? 42 : 84)
  return { start, end, columns: columnsOf(zoom, start, end) }
}

/** Header columns inside [start, end): every day, every Monday, or every 1st of the month. */
function columnsOf(zoom: Zoom, start: Date, end: Date): Date[] {
  let c =
    zoom === 'day' ? start
    : zoom === 'week' ? monday(addDays(start, 6))
    : start.getDate() === 1 ? start : new Date(start.getFullYear(), start.getMonth() + 1, 1)
  const columns: Date[] = []
  for (; c < end; c = zoom === 'month' ? new Date(c.getFullYear(), c.getMonth() + 1, 1) : addDays(c, zoom === 'day' ? 1 : 7)) {
    columns.push(c)
  }
  return columns
}

/** The export's range: every day from `first` to `last`, widened to whole columns of the zoom. */
export function spanRange(zoom: Zoom, first: Date, last: Date) {
  const start = alignAnchor(zoom, first)
  const end =
    zoom === 'month' ? new Date(last.getFullYear(), last.getMonth() + 1, 1)
    : zoom === 'week' ? addDays(monday(last), 7)
    : addDays(last, 1)
  return { start, end, columns: columnsOf(zoom, start, end) }
}

/** Export width of one day (px) per zoom: a column label always fits its column. */
export const EXPORT_PX_PER_DAY: Record<Zoom, number> = { day: 48, week: 16, month: 5 }
/** A date write the server refused while undoing or redoing (its error is already shown). */
class RefusedMove extends Error {}

/** How long an export waits for the whole span's tasks and links. */
const EXPORT_LOAD_TIMEOUT_MS = 60_000

function shiftAnchor(zoom: Zoom, anchor: Date, dir: number, phone = false): Date {
  if (zoom === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + (phone ? 3 : 6) * dir, 1)
  return addDays(anchor, (zoom === 'day' ? (phone ? 7 : 14) : phone ? 42 : 84) * dir)
}

/** Grey grid line offsets (days from the range start): every day, or 8 per month in Month zoom. */
function gridLines(zoom: Zoom, start: Date, totalDays: number): number[] {
  if (zoom !== 'month') return Array.from({ length: totalDays - 1 }, (_, i) => i + 1)
  const out: number[] = []
  // From the month holding the range start: a panned range starts mid-month.
  for (let c = new Date(start.getFullYear(), start.getMonth(), 1); dayDiff(c, start) < totalDays; c = new Date(c.getFullYear(), c.getMonth() + 1, 1)) {
    const first = dayDiff(c, start)
    const len = dayDiff(new Date(c.getFullYear(), c.getMonth() + 1, 1), c)
    for (let k = 0; k < 8; k++) {
      const d = first + (k * len) / 8
      if (d > 0 && d < totalDays) out.push(d)
    }
  }
  return out
}

/** Shift + wheel: `steps` of the smallest move the Monday-aligned range shows (a month, else a week). */
function scrollAnchor(zoom: Zoom, anchor: Date, steps: number): Date {
  if (zoom === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + steps, 1)
  return addDays(anchor, 7 * steps)
}

/** Wheel distance (px) per timeline step: about one mouse notch. */
const WHEEL_STEP_PX = 100

function columnLabel(zoom: Zoom, d: Date): string {
  if (zoom === 'month') return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
  if (zoom === 'day') return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** The local day a field value falls on, or null when unset/unparsable. A
 * plain date reads its 'YYYY-MM-DD' prefix (never `new Date(...)`, which
 * parses it as UTC midnight); a datetime is an instant, read in local time. */
function dayOf(raw: unknown, datetime: boolean): Date | null {
  if (typeof raw !== 'string' || raw === '') return null
  if (datetime) {
    const d = new Date(raw)
    return Number.isNaN(d.getTime()) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate())
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}

/** A value moved by whole days, written back in the field's own format: a
 * datetime keeps its local time of day (UTC ISO, like the datetime widget),
 * a plain date stays 'YYYY-MM-DD' (like the date widget). */
function shiftValue(raw: string, days: number, datetime: boolean): string {
  if (datetime) {
    const d = new Date(raw)
    d.setDate(d.getDate() + days)
    return d.toISOString()
  }
  return isoDate(addDays(dayOf(raw, false)!, days))
}

/** The tighter of a search-bar bound and the range's own bound. */
const minBound = (user: string | undefined, ours: string) => (user && user < ours ? user : ours)
const maxBound = (user: string | undefined, ours: string) => (user && user > ours ? user : ours)
/** A lower bound every real date passes: as a range filter it only leaves NULLs out. */
const EARLIEST_DAY = '1900-01-01'

/** 'place' drags an Unscheduled card onto the timeline. */
type DragMode = 'move' | 'start' | 'end' | 'place'
interface Drag {
  id: string
  mode: DragMode
  originX: number
  originY: number
  /** Last pointer position. */
  x: number
  y: number
  pxPerDay: number
  /** The track's left edge at drag start: places the drop-day highlight. */
  trackLeft: number
  delta: number
  moved: boolean
}

/** A whole-day delta clamped so the end never precedes the start. */
function clampedDelta(mode: DragMode, delta: number, s: number, e: number): number {
  if (mode === 'start') return Math.min(delta, e - s)
  if (mode === 'end') return Math.max(delta, s - e)
  return delta
}

export interface GanttRendererProps<T extends HasId> {
  descriptor: ViewDescriptor<T>
  initialData: T[]
  actions: EntityActions<T>
  /** The entity's Gantt start and end date fields ('date' fields). */
  startField: string
  endField: string
  /** Reports the working record set up to TreeRenderer (see CalendarRenderer). */
  onRecordsChange?: (records: T[]) => void
  /** Set ⇒ fetch the visible range + unscheduled records from the server. */
  serverOptions?: EntityListOptions
  /** Set ⇒ draw dependency arrows from this entity's link rows (needs RelationOps.listPage). */
  dependencies?: GanttDependenciesConfig
  /** A color-tags many2many field (ViewModeDefaults.colorTagsField): bars take its colors. */
  colorTagsField?: string
  /** Set ⇒ the pinned scope's critical-path schedule (the `Critical path` toggle). */
  schedule?: GanttScheduleConfig
  /** Set ⇒ the pinned scope's baseline snapshot rows (the `Baseline` select + ghost bars). */
  baseline?: GanttBaselineConfig
  /** Set ⇒ the pinned scope's milestones, as diamonds on a row under the header. */
  milestones?: GanttMilestonesConfig
  /** Set ⇒ the pinned scope's plan exchange (the `Export` / `Import` menus, ADR-042). */
  exchange?: GanttExchangeConfig
  /** Set ⇒ the pinned scope's zones, as pastel bands behind the bars (ADR-050). */
  zones?: ZonesConfig
}

export function GanttRenderer<T extends HasId>({
  descriptor,
  initialData,
  actions,
  startField,
  endField,
  onRecordsChange,
  serverOptions,
  dependencies,
  colorTagsField,
  schedule,
  baseline,
  milestones,
  exchange,
  zones: zonesConfig,
}: GanttRendererProps<T>) {
  const t = useT()
  const theme = useTheme()
  // Every mark the timeline draws, from the encodings its legend lists.
  const taskMark = markOf(GANTT, 'gantt.task', theme)
  const slackMark = markOf(GANTT, 'gantt.slack', theme)
  const criticalDim = useUiStore((st) => st.criticalPath.dim)
  const baselineMark = markOf(GANTT, 'gantt.baseline', theme)
  const todayMark = markOf(GANTT, 'gantt.today', theme)
  const plainLink = markOf(GANTT, 'gantt.link', theme)
  const brokenLink = markOf(GANTT, 'gantt.violated', theme)
  const router = useRouter()
  const relationOps = useRelationOps()
  const canWrite = usePermission(`${descriptor.entity}:${descriptor.entity}:write`)
  const { formPath } = descriptor
  const [zoom, setZoom] = useState<Zoom>(() => readZoom(descriptor.entity))
  const [anchor, setAnchor] = useState(() => alignAnchor(readZoom(descriptor.entity), new Date()))
  const phone = usePhone()
  // Set while an image export runs: the whole project's span, every row unfolded, at a fixed width per day.
  const [exportSpan, setExportSpan] = useState<{ first: Date; last: Date } | null>(null)
  const range = exportSpan ? spanRange(zoom, exportSpan.first, exportSpan.last) : viewRange(zoom, anchor, phone)
  const totalDays = dayDiff(range.end, range.start)
  // The slider spans one view either side of its base; moving out of that (Today, Previous…) recenters it.
  const [sliderBase, setSliderBase] = useState(range.start)
  let sliderValue = dayDiff(range.start, sliderBase)
  if (!exportSpan && Math.abs(sliderValue) > totalDays) {
    setSliderBase(range.start)
    sliderValue = 0
  }
  const fromIso = isoDate(range.start)
  const untilIso = isoDate(range.end)

  const isDatetime = (name: string) => descriptor.fields.find((f) => f.name === name)?.widget === 'datetime'
  const startDatetime = isDatetime(startField)
  const endDatetime = isDatetime(endField)

  const [server, setServer] = useState<{ records: T[]; capped: boolean; range: string } | null>(null)
  const [loadError, setLoadError] = useState<SerializedError | null>(null)
  const serverKey = serverOptions && relationOps?.listPage ? JSON.stringify(serverOptions) : null
  // Bumped after a quick create: the visible range is read again.
  const [reloads, setReloads] = useState(0)
  useEffect(() => {
    const listPage = relationOps?.listPage
    if (serverKey == null || !listPage) {
      setServer(null)
      return
    }
    const opts = JSON.parse(serverKey) as EntityListOptions
    const scoped: EntityListOptions = {
      ...mergeListOptions(opts, {
        lt: { [startField]: minBound(opts.lt?.[startField], untilIso) },
        gte: { [endField]: maxBound(opts.gte?.[endField], fromIso) },
      }),
      order: startField,
      pageSize: GANTT_PAGE_SIZE,
    }
    let cancelled = false
    // Page until a short page — an estimated total (ADR-032) never bounds the loop.
    const loadRange = async () => {
      const rows: unknown[] = []
      for (let page = 1; ; page++) {
        const res = await listPage(descriptor.entity, { ...scoped, page })
        rows.push(...res.records)
        if (res.records.length < GANTT_PAGE_SIZE) return { rows, capped: false }
        if (rows.length >= GANTT_RECORD_CAP) {
          // One probe row past the cap: exactly GANTT_RECORD_CAP matches isn't "more".
          const probe = await listPage(descriptor.entity, { ...scoped, page: GANTT_RECORD_CAP + 1, pageSize: 1 })
          return { rows, capped: probe.records.length > 0 }
        }
      }
    }
    const unscheduled = (field: string) =>
      listPage(descriptor.entity, { ...mergeListOptions(opts, { empty: [field] }), pageSize: GANTT_UNSCHEDULED_LIMIT })
    void Promise.all([loadRange(), unscheduled(startField), unscheduled(endField)])
      .then(([inRange, noStart, noEnd]) => {
        if (cancelled) return
        const byId = new Map<string, T>()
        for (const r of [...inRange.rows, ...noStart.records, ...noEnd.records] as T[]) byId.set(r.id, r)
        setLoadError(null)
        setServer({ records: [...byId.values()], capped: inRange.capped, range: `${fromIso}|${untilIso}` })
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(serializeError(toApiError(e)))
      })
    return () => {
      cancelled = true
    }
  }, [serverKey, fromIso, untilIso, startField, endField, descriptor.entity, reloads])

  const { records, error, moveFields, addRecord } = useOptimisticFieldMove(server?.records ?? initialData, actions, startField)
  const quick = useQuickCreate(descriptor.entity, serverOptions ?? descriptor.listFilter, (created) => {
    addRecord(created as unknown as T)
    setReloads((n) => n + 1)
  })
  // A drag ending over a row fires a click there: not a quick create.
  const dragEndedAt = useRef(0)

  /** A click on a row's empty track: create a record on that day. */
  function onTrackClick(event: React.MouseEvent<HTMLElement>) {
    if (!quick.canCreate || Date.now() - dragEndedAt.current < 300 || !isEmptyZoneClick(event)) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const idx = Math.floor(((event.clientX - rect.left) / rect.width) * totalDays)
    if (idx < 0 || idx >= totalDays) return
    const day = addDays(range.start, idx)
    quick.open({
      [startField]: startDatetime ? day.toISOString() : isoDate(day),
      [endField]: endDatetime ? day.toISOString() : isoDate(day),
    })
  }
  const moveFieldsRef = useRef(moveFields)
  moveFieldsRef.current = moveFields
  useEffect(() => {
    onRecordsChange?.(records)
  }, [records, onRecordsChange])

  // A title field ('name'/'title') beats the layout's first field, which may be an order number.
  const labelField =
    descriptor.fields.find((f) => f.name === 'name' || f.name === 'title') ??
    orderedFields(descriptor, { exclude: [startField, endField], limit: 1 })[0]
  const orderField = descriptor.viewModeDefaults?.wbsOrderField
  // With an order number: "1.2 - Design", as List, Kanban and Calendar show it.
  const label = (record: T) =>
    (orderField && orderLabel(descriptor, orderField, record as Record<string, unknown>)) ||
    (labelField ? String((record as Record<string, unknown>)[labelField.name] ?? record.id) : record.id)
  const openForm = (record: T) => {
    if (formPath) router.push(erpPath(formPath.replace(':id', record.id)))
  }

  // Each record's [start, end] as day indexes from the range start.
  const allRows: { record: T; s: number; e: number }[] = []
  const unscheduled: T[] = []
  for (const record of records) {
    const values = record as Record<string, unknown>
    const s = dayOf(values[startField], startDatetime)
    const e = dayOf(values[endField], endDatetime)
    if (!s || !e) {
      unscheduled.push(record)
      continue
    }
    const si = dayDiff(s, range.start)
    const ei = Math.max(si, dayDiff(e, range.start))
    if (si < totalDays && ei >= 0) allRows.push({ record, s: si, e: ei })
  }
  allRows.sort((a, b) => a.s - b.s || a.e - b.e)
  // With a parent field (the WBS one), subtasks sit under their parent and fold with its chevron.
  const parentField = descriptor.viewModeDefaults?.wbsParentField
  const [collapsed, setCollapsedState] = useState<string[]>(() => readCollapsed(descriptor.entity))
  const setCollapsed = (ids: string[]) => {
    setCollapsedState(ids)
    writeCollapsed(descriptor.entity, ids)
  }
  const parentOf = (r: { record: T }) => {
    const p = parentField ? (r.record as Record<string, unknown>)[parentField] : null
    return typeof p === 'string' && p !== '' ? p : null
  }
  const tree = ganttTree(allRows, (r) => r.record.id, parentOf, new Set(exportSpan ? [] : collapsed))
  const rows = tree.map((n) => n.row)
  const allIds = new Set(allRows.map((r) => r.record.id))
  const parentIds = [...new Set(allRows.map(parentOf).filter((p): p is string => !!p && allIds.has(p)))]
  const toggleRow = (id: string) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id])
  // Anything folded: unfold everything; else fold every parent on screen.
  const toggleAll = () => setCollapsed(collapsed.length ? [] : parentIds)

  const colorsField = colorTagsFieldOf(descriptor as ViewDescriptor, colorTagsField)
  const { colors, groups: colorGroups, reload: reloadColors, ready: colorsReady } = useRecordColors(descriptor.entity, colorsField, allRows.map((r) => r.record.id))
  const [colorPicker, setColorPicker] = useState<{ record: T; anchor: HTMLElement } | null>(null)
  // The phone toolbar's More menu: the pinned-scope controls (Critical path, Baseline)
  // don't fit the 390px row, so they sit in it (the diagram canvas' pattern).
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null)
  // PNG/SVG/PDF of the whole timeline: every task of the list (every row unfolded) from the
  // first day one covers to the last, at the zoom's column size, with every dependency arrow.
  const [exportError, setExportError] = useState<SerializedError | null>(null)
  // While an image is captured: the legend drawn inside the captured element, under the diagram.
  const [exportLegend, setExportLegend] = useState(false)
  const roadmapRef = useRef<HTMLDivElement>(null)
  // Settled by the effect below the link reads, once the export's span has its tasks and links.
  const exportLoaded = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null)

  /** The first and last day the list's scheduled tasks cover: three one-row server probes
   * (earliest start, latest start, latest end), else the loaded records. Null when none. */
  const projectSpan = async (): Promise<{ first: Date; last: Date } | null> => {
    const listPage = relationOps?.listPage
    const days: Date[] = []
    if (serverKey != null && listPage) {
      const opts = JSON.parse(serverKey) as EntityListOptions
      // Both dates set (a range filter leaves NULLs out): an unscheduled task has no bar.
      const scheduled = mergeListOptions(opts, {
        gte: { [startField]: maxBound(opts.gte?.[startField], EARLIEST_DAY), [endField]: maxBound(opts.gte?.[endField], EARLIEST_DAY) },
      })
      const probe = async (field: string, desc: boolean, datetime: boolean) => {
        const res = await listPage(descriptor.entity, { ...scheduled, order: desc ? `-${field}` : field, page: 1, pageSize: 1 })
        const day = dayOf((res.records[0] as Record<string, unknown> | undefined)?.[field], datetime)
        if (day) days.push(day)
      }
      await Promise.all([probe(startField, false, startDatetime), probe(startField, true, startDatetime), probe(endField, true, endDatetime)])
    } else {
      for (const r of records as Record<string, unknown>[]) {
        const s = dayOf(r[startField], startDatetime)
        const e = dayOf(r[endField], endDatetime)
        if (s && e) days.push(s, e)
      }
    }
    if (!days.length) return null
    const times = days.map((d) => d.getTime())
    return { first: new Date(Math.min(...times)), last: new Date(Math.max(...times)) }
  }

  const exportImage = async (kind: 'png' | 'svg' | 'pdf', roadmapView = false) => {
    const el = roadmapView ? roadmapRef.current : gridRef.current
    if (!el) return
    setExportError(null)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // html-to-image and jspdf load on the first export, not with the Gantt.
      const m = await import('./diagram/export')
      let title = roadmapView ? `${t('Roadmap')} ${isoDate(new Date())}` : `${t('Gantt')} ${fromIso} – ${isoDate(addDays(range.end, -1))}`
      const span = roadmapView ? null : await projectSpan()
      if (span) {
        const loaded = new Promise<void>((resolve, reject) => {
          exportLoaded.current = { resolve, reject }
          timer = setTimeout(() => reject(new Error(t('The export timed out while loading the tasks.'))), EXPORT_LOAD_TIMEOUT_MS)
        })
        setExportSpan(span)
        await loaded
        // Let the widened, unfolded timeline paint before the capture.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const full = spanRange(zoom, span.first, span.last)
        title = `${t('Gantt')} ${isoDate(full.start)} – ${isoDate(addDays(full.end, -1))}`
      }
      const background = theme.palette.background.paper
      flushSync(() => setExportLegend(true))
      if (kind === 'png') await m.exportElementPng(el, title, background)
      else if (kind === 'svg') await m.exportElementSvg(el, title, background)
      else await m.exportElementPdf(el, { title, date: new Date(), background }, title)
    } catch (e: unknown) {
      setExportError(serializeError(toApiError(e)))
    } finally {
      clearTimeout(timer)
      exportLoaded.current = null
      setExportSpan(null)
      setExportLegend(false)
    }
  }

  const trackRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  // Shift + wheel over the timeline moves it back and forth. Native listener:
  // React's onWheel is passive, so it couldn't stop the page scrolling sideways.
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    let pending = 0
    const onWheel = (e: WheelEvent) => {
      if (!e.shiftKey) return
      // Browsers turn a shifted wheel into deltaX; some keep deltaY. Lines (Firefox) → px.
      const delta = (e.deltaX || e.deltaY) * (e.deltaMode === 1 ? 16 : 1)
      if (!delta) return
      e.preventDefault()
      pending += delta
      const steps = Math.trunc(pending / WHEEL_STEP_PX)
      if (steps === 0) return
      pending -= steps * WHEEL_STEP_PX
      setAnchor((a) => scrollAnchor(zoom, a, steps))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoom])
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)

  /** Dragging the timeline's empty area (a finger swipe on phone) pans it by whole days. */
  function startPan(event: React.PointerEvent) {
    if (event.button !== 0 || dragRef.current || (event.target as Element).closest('button, a, input, [role="button"]')) return
    const width = trackRef.current?.getBoundingClientRect().width ?? 0
    if (width <= 0) return
    const pan = { x: event.clientX, anchor: range.start, pxPerDay: width / totalDays, moved: false }
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - pan.x
      if (!pan.moved && Math.abs(dx) < 6) return
      pan.moved = true
      setAnchor(addDays(pan.anchor, -Math.round(dx / pan.pxPerDay)))
    }
    const stop = () => {
      // A pan ending over a row fires a click there: not a quick create.
      if (pan.moved) dragEndedAt.current = Date.now()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }
  // Records with a write in flight: no new move until it settles, so a late
  // failure can't revert over a newer move.
  const pendingRef = useRef(new Set<string>())
  // Undo/redo of this view's own writes: bar dates and dependency links.
  const [historyError, setHistoryError] = useState<SerializedError | null>(null)
  const history = useUndoHistory((e) => {
    // A refused date write already shows the move's own error.
    if (!(e instanceof RefusedMove)) setHistoryError(serializeError(toApiError(e)))
  })
  const mustMove = async (id: string, patch: Record<string, unknown>) => {
    if (!(await moveFieldsRef.current(id, patch))) throw new RefusedMove()
  }
  const [recheck, setRecheck] = useState<{ id: string; patch: Record<string, unknown> } | null>(null)

  function startDrag(event: React.PointerEvent, id: string, mode: DragMode) {
    // Only the main button drags (or, unmoved, opens the form): a right click keeps the bar's context menu.
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    if (pendingRef.current.has(id)) return
    const rect = trackRef.current?.getBoundingClientRect()
    const width = rect?.width ?? 0
    const { clientX: x, clientY: y } = event
    const next = { id, mode, originX: x, originY: y, x, y, pxPerDay: width / totalDays, trackLeft: rect?.left ?? 0, delta: 0, moved: false }
    dragRef.current = next
    setDrag(next)
  }

  function commit(values: Record<string, unknown>, id: string, patch: Record<string, unknown>, startWins: boolean) {
    // Day-level clamping can still invert two instants on the same day: keep end >= start.
    if (startDatetime && endDatetime) {
      const s = String(patch[startField] ?? values[startField])
      const e = String(patch[endField] ?? values[endField])
      if (Date.parse(e) < Date.parse(s)) {
        if (startWins) patch[endField] = s
        else patch[startField] = e
      }
    }
    pendingRef.current.add(id)
    const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, values[k] ?? null]))
    void moveFields(id, patch).then((ok) => {
      if (ok) history.push({ undo: () => mustMove(id, previous), redo: () => mustMove(id, patch) })
    }).finally(() => {
      pendingRef.current.delete(id)
      // The links this bar touches may no longer fit their type (checked once rows are current).
      setRecheck({ id, patch })
    })
  }

  /** Moves a bar (or one of its ends) by whole days, through the optimistic hook. */
  function shiftRow(row: { record: T; s: number; e: number }, mode: DragMode, rawDelta: number) {
    const delta = clampedDelta(mode, rawDelta, row.s, row.e)
    if (delta === 0) return
    const values = row.record as Record<string, unknown>
    const patch: Record<string, unknown> = {}
    if (mode !== 'end') patch[startField] = shiftValue(String(values[startField]), delta, startDatetime)
    if (mode !== 'start') patch[endField] = shiftValue(String(values[endField]), delta, endDatetime)
    commit(values, row.record.id, patch, mode !== 'start')
  }

  /** The accessible equivalent of a drag, outside the drawing: the same
   * guarded `shiftRow` path (pending guard, clamping, commit, history), so a
   * touch or keyboard user gets the move/resize without the fine handles. */
  function adjustRow(row: { record: T; s: number; e: number }, mode: DragMode, delta: number) {
    if (!canWrite || pendingRef.current.has(row.record.id)) return
    shiftRow(row, mode, delta)
  }

  /** Schedules an Unscheduled record from `day`: its end is kept when not
   * before that day, else the bar is one day long. */
  function placeRecord(record: T, day: Date) {
    const values = record as Record<string, unknown>
    const rawStart = values[startField]
    const oldStart = dayOf(rawStart, startDatetime)
    const start = oldStart
      ? shiftValue(String(rawStart), dayDiff(day, oldStart), startDatetime)
      : startDatetime ? day.toISOString() : isoDate(day)
    const patch: Record<string, unknown> = { [startField]: start }
    const oldEnd = dayOf(values[endField], endDatetime)
    if (!oldEnd || oldEnd < day) {
      patch[endField] = !endDatetime ? isoDate(day) : startDatetime ? start : day.toISOString()
    }
    commit(values, record.id, patch, true)
  }

  /** A bar dropped off the timeline: its start is cleared (the end, e.g. a
   * deadline, is kept), so it returns to the Unscheduled panel — undoable. */
  function unschedule(record: T) {
    const start = (record as Record<string, unknown>)[startField]
    commit(record as Record<string, unknown>, record.id, { [startField]: null }, true)
    useUndoToastStore.getState().show({
      message: `${t('Unscheduled')} "${label(record)}"`,
      // The toast outlives this render: go through the ref to the latest moveFields.
      onRecover: () => void moveFieldsRef.current(record.id, { [startField]: start }),
    })
  }

  function finishDrag() {
    const d = dragRef.current
    dragRef.current = null
    setDrag(null)
    if (!d) return
    dragEndedAt.current = Date.now()
    const track = trackRef.current?.getBoundingClientRect()
    const grid = gridRef.current?.getBoundingClientRect()
    const onTimeline =
      !!track && !!grid && track.width > 0 && d.x >= track.left && d.x < track.right && d.y >= grid.top && d.y <= grid.bottom
    if (d.mode === 'place') {
      const record = unscheduled.find((r) => r.id === d.id)
      if (!record) return
      if (!d.moved) return openForm(record)
      if (!onTimeline) return
      placeRecord(record, addDays(range.start, Math.floor(((d.x - track.left) / track.width) * totalDays)))
      return
    }
    const row = rows.find((r) => r.record.id === d.id)
    if (!row) return
    if (d.mode === 'move' && !d.moved) return openForm(row.record)
    if (d.mode === 'move' && !onTimeline) return unschedule(row.record)
    shiftRow(row, d.mode, d.delta)
  }

  function onBarKey(event: React.KeyboardEvent, row: { record: T; s: number; e: number }) {
    if (event.key === 'Enter') return openForm(row.record)
    if (!canWrite || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    if (event.ctrlKey || event.metaKey || pendingRef.current.has(row.record.id)) return
    event.preventDefault()
    shiftRow(row, event.shiftKey ? 'end' : event.altKey ? 'start' : 'move', event.key === 'ArrowRight' ? 1 : -1)
  }

  // Dependency links touching the visible rows, read in id chunks. Keyed on the
  // id set (not the date order): a move never changes the links, arrows follow `rows`.
  const [links, setLinks] = useState<Record<string, unknown>[]>([])
  // The row ids `links` were last read for (the export waits until they match the rows).
  const [linksFor, setLinksFor] = useState<string | null>(null)
  const depKey = dependencies && relationOps?.listPage ? JSON.stringify(dependencies) : null
  const rowIdsKey = allRows
    .map((r) => r.record.id)
    .sort()
    .join(',')
  useEffect(() => {
    const listPage = relationOps?.listPage
    if (depKey == null || !listPage || rowIdsKey === '') {
      setLinks([])
      setLinksFor(rowIdsKey)
      return
    }
    const dep = JSON.parse(depKey) as GanttDependenciesConfig
    const ids = rowIdsKey.split(',')
    let cancelled = false
    const load = async () => {
      const out: Record<string, unknown>[] = []
      for (let i = 0; i < ids.length; i += GANTT_LINK_CHUNK) {
        const chunk = ids.slice(i, i + GANTT_LINK_CHUNK)
        for (let page = 1; ; page++) {
          const res = await listPage(dep.entity, {
            in: { [dep.toField]: chunk },
            order: dep.toField,
            page,
            pageSize: GANTT_PAGE_SIZE,
          })
          out.push(...(res.records as Record<string, unknown>[]))
          if (res.records.length < GANTT_PAGE_SIZE) break
        }
      }
      return out
    }
    void load()
      .then((rs) => {
        if (cancelled) return
        setLinks(rs)
        setLinksFor(rowIdsKey)
      })
      // Arrows are decoration: a refused read (no right on the link entity) just draws none.
      .catch(() => {
        if (cancelled) return
        setLinks([])
        setLinksFor(rowIdsKey)
      })
    return () => {
      cancelled = true
    }
  }, [depKey, rowIdsKey])

  // The pinned scope, or null when the list is not pinned: the schedule and the
  // baselines exist for a pinned project only (the search bar's single-value pin).
  const schedulePin = schedule && relationOps?.get ? pinnedId(serverOptions, schedule.scopeField) : null
  const baselinePin = baseline && relationOps?.listPage ? pinnedId(serverOptions, baseline.scopeField) : null

  // The critical path overlay, shown or not per user (useUiStore.criticalPath).
  const criticalOn = useUiStore((st) => st.criticalPath.show)
  const setCriticalPath = useUiStore((st) => st.setCriticalPath)
  const onCriticalToggle = () => setCriticalPath({ show: !criticalOn })
  // The critical path's end point: '' = the project finish, else a milestone whose tasks' longest path is traced.
  const [endPoint, setEndPoint] = useState('')
  useEffect(() => {
    setEndPoint('')
  }, [schedulePin])

  // Bumped by a link edit or a settings save: the schedule is read again.
  const [linkVersion, setLinkVersion] = useState(0)
  // The pinned project's schedule (criticality.ts), read once per pin, toggle, end point
  // and version, so a bar move never refetches it.
  const scheduleData = useSchedule(schedule, schedulePin, { enabled: criticalOn, milestone: endPoint, version: linkVersion })
  const [settingsError, setSettingsError] = useState<string | null>(null)

  // The pinned project's baselines, newest first (the server caps them: one page).
  const [baselines, setBaselines] = useState<{ id: string; name: string }[]>([])
  const baselineKey = baselinePin && baseline ? JSON.stringify(baseline) : null
  const [pickedBaseline, setPickedBaseline] = useState('')
  useEffect(() => {
    if (baselineKey == null || !baselinePin || !relationOps?.listPage) {
      setBaselines([])
      return
    }
    const cfg = JSON.parse(baselineKey) as GanttBaselineConfig
    let cancelled = false
    relationOps
      .listPage(cfg.entity, { filter: { [cfg.scopeField]: baselinePin }, order: '-created_at', pageSize: 100 })
      .then((page) => {
        if (cancelled) return
        setBaselines(page.records.map((r) => ({ id: r.id, name: String(r.name ?? '') })))
      })
      .catch(() => {
        if (!cancelled) setBaselines([])
      })
    return () => {
      cancelled = true
    }
  }, [baselineKey, baselinePin])
  // A different pinned project starts with no baseline picked.
  useEffect(() => {
    setPickedBaseline('')
  }, [baselinePin])

  // The picked baseline's task rows for the visible rows, read in id chunks (the
  // dependency-links pattern): a ghost bar under every task the snapshot holds.
  const [baselineBars, setBaselineBars] = useState<Map<string, { start: Date; end: Date }>>(new Map())
  // The baseline and row ids `baselineBars` were last settled for (the export waits for them).
  const baselineReadKey = `${pickedBaseline}|${rowIdsKey}`
  const [baselineFor, setBaselineFor] = useState<string | null>(null)
  useEffect(() => {
    if (baselineKey == null || !baselinePin || !pickedBaseline || !relationOps?.listPage || rowIdsKey === '') {
      setBaselineBars(new Map())
      setBaselineFor(baselineReadKey)
      return
    }
    const cfg = JSON.parse(baselineKey) as GanttBaselineConfig
    const ids = rowIdsKey.split(',')
    const listPage = relationOps.listPage
    let cancelled = false
    const load = async () => {
      const out: Record<string, unknown>[] = []
      for (let i = 0; i < ids.length; i += BASELINE_CHUNK) {
        const chunk = ids.slice(i, i + BASELINE_CHUNK)
        for (let page = 1; ; page++) {
          const res = await listPage(cfg.taskEntity, {
            // `baseline_id` is the task entity's FK to its baseline (the WP3 baseline schema).
            filter: { [cfg.scopeField]: baselinePin, baseline_id: pickedBaseline },
            in: { [cfg.linkField]: chunk },
            page,
            pageSize: BASELINE_CHUNK,
          })
          out.push(...(res.records as Record<string, unknown>[]))
          if (res.records.length < BASELINE_CHUNK) break
        }
      }
      return out
    }
    void load()
      .then((rs) => {
        if (cancelled) return
        const m = new Map<string, { start: Date; end: Date }>()
        for (const r of rs) {
          const start = dayOf(r[cfg.startField], isDatetime(cfg.startField))
          const end = dayOf(r[cfg.endField], isDatetime(cfg.endField))
          if (!start || !end) continue
          m.set(String(r[cfg.linkField]), { start, end })
        }
        setBaselineBars(m)
        setBaselineFor(baselineReadKey)
      })
      .catch(() => {
        if (cancelled) return
        setBaselineBars(new Map())
        setBaselineFor(baselineReadKey)
      })
    return () => {
      cancelled = true
    }
  }, [baselineKey, baselinePin, pickedBaseline, rowIdsKey])
  // An export waits for its span's tasks (the range read), for the rows to show them (the
  // optimistic copy takes them one render later: until then the ids are still the screen's),
  // and for those rows' links and colors before the capture.
  const exportReady =
    !!exportSpan &&
    (serverKey == null || (server?.range === `${fromIso}|${untilIso}` && records === server.records)) &&
    (depKey == null || linksFor === rowIdsKey) &&
    colorsReady &&
    baselineFor === baselineReadKey
  useEffect(() => {
    const waiter = exportLoaded.current
    if (!exportSpan || !waiter) return
    if (loadError) waiter.reject(new Error(loadError.message))
    else if (exportReady) waiter.resolve()
  }, [exportSpan, exportReady, loadError])

  // The pinned scope's milestones, read once per pinned id (a few per project: one page).
  const milestonePin = milestones && relationOps?.listPage ? pinnedId(serverOptions, milestones.scopeField) : null
  const milestoneKey = milestonePin && milestones ? JSON.stringify(milestones) : null
  const [milestoneRows, setMilestoneRows] = useState<{ id: string; name: string; day: Date; reached: boolean }[]>([])
  useEffect(() => {
    if (milestoneKey == null || !milestonePin || !relationOps?.listPage) {
      setMilestoneRows([])
      return
    }
    const cfg = JSON.parse(milestoneKey) as GanttMilestonesConfig
    let cancelled = false
    relationOps
      .listPage(cfg.entity, { filter: { [cfg.scopeField]: milestonePin }, order: cfg.dateField, pageSize: GANTT_PAGE_SIZE })
      .then((page) => {
        if (cancelled) return
        const out: { id: string; name: string; day: Date; reached: boolean }[] = []
        for (const r of page.records as Record<string, unknown>[]) {
          // The date prefix, not the instant: a deadline is a day, whatever the zone.
          const day = dayOf(r[cfg.dateField], false)
          if (day) out.push({ id: String(r.id), name: String(r[cfg.labelField] ?? ''), day, reached: cfg.reachedField ? r[cfg.reachedField] === true : false })
        }
        setMilestoneRows(out)
      })
      // Decoration, like the arrows: a refused read draws no milestone.
      .catch(() => {
        if (!cancelled) setMilestoneRows([])
      })
    return () => {
      cancelled = true
    }
  }, [milestoneKey, milestonePin])
  // The pinned scope's zones (ADR-050), drawn as bands behind the bars and on the roadmap.
  const zonePin = zonesConfig ? pinnedId(serverOptions, zonesConfig.scopeField) : null
  const { zones: zoneRows, hidden: zonesHidden } = useZones(zonesConfig, zonePin)
  const setZonesHidden = useUiStore((s) => s.setZonesHidden)

  // Plan exchange (ADR-042): the Export/Import menus belong to one project, so they
  // appear only while the list is pinned to one. Import is the manager's privilege:
  // the module names a guard, resolved exactly like the OBS renderer's `canEdit`
  // (same registry, same scope id and ops arguments) — and Go re-checks it anyway.
  const exchangePin = exchange ? pinnedId(serverOptions, exchange.scopeField) : null


  const finishRef = useRef(finishDrag)
  finishRef.current = finishDrag

  const dragging = drag != null
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d) return
      const dx = e.clientX - d.originX
      const next = {
        ...d,
        x: e.clientX,
        y: e.clientY,
        delta: d.pxPerDay > 0 ? Math.round(dx / d.pxPerDay) : 0,
        moved: d.moved || Math.abs(dx) > 3 || Math.abs(e.clientY - d.originY) > 3,
      }
      dragRef.current = next
      setDrag(next)
    }
    const onUp = () => finishRef.current()
    // A cancelled pointer (scroll takeover, lost touch) drops the drag: no write.
    const onCancel = () => {
      dragRef.current = null
      setDrag(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [dragging])

  const pct = (days: number) => `${(days / totalDays) * 100}%`
  // An Unscheduled card being dragged: its floating preview, and the day it would land on.
  const placing = drag?.mode === 'place' && drag.moved ? (unscheduled.find((r) => r.id === drag.id) ?? null) : null
  const hoverDay = placing && drag && drag.pxPerDay > 0 ? Math.floor((drag.x - drag.trackLeft) / drag.pxPerDay) : -1
  const dropDay = hoverDay >= 0 && hoverDay < totalDays ? hoverDay : null
  const handleSx = { position: 'absolute', top: 0, bottom: 0, width: phone ? 16 : 8, cursor: 'ew-resize', touchAction: 'none' } as const

  /** The picked baseline's snapshot of this row: a 6px ghost bar under the live one,
   * clipped to the visible range like the bar itself. Rows the snapshot lacks get none. */
  function ghostBar(row: { record: T; s: number; e: number }) {
    if (!pickedBaseline) return null
    const g = baselineBars.get(row.record.id)
    if (!g) return null
    const si = dayDiff(g.start, range.start)
    const ei = Math.max(si, dayDiff(g.end, range.start))
    if (si >= totalDays || ei < 0) return null
    const left = Math.max(si, 0)
    const right = Math.min(ei + 1, totalDays)
    if (right <= left) return null
    return (
      <Box
        data-testid={`gantt-baseline-${row.record.id}`}
        aria-hidden
        sx={{ position: 'absolute', bottom: 0, height: baselineMark.width, bgcolor: baselineMark.color, borderRadius: 0.5, pointerEvents: 'none' }}
        style={{ left: pct(left), width: pct(right - left) }}
      />
    )
  }

  // The slack after a scheduled bar: a hatched tail as long as its total slack (days).
  function slackTail(row: { record: T; e: number }) {
    const sched = criticalOn && scheduleData && !scheduleData.cycle ? scheduleData.tasks.get(row.record.id) : undefined
    if (!sched || sched.summary || sched.slack < 0.05) return null
    const left = Math.max(row.e + 1, 0)
    const right = Math.min(row.e + 1 + sched.slack, totalDays)
    if (right <= left) return null
    return (
      <Box
        data-testid={`gantt-slack-${row.record.id}`}
        aria-hidden
        sx={{ position: 'absolute', top: 8, bottom: 8, borderRadius: 0.5, pointerEvents: 'none', backgroundImage: slackPattern(slackMark.color), border: 1, borderColor: slackMark.color }}
        style={{ left: pct(left), width: pct(right - left) }}
      />
    )
  }

  function bar(row: { record: T; s: number; e: number }) {
    const { record, s, e } = row
    let [bs, be] = [s, e]
    if (drag?.id === record.id) {
      const delta = clampedDelta(drag.mode, drag.delta, s, e)
      if (drag.mode !== 'end') bs += delta
      if (drag.mode !== 'start') be += delta
    }
    const left = Math.max(bs, 0)
    const right = Math.min(be + 1, totalDays)
    if (right <= left) return null
    // The schedule overlay (toggle on): the bar takes its class's outline (criticality.ts:
    // thick solid red, dashed amber), and its figures and reason ride the label and tooltip —
    // a non-color cue as well as the color one.
    const sched = criticalOn && scheduleData && !scheduleData.cycle ? scheduleData.tasks.get(record.id) : undefined
    const classMark = sched && !sched.summary ? taskClassMark(sched.criticality, theme, 'bar', taskMark.color) : null
    const summary = sched && !sched.summary && scheduleData ? scheduleSummary(sched, scheduleData, t, (d) => scheduleDate(scheduleData, d).toLocaleDateString()) : ''
    const dimmed = criticalDim && sched && sched.criticality === 'normal' 
    return (
      <Box
        data-testid={`gantt-bar-${record.id}`}
        title={summary ? `${label(record)}\n${summary}` : label(record)}
        role="button"
        tabIndex={0}
        data-criticality={sched?.criticality}
        aria-label={`${label(record)}: ${addDays(range.start, s).toLocaleDateString()} – ${addDays(range.start, e).toLocaleDateString()}${summary ? `, ${summary}` : ''}`}
        data-gantt-bar={record.id}
        onPointerEnter={() => setHovered(record.id)}
        onPointerLeave={() => setHovered(null)}
        onKeyDown={(ev) => onBarKey(ev, row)}
        onPointerDown={canWrite ? (ev) => startDrag(ev, record.id, 'move') : undefined}
        onClick={canWrite ? undefined : () => openForm(record)}
        onContextMenu={
          canCreateLinks
            ? (ev) => {
                ev.preventDefault()
                // A keyboard context menu (Shift+F10) reports 0,0: open by the bar instead.
                const r = ev.currentTarget.getBoundingClientRect()
                setBarMenu({ task: record, x: ev.clientX || r.left, y: ev.clientY || r.bottom })
              }
            : undefined
        }
        sx={{
          position: 'absolute',
          top: 4,
          bottom: 4,
          bgcolor: taskMark.color,
          '&:hover [data-gantt-dot], &:focus-visible [data-gantt-dot]': { opacity: 1 },
          borderRadius: 1,
          cursor: canWrite ? 'grab' : formPath ? 'pointer' : 'default',
          touchAction: 'none',
          opacity: drag?.id === record.id ? 0.8 : (lit && !lit.has(record.id)) || dimmed ? DIM_OPACITY : 1,
          transition: 'opacity 120ms',
        }}
        style={{
          left: pct(left),
          width: pct(right - left),
          ...(classMark && sched?.criticality !== 'normal'
            ? { outlineWidth: `${classMark.width}px`, outlineStyle: classMark.dash ? 'dashed' : 'solid', outlineColor: classMark.outline }
            : {}),
          ...(colors.get(record.id) ? { background: colorStripes(colors.get(record.id)!, 'to bottom') } : {}),
        }}
      >
        {canWrite ? (
          <>
            <Box
              data-testid={`gantt-handle-start-${record.id}`}
              onPointerDown={(ev) => startDrag(ev, record.id, 'start')}
              sx={{ ...handleSx, left: 0 }}
            />
            <Box
              data-testid={`gantt-handle-end-${record.id}`}
              onPointerDown={(ev) => startDrag(ev, record.id, 'end')}
              sx={{ ...handleSx, right: 0 }}
            />
          </>
        ) : null}
        {canCreateLinks
          ? (['start', 'end'] as const).map((edge) => (
              // Link dots sit just outside the bar ends, apart from the resize handles.
              <Box
                key={edge}
                data-testid={`gantt-dot-${edge}-${record.id}`}
                data-gantt-dot={`${record.id}:${edge}`}
                aria-hidden
                onPointerDown={(ev) => startLinkDrag(ev, record, edge)}
                sx={{
                  position: 'absolute',
                  top: '50%',
                  [edge === 'start' ? 'left' : 'right']: phone ? -16 : -12,
                  width: phone ? 14 : 10,
                  height: phone ? 14 : 10,
                  mt: phone ? '-7px' : '-5px',
                  borderRadius: '50%',
                  bgcolor: 'background.paper',
                  border: 2,
                  borderColor: 'primary.main',
                  cursor: 'crosshair',
                  touchAction: 'none',
                  opacity: linkDrag ? 1 : 0,
                  zIndex: 1,
                }}
              />
            ))
          : null}
        {/* A text cue on wide bars: the dates, not the fill alone, say when it
            runs. Narrow bars keep the accessible name instead, and custom
            color stripes stay text-free so the dates stay readable. */}
        {right - left >= Math.max(3, Math.ceil(totalDays * 0.12)) && !colors.get(record.id) ? (
          <Typography
            variant="caption"
            aria-hidden
            sx={{
              position: 'absolute',
              left: 6,
              top: '50%',
              transform: 'translateY(-50%)',
              maxWidth: 'calc(100% - 12px)',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
              color: 'primary.contrastText',
              fontWeight: 600,
              pointerEvents: 'none',
            }}
          >
            {addDays(range.start, bs).toLocaleDateString()} – {addDays(range.start, be).toLocaleDateString()}
          </Typography>
        ) : null}
      </Box>
    )
  }

  const now = new Date()
  const todayIdx = dayDiff(new Date(now.getFullYear(), now.getMonth(), now.getDate()), range.start)
  const visibleMilestones = milestoneRows.filter((m) => {
    const d = dayDiff(m.day, range.start)
    return d >= 0 && d < totalDays
  })
  const [roadmapPicked, setRoadmapPicked] = useState(() => readRoadmap(descriptor.entity))
  // Roadmap needs the pinned scope's milestones; unpinned, the Gantt shows its timeline.
  const roadmapOn = roadmapPicked && milestonePin != null
  const viewToggle = milestonePin ? (
    <ToggleButtonGroup
      size="small"
      exclusive
      value={roadmapOn ? 'roadmap' : 'timeline'}
      onChange={(_e, next: string | null) => {
        if (!next) return
        setRoadmapPicked(next === 'roadmap')
        writeRoadmap(descriptor.entity, next === 'roadmap')
      }}
      aria-label={t('Gantt view')}
    >
      <ToggleButton value="timeline">{t('Timeline')}</ToggleButton>
      <ToggleButton value="roadmap">{t('Roadmap')}</ToggleButton>
    </ToggleButtonGroup>
  ) : null
  // Zones overlapping the range, clipped to it; their titles get a row of their own under the header.
  const shownZones = (zonesHidden ? [] : zoneRows)
    .map((z) => ({ ...z, from: Math.max(dayDiff(z.start, range.start), 0), to: Math.min(dayDiff(z.end, range.start) + 1, totalDays) }))
    .filter((z) => z.to > z.from)
  const lanes = zoneLanes(shownZones)
  const zoneRow = shownZones.length > 0 ? 1 : 0
  // The zone and milestone rows sit right under the header and push the task rows down.
  const msOnly = milestoneRows.length > 0 ? 1 : 0
  const msRow = zoneRow + msOnly
  const rowY = (i: number) => HEADER_H + ROW_GAP + (i + msRow) * (ROW_H + ROW_GAP) + ROW_H / 2
  const rowIndex = new Map(rows.map((r, i) => [r.record.id, i]))
  const clampDays = (days: number) => Math.min(Math.max(days, 0), totalDays)
  type Arrow = { id: string; x1: number; y1: number; x2: number; y2: number; type: string; lag: number; manual: boolean; violated: boolean; from: T; to: T }
  const arrows: Arrow[] = []
  if (dependencies) {
    for (const link of links) {
      const from = rowIndex.get(String(link[dependencies.fromField]))
      const to = rowIndex.get(String(link[dependencies.toField]))
      if (from == null || to == null) continue
      const type = (dependencies.typeField && String(link[dependencies.typeField] ?? '')) || 'fs'
      const lag = dependencies.lagField ? Number(link[dependencies.lagField]) || 0 : 0
      // fs: end to start, ss: start to start, ff: end to end, sf: start to end.
      const x1 = type === 'ss' || type === 'sf' ? rows[from].s : rows[from].e + 1
      const x2 = type === 'ff' || type === 'sf' ? rows[to].e + 1 : rows[to].s
      arrows.push({
        id: String(link.id),
        x1,
        y1: rowY(from),
        x2,
        y2: rowY(to),
        type,
        lag,
        manual: dependencies.manualField ? link[dependencies.manualField] === true : true,
        // The planned dates break the link: the schedule pushes the early date, never the planned one.
        violated: x2 < x1 + lag,
        from: rows[from].record,
        to: rows[to].record,
      })
    }
  }
  // Links are edited where the relation type is stored and the link entity may be written.
  const canEditLinks = usePermission(dependencies ? `${dependencies.entity}:${dependencies.entity}:write` : '') && !!dependencies?.typeField && !!relationOps?.update
  const canCreateLinks = canEditLinks && !!relationOps?.create
  // The wizard: editing an arrow, or creating a link from a task (drag between two bars'
  // dots — type and tasks prefilled — or the bar's context menu).
  const [wizard, setWizard] = useState<
    | { mode: 'edit'; arrow: Arrow }
    | { mode: 'create'; task: T; initial?: { type: string; role: WizardRole; other: string } }
    | null
  >(null)
  const [barMenu, setBarMenu] = useState<{ task: T; x: number; y: number } | null>(null)
  // A link being drawn from a bar's dot: the source and where the pointer is (client px).
  const [linkDrag, setLinkDrag] = useState<{ task: T; edge: 'start' | 'end'; x0: number; y0: number; x: number; y: number } | null>(null)
  const linkDragRef = useRef(linkDrag)
  // The hovered bar's whole network (parents/subtasks and predecessors/successors, at any
  // depth) keeps its look, the rest fades. Never while dragging or exporting.
  const [hovered, setHovered] = useState<string | null>(null)
  const lit =
    hovered && !drag && !linkDrag && !exportSpan
      ? relatedIds(hovered, [
          // Every row and link read, not only the drawn ones: a folded task doesn't cut the chain.
          ...allRows.flatMap((r) => (parentOf(r) ? [[parentOf(r)!, r.record.id] as const] : [])),
          ...(dependencies ? links.map((l) => [String(l[dependencies.fromField]), String(l[dependencies.toField])] as const) : []),
        ])
      : null
  linkDragRef.current = linkDrag
  const recordById = new Map([...allRows.map((r) => [r.record.id, r.record] as const), ...unscheduled.map((r) => [r.id, r] as const)])
  useEffect(() => {
    if (!linkDrag) return
    const onMove = (ev: PointerEvent) => setLinkDrag((d) => (d ? { ...d, x: ev.clientX, y: ev.clientY } : d))
    const onUp = (ev: PointerEvent) => {
      const d = linkDragRef.current
      setLinkDrag(null)
      if (!d) return
      // A dot names its edge; a bar body takes the edge nearer the pointer.
      const el = document.elementFromPoint(ev.clientX, ev.clientY)
      const dot = el?.closest<HTMLElement>('[data-gantt-dot]')
      const barEl = dot ?? el?.closest<HTMLElement>('[data-gantt-bar]')
      const id = barEl?.dataset.ganttDot?.split(':')[0] ?? barEl?.dataset.ganttBar
      if (!barEl || !id || id === d.task.id) return
      let edge = barEl.dataset.ganttDot?.split(':')[1] as 'start' | 'end' | undefined
      if (!edge) {
        const r = barEl.getBoundingClientRect()
        edge = ev.clientX < r.left + r.width / 2 ? 'start' : 'end'
      }
      const type = typeFromEdges(d.edge, edge)
      // Drawn again between two linked bars: the new edge pair retypes that link.
      const existing = arrowsRef.current.find((a) => (a.from.id === d.task.id && a.to.id === id) || (a.from.id === id && a.to.id === d.task.id))
      if (existing) {
        if (existing.from.id === d.task.id && existing.type !== type) retype(existing, type)
        return
      }
      setWizard({ mode: 'create', task: d.task, initial: { type, role: 'predecessor', other: id } })
    }
    const onCancel = () => setLinkDrag(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [linkDrag != null])
  const startLinkDrag = (ev: React.PointerEvent, task: T, edge: 'start' | 'end') => {
    ev.stopPropagation()
    ev.preventDefault()
    setLinkDrag({ task, edge, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY })
  }
  // The wizard's task step: the tasks sharing the anchor's scope (its project), and the links read.
  const wizardTasks = (anchor: T) => {
    const scope = dependencies?.scopeField
    return [...recordById.values()]
      .filter((r) => !scope || (r as Record<string, unknown>)[scope] === (anchor as Record<string, unknown>)[scope])
      .map((r) => ({ id: r.id, name: label(r) }))
  }
  const wizardLinks = dependencies ? links.map((l) => ({ from: String(l[dependencies.fromField]), to: String(l[dependencies.toField]) })) : []
  const insertLink = async (body: Record<string, unknown>) => {
    if (!dependencies || !relationOps) return
    const created = await relationOps.create(dependencies.entity, body)
    setLinks((ls) => [...ls, { ...body, ...created }])
    setLinkVersion((n) => n + 1)
  }
  const createLink = async (v: WizardValue, manual: boolean) => {
    if (!dependencies) return
    const body: Record<string, unknown> = { [dependencies.fromField]: v.from, [dependencies.toField]: v.to }
    if (dependencies.typeField) body[dependencies.typeField] = v.type
    if (dependencies.lagField) body[dependencies.lagField] = v.lag
    if (dependencies.manualField) body[dependencies.manualField] = manual
    await insertLink(body)
    history.push({ undo: () => saveLink(pairId(v.from, v.to), null), redo: () => insertLink(body) })
  }
  const arrowsRef = useRef(arrows)
  arrowsRef.current = arrows
  const linksRef = useRef(links)
  linksRef.current = links
  // History entries find a link by its two tasks: an undone delete re-creates it under a new id.
  const pairId = (from: string, to: string) => {
    const l = dependencies && linksRef.current.find((x) => String(x[dependencies.fromField]) === from && String(x[dependencies.toField]) === to)
    if (!l) throw new Error(t('This dependency no longer exists.'))
    return String(l.id)
  }
  const linkFields = (a: Arrow) => ({
    ...typePatch(a.type, a.manual),
    ...(dependencies?.lagField ? { [dependencies.lagField]: a.lag } : {}),
  })
  /** Changes a link and records it: undo puts back what `a` held. */
  const changeLink = async (a: Arrow, patch: Record<string, unknown>) => {
    const before = linkFields(a)
    const [from, to] = [a.from.id, a.to.id]
    await saveLink(a.id, patch)
    history.push({ undo: () => saveLink(pairId(from, to), before), redo: () => saveLink(pairId(from, to), patch) })
  }
  const deleteLink = async (a: Arrow) => {
    const body = { [dependencies!.fromField]: a.from.id, [dependencies!.toField]: a.to.id, ...linkFields(a) }
    await saveLink(a.id, null)
    history.push({ undo: () => insertLink(body), redo: () => saveLink(pairId(a.from.id, a.to.id), null) })
  }
  const [linkError, setLinkError] = useState<SerializedError | null>(null)
  // shortcut: one proposal at a time (a newer one replaces it), a queue if several manual links break at once often.
  const [proposal, setProposal] = useState<{ key: number; arrow: Arrow; type: RelationType } | null>(null)
  const typePatch = (type: string, manual: boolean) => ({
    [dependencies!.typeField!]: type,
    ...(dependencies?.manualField ? { [dependencies.manualField]: manual } : {}),
  })
  /** The bars suggest `type` for `a`: applied when nobody chose its type, else proposed. */
  const retype = (a: Arrow, type: RelationType) => {
    if (!dependencies?.typeField || !canEditLinks) return
    if (a.manual) setProposal((p) => ({ key: (p?.key ?? 0) + 1, arrow: a, type }))
    else changeLink(a, typePatch(type, false)).catch((e: unknown) => setLinkError(serializeError(toApiError(e))))
  }
  useEffect(() => {
    if (!recheck) return
    setRecheck(null)
    const rec = recordById.get(recheck.id) as Record<string, unknown> | undefined
    // A refused write put the old dates back: nothing moved.
    if (!rec || Object.entries(recheck.patch).some(([k, v]) => (rec[k] ?? null) !== (v ?? null))) return
    const byId = new Map(rows.map((r) => [r.record.id, r]))
    for (const a of arrows) {
      if (a.from.id !== recheck.id && a.to.id !== recheck.id) continue
      const p = byId.get(a.from.id)
      const q = byId.get(a.to.id)
      const next = p && q ? suggestType(a.type, a.lag, p, q) : null
      if (next) retype(a, next)
    }
  }, [recheck]) // the rows and arrows of this render are the ones the check needs
  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z redoes — not inside a dialog or a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = historyKey(e)
      if (!k || (e.target as HTMLElement | null)?.closest?.('[role="dialog"]')) return
      e.preventDefault()
      void (k === 'undo' ? history.undo() : history.redo())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [history])
  const saveLink = async (id: string, patch: Record<string, unknown> | null) => {
    if (!dependencies || !relationOps) return
    if (patch && relationOps.update) {
      const updated = await relationOps.update(dependencies.entity, id, patch)
      setLinks((ls) => ls.map((l) => (String(l.id) === id ? { ...l, ...patch, ...updated } : l)))
    } else {
      await relationOps.remove(dependencies.entity, id)
      setLinks((ls) => ls.filter((l) => String(l.id) !== id))
    }
    setLinkVersion((v) => v + 1)
  }

  // The legend lists what this view draws.
  const present = new Set<string>()
  if (rows.length) present.add('gantt.task')
  if (todayIdx >= 0 && todayIdx < totalDays) present.add('gantt.today')
  for (const r of rows) {
    if (baselineBars.has(r.record.id)) present.add('gantt.baseline')
  }
  if (criticalOn && scheduleData && !scheduleData.cycle) {
    const leafIds = rows.map((r) => r.record.id).filter((id) => scheduleData.tasks.get(id)?.summary === false)
    for (const k of criticalityPresent('gantt', scheduleData, leafIds, arrows.map((a) => `${a.from.id}->${a.to.id}`))) present.add(k)
    if (leafIds.some((id) => (scheduleData.tasks.get(id)?.slack ?? 0) >= 0.05)) present.add('gantt.slack')
  }
  for (const a of arrows) {
    present.add(a.violated ? 'gantt.violated' : 'gantt.link')
    if (a.type !== 'fs') present.add(`gantt.link.${a.type}`)
    if (a.lag) present.add('gantt.lag')
  }
  for (const m of roadmapOn ? milestoneRows : visibleMilestones) {
    const late = !m.reached && dayDiff(m.day, new Date(now.getFullYear(), now.getMonth(), now.getDate())) < 0
    present.add(m.reached ? 'gantt.milestone.reached' : late ? 'gantt.milestone.late' : 'gantt.milestone.upcoming')
  }
  if (roadmapOn) for (const k of [...present]) if (!k.startsWith('gantt.milestone.') && k !== 'gantt.today') present.delete(k)
  const usedColors = new Set(roadmapOn ? [] : rows.flatMap((r) => colors.get(r.record.id) ?? []))
  const zoneItems = zoneLegendItems(zonesHidden ? [] : roadmapOn ? zoneRows : shownZones, t, theme.palette.mode === 'dark')
  const legend = useLegend(GANTT, { present, vars: criticalityVars(scheduleData), extra: [...zoneItems, ...colorGroupItems(new Map([...colorGroups].filter(([c]) => usedColors.has(c))), t)] })
  const zoneToggle = zoneRows.length ? (
    <ToolButton icon="layer-group" label={t('Zones')} aria-pressed={!zonesHidden} onClick={() => setZonesHidden(!zonesHidden)} />
  ) : null

  if (roadmapOn)
    return (
      <Box>
        <ErrorAlert error={exportError} />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: phone ? 0.5 : 1, mb: 1 }}>
          {viewToggle}
          {zoneToggle}
          <ExportMenu
            options={[
              { key: 'png', label: t('Export PNG'), icon: 'file-image', onClick: () => void exportImage('png', true) },
              { key: 'svg', label: t('Export SVG'), icon: 'file-image', onClick: () => void exportImage('svg', true) },
              { key: 'pdf', label: t('Export PDF'), icon: 'file-pdf', onClick: () => void exportImage('pdf', true) },
            ]}
          />
        </Box>
        <GanttRoadmap
          ref={roadmapRef}
          footer={exportLegend ? <LegendBlock items={legend} /> : <LegendFrame items={legend}>{null}</LegendFrame>}
          milestones={milestoneRows}
          zones={zonesHidden ? [] : zoneRows}
          onOpen={milestones?.formPath ? (id) => router.push(erpPath(milestones.formPath!.replace(':id', id))) : undefined}
        />
      </Box>
    )

  return (
    <Box>
      <ErrorAlert error={error} />
      <ErrorAlert error={loadError} />
      <ErrorAlert error={exportError} />
      <ErrorAlert error={historyError} />
      {quick.dialog}
      <Stack direction={phone ? 'column' : 'row'} spacing={2} sx={{ alignItems: phone ? 'stretch' : 'flex-start' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: phone ? 0.5 : 1, mb: 1 }}>
            {viewToggle}
            <ToggleButtonGroup
              size="small"
              exclusive
              value={zoom}
              onChange={(_e, next: Zoom | null) => {
                if (!next) return
                setZoom(next)
                setAnchor((a) => alignAnchor(next, a))
                writeZoom(descriptor.entity, next)
              }}
              aria-label={t('Zoom')}
            >
              <ToggleButton value="day">{t('Day')}</ToggleButton>
              <ToggleButton value="week">{t('Week')}</ToggleButton>
              <ToggleButton value="month">{t('Month')}</ToggleButton>
            </ToggleButtonGroup>
            {phone ? (
              <IconButton aria-label={t('Previous period')} sx={{ width: 40, height: 40, p: 0 }} onClick={() => setAnchor((a) => shiftAnchor(zoom, a, -1, phone))}>
                <FontAwesomeIcon icon={byPrefixAndName.fas['chevron-left']} />
              </IconButton>
            ) : (
              <Button size="small" aria-label={t('Previous period')} startIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['chevron-left']} />} onClick={() => setAnchor((a) => shiftAnchor(zoom, a, -1))}>
                {t('Previous')}
              </Button>
            )}
            <ToolButton icon="calendar-check" label={t('Today')} onClick={() => setAnchor(alignAnchor(zoom, new Date()))} />
            {phone ? (
              <IconButton aria-label={t('Next period')} sx={{ width: 40, height: 40, p: 0 }} onClick={() => setAnchor((a) => shiftAnchor(zoom, a, 1, phone))}>
                <FontAwesomeIcon icon={byPrefixAndName.fas['chevron-right']} />
              </IconButton>
            ) : (
              <Button size="small" aria-label={t('Next period')} endIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['chevron-right']} />} onClick={() => setAnchor((a) => shiftAnchor(zoom, a, 1))}>
                {t('Next')}
              </Button>
            )}
            {canWrite || canEditLinks ? (
              <>
                <IconButton size="small" aria-label={t('Undo')} title={t('Undo') + ' (Ctrl+Z)'} disabled={!history.canUndo} onClick={() => void history.undo()} sx={phone ? { width: 40, height: 40 } : undefined}>
                  <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-rotate-left']} />
                </IconButton>
                <IconButton size="small" aria-label={t('Redo')} title={t('Redo') + ' (Ctrl+Y)'} disabled={!history.canRedo} onClick={() => void history.redo()} sx={phone ? { width: 40, height: 40 } : undefined}>
                  <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-rotate-right']} />
                </IconButton>
              </>
            ) : null}
            {!phone && schedulePin ? (
              <ToolButton icon="route" label={t('Critical path')} aria-pressed={criticalOn} onClick={onCriticalToggle} />
            ) : null}
            {zoneToggle}
            {!phone && schedulePin && criticalOn ? (
              <>
                <ToolButton icon="eye-slash" label={t('Dim tasks off the path')} aria-pressed={criticalDim} onClick={() => setCriticalPath({ dim: !criticalDim })} />
                <CriticalPathSettings pin={schedulePin} schedule={scheduleData} onSaved={() => { setSettingsError(null); setLinkVersion((v) => v + 1) }} onError={setSettingsError} />
              </>
            ) : null}
            {!phone && schedulePin && criticalOn && milestoneRows.length ? (
              <Select size="small" aria-label={t('Critical path to')} value={endPoint} displayEmpty onChange={(e) => setEndPoint(e.target.value)}>
                <MenuItem value="">{t('Project end')}</MenuItem>
                {milestoneRows.map((m) => (
                  <MenuItem key={m.id} value={m.id}>
                    {m.name}
                  </MenuItem>
                ))}
              </Select>
            ) : null}
            {!phone && baselinePin ? (
              <Select size="small" aria-label={t('Baseline')} value={pickedBaseline} displayEmpty onChange={(e) => setPickedBaseline(e.target.value)}>
                <MenuItem value="">{t('No baseline')}</MenuItem>
                {baselines.map((b) => (
                  <MenuItem key={b.id} value={b.id}>
                    {b.name}
                  </MenuItem>
                ))}
              </Select>
            ) : null}
            {parentIds.length || collapsed.length ? (
              <ToolButton icon={collapsed.length ? 'chevron-down' : 'chevron-up'} label={collapsed.length ? t('Expand all') : t('Collapse all')} onClick={toggleAll} />
            ) : null}
            {/* The plan files are plain downloads: the BFF relays Go's Content-Disposition, so the
                browser names the file after the project. */}
            <ExportMenu
              options={[
                { key: 'png', label: t('Export PNG'), icon: 'file-image', onClick: () => void exportImage('png') },
                { key: 'svg', label: t('Export SVG'), icon: 'file-image', onClick: () => void exportImage('svg') },
                { key: 'pdf', label: t('Export PDF'), icon: 'file-pdf', onClick: () => void exportImage('pdf') },
                ...(exchange && exchangePin
                  ? exchange.formats.map((f) => ({
                      key: `plan-${f.key}`,
                      label: t(f.label),
                      icon: 'file-export',
                      href: exchangeExportUrl(exchange, exchangePin, f.key) + (collapsed.length ? `?collapsed=${encodeURIComponent(collapsed.join(','))}` : ''),
                    }))
                  : []),
              ]}
            />
            {exchange && exchangePin ? (
              <ExchangeMenu config={exchange} scopeId={exchangePin} variant="toolbar" onImported={() => setReloads((n) => n + 1)} />
            ) : null}
            {phone && (schedulePin || baselinePin) ? (
              <IconButton aria-label={t('More')} sx={{ minWidth: 40, minHeight: 40 }} onClick={(e) => setMoreAnchor(e.currentTarget)}>
                <FontAwesomeIcon icon={byPrefixAndName.fas['ellipsis-vertical']} />
              </IconButton>
            ) : null}
            <Typography variant="subtitle2" sx={{ flexBasis: phone ? '100%' : 'auto' }}>
              {range.start.toLocaleDateString()} – {addDays(range.end, -1).toLocaleDateString()}
            </Typography>
            {server?.capped ? (
              <Typography variant="caption" color="text.secondary">
                {GANTT_RECORD_CAP} {t('records shown — narrow the range or the filters to see the rest')}
              </Typography>
            ) : null}
            {criticalOn && scheduleData ? <CriticalPathSummary schedule={scheduleData} /> : null}
            {settingsError ? (
              <Typography variant="caption" color="error" role="alert">
                {settingsError}
              </Typography>
            ) : null}
            {criticalOn && scheduleData?.cycle ? (
              <Typography variant="caption" color="text.secondary">
                {t('Dependency cycle: no critical path')}
              </Typography>
            ) : null}
          </Box>
          <LegendFrame items={legend}>
          <Box
            ref={gridRef}
            onPointerDown={startPan}
            // minHeight: the whole timeline stays a drop target for Unscheduled cards, even with few rows.
            // pan-y: a horizontal swipe reaches startPan, a vertical one still scrolls the page.
            sx={{
              touchAction: 'pan-y',
              userSelect: 'none',
              display: 'grid',
              // An export: every title on one line, the timeline at a fixed width per day.
              gridTemplateColumns: exportSpan
                ? `max-content ${totalDays * EXPORT_PX_PER_DAY[zoom]}px`
                : phone ? '88px minmax(0, 1fr)' : 'minmax(96px, 200px) minmax(0, 1fr)',
              ...(exportSpan ? { width: 'max-content' } : {}),
              gridAutoRows: 'min-content',
              rowGap: `${ROW_GAP}px`,
              minHeight: 240,
            }}
          >
            {/* Every cell is placed explicitly so the overlay can share the timeline column. */}
            <Box sx={{ gridColumn: 1, gridRow: 1 }} />
            <Box ref={trackRef} data-testid="gantt-track" sx={{ gridColumn: 2, gridRow: 1, position: 'relative', height: HEADER_H }}>
              {range.columns.map((c) => (
                <Typography
                  key={c.getTime()}
                  variant="caption"
                  color="text.primary"
                  noWrap
                  sx={{ position: 'absolute', top: 0, pl: 0.5, fontWeight: 600 }}
                  style={{ left: pct(dayDiff(c, range.start)) }}
                >
                  {columnLabel(zoom, c)}
                </Typography>
              ))}
            </Box>
            {zoneRow ? (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ gridColumn: 1, gridRow: 2, alignSelf: 'center', px: 1 }}>
                  {t('Zones')}
                </Typography>
                {/* Behind everything: one full-height band per zone, its title on the zones row. */}
                <Box
                  data-testid="gantt-zones"
                  sx={{ gridColumn: 2, gridRow: `1 / span ${rows.length + 1 + msRow}`, position: 'relative', pointerEvents: 'none', overflow: 'hidden' }}
                >
                  {shownZones.map((z, i) => (
                    <Box
                      key={z.id}
                      data-testid={`gantt-zone-${z.id}`}
                      role="img"
                      aria-label={`${t('Zone')} ${z.name}: ${z.start.toLocaleDateString()} – ${z.end.toLocaleDateString()}`}
                      sx={{ position: 'absolute', top: 0, bottom: 0, borderLeft: 1, borderRight: 1, borderColor: z.hex, boxSizing: 'border-box' }}
                      style={{ left: pct(z.from), width: pct(z.to - z.from), ...zoneBand(z, theme.palette.mode === 'dark') }}
                    >
                      <Typography
                        variant="caption"
                        noWrap
                        title={z.name}
                        sx={{ position: 'absolute', left: 2, right: 2, px: 0.5, borderRadius: 0.5, fontWeight: 600, lineHeight: '16px', width: 'fit-content', maxWidth: 'calc(100% - 4px)', ...zoneTitleColors(z.hex) }}
                        style={{ top: HEADER_H + ROW_GAP + (lanes[i] % 2) * (ROW_H / 2) }}
                      >
                        {z.name}
                      </Typography>
                    </Box>
                  ))}
                </Box>
              </>
            ) : null}
            {msOnly ? (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ gridColumn: 1, gridRow: 2 + zoneRow, alignSelf: 'center', px: 1 }}>
                  {t('Milestones')}
                </Typography>
                <Box data-testid="gantt-milestones" sx={{ gridColumn: 2, gridRow: 2 + zoneRow, position: 'relative', height: ROW_H, zIndex: 2 }}>
                  {visibleMilestones.map((m) => {
                    const late = !m.reached && dayDiff(m.day, new Date(now.getFullYear(), now.getMonth(), now.getDate())) < 0
                    const text = `${m.name}: ${m.day.toLocaleDateString()}`
                    return (
                      <Box
                        key={m.id}
                        component="button"
                        type="button"
                        title={text}
                        aria-label={`${t('Milestone')} ${text}`}
                        data-testid={`gantt-milestone-${m.id}`}
                        data-status={m.reached ? 'reached' : late ? 'late' : 'upcoming'}
                        onPointerDown={(ev: React.PointerEvent) => ev.stopPropagation()}
                        onClick={() => {
                          if (milestones?.formPath) router.push(erpPath(milestones.formPath.replace(':id', m.id)))
                        }}
                        sx={{
                          position: 'absolute',
                          top: '50%',
                          width: 14,
                          height: 14,
                          p: 0,
                          border: 0,
                          transform: 'translate(-50%, -50%) rotate(45deg)',
                          bgcolor: markOf(GANTT, m.reached ? 'gantt.milestone.reached' : late ? 'gantt.milestone.late' : 'gantt.milestone.upcoming', theme).color,
                          cursor: milestones?.formPath ? 'pointer' : 'default',
                          '&:focus-visible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: 2 },
                        }}
                        style={{ left: pct(dayDiff(m.day, range.start) + 0.5) }}
                      />
                    )
                  })}
                </Box>
              </>
            ) : null}
            {rows.length > 0 ? (
              <Box
                data-testid="gantt-grid-lines"
                aria-hidden
                sx={{ gridColumn: 2, gridRow: `2 / span ${rows.length + msRow}`, position: 'relative', pointerEvents: 'none' }}
              >
                {gridLines(zoom, range.start, totalDays).map((d) => (
                  <Box key={d} sx={{ position: 'absolute', top: 0, bottom: 0, width: '1px', bgcolor: 'divider' }} style={{ left: pct(d) }} />
                ))}
              </Box>
            ) : null}
            {rows.map((row, i) => (
              <Box key={row.record.id} data-testid={`gantt-row-${row.record.id}`} sx={{ display: 'contents' }}>
                <Box sx={{ gridColumn: 1, gridRow: i + 2 + msRow, display: 'flex', alignItems: 'center', minWidth: 0, pl: tree[i].depth * (phone ? 0.75 : 1.5) }}>
                  {parentIds.length ? (
                    tree[i].hasChildren ? (
                      <IconButton
                        size="small"
                        aria-label={`${collapsed.includes(row.record.id) ? t('Expand') : t('Collapse')} ${label(row.record)}`}
                        aria-expanded={!collapsed.includes(row.record.id)}
                        onClick={() => toggleRow(row.record.id)}
                        sx={{ width: 24, height: 24, flexShrink: 0 }}
                      >
                        <FontAwesomeIcon icon={byPrefixAndName.fas[collapsed.includes(row.record.id) ? 'chevron-right' : 'chevron-down']} size="xs" />
                      </IconButton>
                    ) : (
                      <Box sx={{ width: 24, flexShrink: 0 }} />
                    )
                  ) : null}
                  <Button
                    size="small"
                    onClick={() => openForm(row.record)}
                    sx={{ flex: 1, height: ROW_H, justifyContent: 'flex-start', textTransform: 'none', minWidth: 0, overflow: 'hidden' }}
                  >
                    <Typography
                      variant={phone ? 'caption' : 'body2'}
                      noWrap={!phone}
                      sx={phone ? { lineHeight: '14px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', textAlign: 'left', whiteSpace: 'normal' } : undefined}
                    >
                      {label(row.record)}
                    </Typography>
                  </Button>
                  {colorsField && canWrite ? (
                    <IconButton
                      size="small"
                      aria-label={`${t('Colors of')} ${label(row.record)}`}
                      onClick={(ev) => setColorPicker({ record: row.record, anchor: ev.currentTarget })}
                    >
                      <FontAwesomeIcon icon={byPrefixAndName.fas['palette']} size="xs" />
                    </IconButton>
                  ) : null}
                </Box>
                <Box
                  data-testid={`gantt-row-track-${row.record.id}`}
                  onClick={onTrackClick}
                  sx={{
                    gridColumn: 2,
                    gridRow: i + 2 + msRow,
                    position: 'relative',
                    height: ROW_H,
                    bgcolor: 'action.hover',
                    borderRadius: 1,
                    cursor: quick.canCreate ? 'cell' : undefined,
                  }}
                >
                  {/* The baseline snapshot under the live bar, so the bar stacks on top. */}
                  {ghostBar(row)}
                  {slackTail(row)}
                  {bar(row)}
                </Box>
              </Box>
            ))}
            {rows.length === 0 && unscheduled.length > 0 && canWrite ? (
              <Typography variant="body2" color="text.secondary" sx={{ gridColumn: 2, gridRow: 2 + msRow, p: 2, textAlign: 'center' }}>
                {t('Drag an unscheduled record onto the timeline to plan it.')}
              </Typography>
            ) : null}
            {dropDay != null ? (
              <Box
                data-testid="gantt-drop-day"
                sx={{ gridColumn: 2, gridRow: `1 / span ${rows.length + 1 + msRow}`, position: 'relative', pointerEvents: 'none' }}
              >
                <Box
                  sx={{ position: 'absolute', top: 0, bottom: 0, bgcolor: 'primary.main', opacity: 0.12 }}
                  style={{ left: pct(dropDay), width: pct(1) }}
                />
              </Box>
            ) : null}
            <Box
              sx={{ gridColumn: 2, gridRow: `1 / span ${rows.length + 1 + msRow}`, position: 'relative', pointerEvents: 'none', zIndex: 1 }}
            >
              {todayIdx >= 0 && todayIdx < totalDays ? (
                <Box
                  role="img"
                  aria-label={t('Today')}
                  sx={{ position: 'absolute', top: 0, bottom: 0, width: todayMark.width, ml: '-1px', bgcolor: todayMark.color }}
                  style={{ left: pct(todayIdx + 0.5) }}
                />
              ) : null}
              {/* Plain positioned boxes, like the bars, not an inline <svg>: an SVG export carries the
                  page as HTML in a <foreignObject>, where a nested svg (its marker refs, % coordinates,
                  currentColor) is what viewers drop — anything that shows the bars shows these. */}
              {arrows.map((a) => {
                const x1 = clampDays(a.x1)
                const x2 = clampDays(a.x2)
                // Start-to-start links turn left of both starts, finish-to-finish right of both ends, so
                // the head enters the bar from outside; the others turn half-way.
                const xm = clampDays(a.type === 'ss' ? Math.min(a.x1, a.x2) - 0.5 : a.type === 'ff' ? Math.max(a.x1, a.x2) + 0.5 : (a.x1 + a.x2) / 2)
                const right = x2 >= xm
                // Color and dash from the Gantt encodings (legend/legend.ts): a broken link is dashed too.
                const linkClass = criticalOn && scheduleData && !scheduleData.cycle ? scheduleData.links.get(`${a.from.id}->${a.to.id}`)?.criticality : undefined
                const m = a.violated ? brokenLink : linkClass && linkClass !== 'normal' ? linkClassMark(linkClass, theme) : plainLink
                const stroke = Math.max(ARROW_STROKE, m.width ?? ARROW_STROKE)
                const fill = (dir: string): SxProps<Theme> =>
                  m.dash ? { position: 'absolute', bgcolor: 'transparent', backgroundImage: `repeating-linear-gradient(${dir}, ${m.color} 0 4px, transparent 4px 7px)` } : { position: 'absolute', bgcolor: m.color }
                // The line itself opens the link too, through an invisible 10px-wide hit zone (the
                // label button stays the keyboard way in).
                const hit: SxProps<Theme> = canEditLinks ? { pointerEvents: 'auto', cursor: 'pointer', '&::before': { content: '""', position: 'absolute', inset: -4 } } : {}
                const line = [fill('to right'), hit] as SxProps<Theme>
                const vline = [fill('to bottom'), hit] as SxProps<Theme>
                const openLink = canEditLinks ? () => setWizard({ mode: 'edit', arrow: a }) : undefined
                const head = right ? ARROW_HEAD_RIGHT_SX : ARROW_HEAD_LEFT_SX
                const text = linkLabel(a.type, a.lag)
                const name = `${label(a.from)} → ${label(a.to)}`
                return (
                  <Box key={a.id} sx={{ position: 'absolute', inset: 0, transition: 'opacity 120ms' }} style={(lit && !(lit.has(a.from.id) && lit.has(a.to.id))) || (criticalDim && linkClass === 'normal') ? { opacity: DIM_OPACITY } : undefined}>
                    <Box data-testid={`gantt-arrow-${a.id}`} data-violated={a.violated || undefined} data-criticality={linkClass} aria-hidden sx={{ position: 'absolute', inset: 0 }}>
                      <Box data-testid={`gantt-arrow-line-${a.id}`} sx={line} onClick={openLink} style={{ left: pct(Math.min(x1, xm)), width: pct(Math.abs(xm - x1)), top: a.y1 - stroke / 2, height: stroke }} />
                      <Box sx={vline} onClick={openLink} style={{ left: pct(xm), marginLeft: -stroke / 2, width: stroke, top: Math.min(a.y1, a.y2), height: Math.abs(a.y2 - a.y1) }} />
                      <Box sx={line} onClick={openLink} style={{ left: pct(Math.min(xm, x2)), width: pct(Math.abs(x2 - xm)), top: a.y2 - stroke / 2, height: stroke }} />
                      <Box
                        data-testid={`gantt-arrow-head-${a.id}`}
                        sx={{ ...head, [right ? 'borderLeftColor' : 'borderRightColor']: m.color }}
                        style={{ left: pct(x2), marginLeft: right ? -ARROW_HEAD : 0, top: a.y2 - ARROW_HEAD / 2 }}
                      />
                    </Box>
                    {text || canEditLinks ? (
                      <ButtonBase
                        data-testid={`gantt-arrow-label-${a.id}`}
                        disabled={!canEditLinks}
                        aria-label={`${t('Edit dependency')} ${name}, ${t(RELATION_LABELS[a.type] ?? RELATION_LABELS.fs)}${a.lag ? `, ${text}` : ''}${a.violated ? `, ${t('broken by the planned dates')}` : ''}${linkClass === 'critical' ? `, ${t('Critical link')}` : linkClass === 'near' ? `, ${t('Near-critical link')}` : ''}`}
                        onClick={() => setWizard({ mode: 'edit', arrow: a })}
                        sx={{
                          position: 'absolute',
                          transform: 'translate(-50%, -50%)',
                          pointerEvents: 'auto',
                          px: text ? 0.5 : 0,
                          minWidth: 10,
                          minHeight: 10,
                          borderRadius: 1,
                          fontSize: 10,
                          lineHeight: '14px',
                          color: a.violated ? 'warning.contrastText' : 'text.secondary',
                          bgcolor: a.violated ? 'warning.main' : 'background.paper',
                          border: 1,
                          borderColor: a.violated ? 'warning.main' : 'divider',
                          // A plain link's handle shows on hover or focus only.
                          ...(text ? {} : { opacity: 0, '&:hover, &.Mui-focusVisible': { opacity: 1 } }),
                        }}
                        style={{ left: pct(xm), top: (a.y1 + a.y2) / 2 }}
                      >
                        {text}
                      </ButtonBase>
                    ) : null}
                  </Box>
                )
              })}
            </Box>
            {exportLegend ? (
              // The capture's legend, under the rows (the overlay column ends one row above).
              <Box sx={{ gridColumn: '1 / -1', gridRow: rows.length + 2 + msRow }}>
                <LegendBlock items={legend} />
              </Box>
            ) : null}
          </Box>
          </LegendFrame>
          <Box sx={{ display: 'grid', gridTemplateColumns: phone ? '88px minmax(0, 1fr)' : 'minmax(96px, 200px) minmax(0, 1fr)', px: 1 }}>
            <Slider
              size="small"
              aria-label={t('Timeline position')}
              min={-totalDays}
              max={totalDays}
              value={sliderValue}
              track={false}
              valueLabelDisplay="auto"
              valueLabelFormat={(v) => addDays(sliderBase, v).toLocaleDateString()}
              onChange={(_e, v) => setAnchor(addDays(sliderBase, v as number))}
              sx={{ gridColumn: 2 }}
            />
          </Box>
          {/* 44px date/resize controls outside the drawing: the drag handles
              are a few pixels wide, so the same guarded operations get a
              touch-sized equivalent here instead of enlarging the bars. */}
          {canWrite && !exportSpan && rows.length > 0 ? (
            <Box data-testid="gantt-adjust" role="region" aria-label={t('Adjust dates')} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mt: 1 }}>
              {rows.map((row) => (
                <Box key={row.record.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                  <Typography variant="body2" sx={{ minWidth: 96, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {label(row.record)}
                  </Typography>
                  {(['move', 'start', 'end'] as const).map((mode) => (
                    <Box key={mode} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                        {t(mode === 'move' ? 'Move' : mode === 'start' ? 'Start' : 'End')}
                      </Typography>
                      {([-1, 1] as const).map((delta) => (
                        <IconButton
                          key={delta}
                          data-testid={`gantt-adjust-${row.record.id}-${mode}-${delta < 0 ? 'earlier' : 'later'}`}
                          aria-label={`${t(mode === 'move' ? 'Move' : mode === 'start' ? 'Start' : 'End')} ${label(row.record)} ${t(delta < 0 ? '1 day earlier' : '1 day later')}`}
                          onClick={() => adjustRow(row, mode, delta)}
                          sx={{ width: 44, height: 44 }}
                        >
                          <FontAwesomeIcon icon={byPrefixAndName.fas[delta < 0 ? 'chevron-left' : 'chevron-right']} />
                        </IconButton>
                      ))}
                    </Box>
                  ))}
                </Box>
              ))}
            </Box>
          ) : null}
        </Box>

        {wizard?.mode === 'edit' ? (
          <DependencyWizard
            key={wizard.arrow.id}
            open
            editing
            task={{ id: wizard.arrow.to.id, name: label(wizard.arrow.to) }}
            tasks={[wizard.arrow.from, wizard.arrow.to].map((r) => ({ id: r.id, name: label(r) }))}
            links={[]}
            initial={{ type: wizard.arrow.type, lag: wizard.arrow.lag, role: 'successor', other: wizard.arrow.from.id }}
            onSave={(v) =>
              changeLink(wizard.arrow, {
                ...typePatch(v.type, v.type !== wizard.arrow.type || wizard.arrow.manual),
                ...(dependencies?.lagField ? { [dependencies.lagField]: v.lag } : {}),
              })
            }
            onDelete={() => deleteLink(wizard.arrow)}
            onClose={() => setWizard(null)}
          />
        ) : wizard?.mode === 'create' ? (
          <DependencyWizard
            open
            task={{ id: wizard.task.id, name: label(wizard.task) }}
            tasks={wizardTasks(wizard.task)}
            links={wizardLinks}
            initial={wizard.initial}
            // A drag's type follows the bars unless changed here; one picked from scratch was chosen.
            onSave={(v) => createLink(v, !wizard.initial || v.type !== wizard.initial.type)}
            onClose={() => setWizard(null)}
          />
        ) : null}
        <ErrorAlert error={linkError} />
        {proposal ? (
          <RelationProposal
            key={proposal.key}
            message={t('{link}: the dates now suit {type} instead of {current}')
              .replace('{link}', `${label(proposal.arrow.from)} → ${label(proposal.arrow.to)}`)
              .replace('{type}', t(RELATION_LABELS[proposal.type]))
              .replace('{current}', t(RELATION_LABELS[proposal.arrow.type] ?? RELATION_LABELS.fs))}
            onApply={() =>
              changeLink(proposal.arrow, typePatch(proposal.type, false)).catch((e: unknown) => setLinkError(serializeError(toApiError(e))))
            }
            onClose={() => setProposal(null)}
          />
        ) : null}
        <Menu
          open={barMenu != null}
          onClose={() => setBarMenu(null)}
          anchorReference="anchorPosition"
          anchorPosition={barMenu ? { top: barMenu.y, left: barMenu.x } : undefined}
        >
          <MenuItem
            onClick={() => {
              const task = barMenu?.task
              setBarMenu(null)
              if (task) setWizard({ mode: 'create', task })
            }}
          >
            {t('Add dependency…')}
          </MenuItem>
        </Menu>
        {linkDrag ? (
          <Box component="svg" aria-hidden sx={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: 'tooltip' }}>
            <line x1={linkDrag.x0} y1={linkDrag.y0} x2={linkDrag.x} y2={linkDrag.y} stroke={theme.palette.primary.main} strokeWidth={2} strokeDasharray="4 3" />
          </Box>
        ) : null}
        {colorPicker && colorsField ? (
          <Popover
            open
            anchorEl={colorPicker.anchor}
            onClose={() => setColorPicker(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            slotProps={{
              paper: { role: 'dialog', 'aria-label': `${t('Colors of')} ${label(colorPicker.record)}`, sx: { p: 2, width: 320 } },
            }}
          >
            {/* Its own banner scope: a refused link/unlink shows here, not behind the popover. */}
            <BannerScope>
              <BannerSlot />
              <RelationColorTagsWidget
                field={colorsField}
                value={undefined}
                onChange={() => {}}
                entity={descriptor.entity}
                recordId={colorPicker.record.id}
                onLinksChange={reloadColors}
              />
            </BannerScope>
          </Popover>
        ) : null}

        {placing && drag ? (
          <Card
            data-testid="gantt-drag-preview"
            aria-hidden
            elevation={4}
            sx={{ position: 'fixed', pointerEvents: 'none', zIndex: 'tooltip', px: 1, py: 0.5, maxWidth: 220 }}
            style={{ left: drag.x + 12, top: drag.y + 12 }}
          >
            <Typography variant="caption" noWrap>
              {label(placing)}
            </Typography>
          </Card>
        ) : null}

        <Collapse in={unscheduled.length > 0} orientation="horizontal" unmountOnExit>
          <Box
            role="group"
            aria-label={t('Unscheduled')}
            sx={{ width: phone ? '100%' : 220, flexShrink: 0, bgcolor: 'action.hover', borderRadius: 1, p: 1 }}
          >
            <Typography variant="subtitle2" sx={{ mb: 1 }}>
              {t('Unscheduled')} ({unscheduled.length})
            </Typography>
            <Stack spacing={0.5}>
              {unscheduled.map((record) => (
                <Card
                  key={record.id}
                  data-testid={`gantt-unscheduled-${record.id}`}
                  className="erp-appear"
                  variant="outlined"
                  onPointerDown={canWrite ? (ev) => startDrag(ev, record.id, 'place') : undefined}
                  onClick={!canWrite && formPath ? () => openForm(record) : undefined}
                  sx={{
                    cursor: canWrite ? 'grab' : formPath ? 'pointer' : 'default',
                    touchAction: canWrite ? 'none' : undefined,
                    opacity: drag?.id === record.id ? 0.5 : 1,
                  }}
                >
                  <CardContent sx={{ p: 1, '&:last-child': { pb: 1 } }}>
                    <Typography variant="caption">{label(record)}</Typography>
                  </CardContent>
                </Card>
              ))}
            </Stack>
          </Box>
        </Collapse>
      </Stack>

      {phone ? (
        <Menu open={!!moreAnchor} anchorEl={moreAnchor} onClose={() => setMoreAnchor(null)}>
          {schedulePin ? (
            <MenuItem selected={criticalOn} onClick={() => { setMoreAnchor(null); onCriticalToggle() }}>
              {t('Critical path')}
            </MenuItem>
          ) : null}
          {baselinePin ? (
            <>
              <MenuItem selected={pickedBaseline === ''} onClick={() => { setMoreAnchor(null); setPickedBaseline('') }}>
                {t('No baseline')}
              </MenuItem>
              {baselines.map((b) => (
                <MenuItem key={b.id} selected={pickedBaseline === b.id} onClick={() => { setMoreAnchor(null); setPickedBaseline(b.id) }}>
                  {b.name}
                </MenuItem>
              ))}
            </>
          ) : null}
        </Menu>
      ) : null}
    </Box>
  )
}
