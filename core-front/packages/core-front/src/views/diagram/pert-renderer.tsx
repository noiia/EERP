'use client'
import { useUiStore } from '../ui-store'
import { ZONE_TEXT } from '../zone-palette'
import { useZones, zoneBand, zoneLegendItems } from '../zones'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Checkbox from '@mui/material/Checkbox'
import Chip from '@mui/material/Chip'
import ListItemText from '@mui/material/ListItemText'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import type { Connection, Edge, MarkerType, Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { serializeError, toApiError, type SerializedError } from '../../api/errors'
import type { EntityListOptions } from '../../api/list-options'
import { pinnedId, type GanttExchangeConfig, type GanttDependenciesConfig, type GanttScheduleConfig, type ZonesConfig } from '../../api/view-fields'
import { usePermission } from '../../auth/Can'
import { useT } from '../../i18n/translate'
import { erpPath } from '../../navigation'
import type { FieldDescriptor, ViewDescriptor } from '../descriptor'
import { ViewBanner } from '../banner'
import { ErrorAlert } from '../error-alert'
import { formatDatePattern, useFormatStore, useNumberFormat } from '../format-store'
import { useRelationOps } from '../relation-ops'
import { DependencyWizard, linkLabel, RELATION_LABELS } from '../dependency-wizard'

type DependencyValue = { type: string; lag: number; manual?: boolean }
import { useRelationLabels } from '../use-relation-labels'
import type { EntityActions, HasId } from '../stores'
import { layoutPert, layoutRectangle } from './auto-layout'
import { DIAGRAM_DIM_OPACITY, DiagramCanvas, DiagramCapNotice, DiagramLoading, useDiagramRecords, type DiagramRegion } from './diagram-canvas'
import { ToolButton } from './toolbar'
import { ExchangeMenu } from '../exchange/exchange-menu'
import { useUndoHistory } from './history'
import { computePert, offsetToDate } from './pert'
import { colorTagsFieldOf, useRecordColors } from '../use-record-colors'
import { colorGroupItems, markOf, PERT } from '../legend/legend'
import { boxFieldOf, TASK_BOX_SIZE, type TaskBoxData } from './task-box'
import { compareOrder } from './wbs'
import { criticalityPresent, criticalityVars, linkClassMark, scheduleDate, taskClassMark } from '../criticality'
import { useSchedule } from '../use-schedule'
import { CriticalityBadge, CriticalPathSettings, CriticalPathSummary } from '../critical-path-controls'
import { DIM_OPACITY } from '../highlight'

// PERT display mode: one box per record, an arrow per dependency row (blocker →
// dependent), each box showing its ES/EF/LS/LF dates and slack, the critical path in
// red. Drawing an arrow creates a dependency row, deleting one removes it; box edits
// go through actions.update and the figures recompute from the updated records.
// A box's trash button takes the task off this diagram only (the record stays) and
// "Add task" puts it back. The removed ids ride the user's PERT layout in its `folded`
// list, which PERT has no other use for.

const LINK_CHUNK = 100 // ids per in[] request: 2000 ids don't fit one URL
const LINK_PAGE_SIZE = 200
const DAY_MS = 86_400_000

const values = (r: HasId) => r as unknown as Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)

interface LinkRow { id: string; from: string; to: string; type: string; lag: number }

export interface PertRendererProps<T extends HasId> {
  descriptor: ViewDescriptor
  initialData: T[]
  actions: EntityActions<T>
  dependencies: GanttDependenciesConfig
  startField?: string
  endField?: string
  hoursField?: string
  /** Parent task field: a task with subtasks is a summary, its links reach every subtask (the critical path method). */
  parentField?: string
  /** Dotted order number field: the auto-layout runs from the 1.x records to the highest. */
  orderField?: string
  /** Fields edited in each box, in order (unknown names and duplicates dropped). Default: name. */
  boxFields?: (string | null | undefined)[]
  onRecordsChange?: (records: T[]) => void
  serverOptions?: EntityListOptions
  /** Set ⇒ the pinned scope's plan exchange menu (ADR-042), in the canvas toolbar. */
  exchange?: GanttExchangeConfig
  /** ViewModeDefaults.colorTagsField: each box shows its color groups as a bar along its top. */
  colorTagsField?: string
  /** Set ⇒ the pinned scope's zones, as regions around the boxes whose dates they overlap (ADR-050). */
  zones?: ZonesConfig
  /** Set ⇒ the pinned scope's schedule (criticality.ts): its figures and critical path
   * classes replace the local ones while a single project is pinned. */
  schedule?: GanttScheduleConfig
}

export function PertRenderer<T extends HasId>({
  descriptor,
  initialData,
  actions,
  dependencies: dep,
  startField,
  endField,
  hoursField,
  parentField,
  orderField,
  boxFields = ['name'],
  onRecordsChange,
  serverOptions,
  exchange,
  colorTagsField,
  zones: zonesConfig,
  schedule: scheduleConfig,
}: PertRendererProps<T>) {
  const t = useT()
  const zoneData = useZones(zonesConfig, zonesConfig ? pinnedId(serverOptions, zonesConfig.scopeField) : null)
  const setZonesHidden = useUiStore((s) => s.setZonesHidden)
  const router = useRouter()
  const theme = useTheme()
  // Every color, width and opacity below comes from the PERT encodings the legend lists.
  const plainLink = markOf(PERT, 'pert.link', theme)
  const closedMark = markOf(PERT, 'pert.closed', theme)
  const { format } = useNumberFormat()
  const dateFormat = useFormatStore((s) => s.dateFormat)
  const ops = useRelationOps()
  const { entity, formPath } = descriptor
  const canWrite = usePermission(`${entity}:${entity}:write`)
  // Arrows are rows of the dependency entity: its own write right gates them.
  const canLink = usePermission(`${dep.entity}:${dep.entity}:write`)
  const loaded = useDiagramRecords(entity, serverOptions, initialData)
  const exchangePin = exchange ? pinnedId(serverOptions, exchange.scopeField) : null
  const exchangeMenu =
    exchange && exchangePin ? (
      <ExchangeMenu config={exchange} scopeId={exchangePin} variant="menuItems" onImported={loaded.reload} />
    ) : null
  const [rows, setRows] = useState(loaded.records)
  const { colors, groups } = useRecordColors(entity, colorTagsFieldOf(descriptor, colorTagsField), rows.map((r) => r.id))
  const [seen, setSeen] = useState(loaded.records)
  if (seen !== loaded.records) {
    setSeen(loaded.records)
    setRows(loaded.records)
  }
  useEffect(() => {
    onRecordsChange?.(rows)
  }, [rows, onRecordsChange])
  const [error, setError] = useState<SerializedError | null>(null)
  // Tasks taken off this diagram (saved with the layout), and the Add task menu.
  const [removed, setRemoved] = useState<string[]>([])
  const [picker, setPicker] = useState<{ anchor: HTMLElement; ids: string[] } | null>(null)
  const [query, setQuery] = useState('')
  // The critical-path view, made for its export: only the critical boxes, read-only, folded
  // into a rectangle (layoutRectangle) from the first step top-left to the last bottom-right.
  const [criticalOnly, setCriticalOnly] = useState(false)

  // Dependency rows touching the shown records, read like gantt-renderer's but from
  // both ends (in[toField] and in[fromField], so a link to a hidden record is counted
  // too) by id chunks, each paged until a short page, deduplicated by id; read again
  // only when the id set changes.
  const [links, setLinks] = useState<LinkRow[]>([])
  // Undo/redo of moves, links and box edits. Links are replayed by their two ends, since a
  // re-created link gets a new id; the ref holds the links as they are now.
  const history = useUndoHistory((e) => setError(serializeError(toApiError(e))))
  const linksRef = useRef(links)
  // Layout effect: synced in the same commit that renders the edges, so a delete right after never sees a stale ref.
  useLayoutEffect(() => {
    linksRef.current = links
  })
  const listPage = ops?.listPage
  const depKey = JSON.stringify(dep)
  const idsKey = rows.map((r) => r.id).sort().join(',')
  useEffect(() => {
    if (!listPage || idsKey === '') {
      setLinks([])
      return
    }
    const d = JSON.parse(depKey) as GanttDependenciesConfig
    const ids = idsKey.split(',')
    let cancelled = false
    const load = async () => {
      const out = new Map<string, LinkRow>()
      for (const end of [d.toField, d.fromField]) {
        for (let i = 0; i < ids.length; i += LINK_CHUNK) {
          for (let page = 1; ; page++) {
            const res = await listPage(d.entity, { in: { [end]: ids.slice(i, i + LINK_CHUNK) }, order: end, page, pageSize: LINK_PAGE_SIZE })
            for (const r of res.records as Record<string, unknown>[])
              out.set(String(r.id), {
                id: String(r.id),
                from: String(r[d.fromField]),
                to: String(r[d.toField]),
                type: (d.typeField && String(r[d.typeField] ?? '')) || 'fs',
                lag: d.lagField ? Number(r[d.lagField]) || 0 : 0,
              })
            if (res.records.length < LINK_PAGE_SIZE) break
          }
        }
      }
      return [...out.values()]
    }
    load().then(
      (ls) => !cancelled && setLinks(ls),
      (e: unknown) => !cancelled && setError(serializeError(toApiError(e))),
    )
    return () => {
      cancelled = true
    }
  }, [listPage, depKey, idsKey])

  // The pinned project's schedule, read again whenever the drawn plan changes (records,
  // links) or a critical path setting is saved.
  const schedulePin = scheduleConfig ? pinnedId(serverOptions, scheduleConfig.scopeField) : null
  const criticalOn = useUiStore((s) => s.criticalPath.show)
  const criticalDim = useUiStore((s) => s.criticalPath.dim)
  const setCriticalPath = useUiStore((s) => s.setCriticalPath)
  const [settingsVersion, setSettingsVersion] = useState(0)
  const rec = (r: T) => r as unknown as Record<string, unknown>
  const planKey = `${settingsVersion}|${links.map((l) => `${l.id}:${l.type}:${l.lag}`).join(',')}|${rows
    .map((r) => [r.id, startField && rec(r)[startField], endField && rec(r)[endField], hoursField && rec(r)[hoursField], parentField && rec(r)[parentField]].join(':'))
    .join(',')}`
  const server = useSchedule(scheduleConfig, schedulePin, { version: planKey })

  const fieldOf = boxFieldOf(descriptor)
  const fields = [...new Set(boxFields.filter((n): n is string => !!n))]
    .map(fieldOf)
    .filter((f): f is FieldDescriptor => !!f)
  // Many2one labels for the export's printed boxes, read once for the whole diagram.
  const relationLabel = useRelationLabels(
    fields,
    rows.flatMap((r) => fields.map((f): [string, unknown] => [f.name, (r as unknown as Record<string, unknown>)[f.name]])),
  )

  const removedSet = useMemo(() => new Set(removed), [removed])
  const drawnRows = useMemo(() => rows.filter((r) => !removedSet.has(r.id)), [rows, removedSet])
  // The local pass gives durations and dates while nothing is pinned; criticality only
  // ever comes from the server's schedule of the pinned project (criticality.ts).
  const pert = useMemo(
    () =>
      computePert(
        drawnRows.map((r) => ({
          id: r.id,
          plannedHours: hoursField ? Number(values(r)[hoursField]) || null : null,
          dateStart: startField ? str(values(r)[startField]) : null,
          deadline: endField ? str(values(r)[endField]) : null,
          parentId: parentField ? str(values(r)[parentField]) : null,
        })),
        links,
      ),
    [drawnRows, links, hoursField, startField, endField, parentField],
  )
  const sched = server && !server.cycle ? server : null
  const cycle = server ? server.cycle : !!pert.cycle
  /** A box's figures: the server's when pinned, else the local pass's. */
  const fig = (id: string) => sched?.tasks.get(id) ?? pert.nodes[id]
  const classOf = (id: string) => (sched && criticalOn ? sched.tasks.get(id)?.criticality : undefined)
  const orderById = new Map(rows.map((r) => [r.id, orderField ? str(values(r)[orderField]) : null]))
  const criticalIds = !sched
    ? []
    : drawnRows
        .map((r) => r.id)
        .filter((id) => sched.tasks.get(id)?.criticality === 'critical' && !sched.tasks.get(id)?.summary)
        .sort((a, b) => fig(a).es - fig(b).es || fig(a).ef - fig(b).ef || compareOrder(orderById.get(a), orderById.get(b)))
  const criticalKey = criticalIds.join(',')
  const criticalPositions = useMemo(() => layoutRectangle(criticalKey ? criticalKey.split(',') : [], TASK_BOX_SIZE), [criticalKey])
  const showCritical = criticalOnly && criticalIds.length > 0
  const orderOf = orderField ? (id: string) => orderById.get(id) ?? null : undefined
  const origin = sched ? scheduleDate(sched, 0) : pert.origin
  const date = (days: number) => formatDatePattern(offsetToDate(origin, days), dateFormat)

  const replace = (updated: T) => setRows((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)))
  const titleOf = (r: T) => [orderById.get(r.id), str(values(r).name) ?? str(values(r).title)].filter(Boolean).join(' - ')
  const setDrawn = (id: string, on: boolean) => setRemoved((ids) => (on ? ids.filter((x) => x !== id) : ids.includes(id) ? ids : [...ids, id]))
  const rfNodes: Node[] = drawnRows.map((record) => {
    const { id } = record
    const n = fig(id)
    const local = pert.nodes[id]
    const crit = classOf(id)
    const closed = values(record).closed === true
    const data: TaskBoxData = {
      record: values(record),
      // Zoomed out: "<order> - <name>" like the lists.
      title: titleOf(record),
      editable: canWrite,
      fields,
      onCommit: async (field, value) => {
        const old = values(record)[field]
        const set = async (v: unknown) => replace(await actions.update(id, { [field]: v } as Partial<T>))
        await set(value)
        history.push({ undo: () => set(old), redo: () => set(value) })
      },
      onOpen: () => {
        if (formPath) router.push(erpPath(formPath.replace(':id', id)))
      },
      colors: colors.get(id),
      relationLabel,
      onRemove: () => setDrawn(id, false),
      badges:
        local?.noEstimate || closed || crit === 'critical' || crit === 'near' ? (
          <>
            {local?.noEstimate ? <Chip size="small" color="warning" label={t('No estimate')} /> : null}
            {closed ? <Chip size="small" label={t('Closed')} /> : null}
            <CriticalityBadge criticality={crit} />
          </>
        ) : undefined,
      footer: cycle || !n ? undefined : (
        <Typography variant="caption" component="div" color="text.secondary" sx={{ mt: 0.5 }}>
          <div>{`${t('ES')} ${date(n.es)} · ${t('EF')} ${date(n.ef)}`}</div>
          <div>{`${t('LS')} ${date(n.ls)} · ${t('LF')} ${date(n.lf)}`}</div>
          <div>{t('Slack: {n} d').replace('{n}', format(Math.round(n.slack * 10) / 10))}{` · ${t('Free slack: {n} d').replace('{n}', format(Math.round(n.freeSlack * 10) / 10))}`}</div>
          {n.drag != null && <div>{t('Drag: {n} d').replace('{n}', format(Math.round(n.drag * 10) / 10))}</div>}
        </Typography>
      ),
    }
    const mark = crit && crit !== 'normal' ? taskClassMark(crit, theme, 'box', theme.palette.background.paper) : null
    const dimmed = criticalDim && crit === 'normal'
    return {
      id,
      position: { x: 0, y: 0 },
      data,
      className: [crit === 'critical' && 'critical', crit === 'near' && 'near-critical', closed && 'closed'].filter(Boolean).join(' ') || undefined,
      style: {
        ...(mark
          ? { outline: `${mark.width}px ${mark.dash ? 'dashed' : 'solid'} ${mark.outline}`, borderRadius: 4 }
          : closed && closedMark.outline
            ? { outline: `${closedMark.width ?? 1}px ${closedMark.dash ? 'dashed' : 'solid'} ${closedMark.outline}`, borderRadius: 4 }
            : {}),
        // Closed is a legend encoding at the readable dim (0.85, not 0.5); its chip and
        // dashed outline keep it distinct from a dimmed off-path box at the same opacity.
        ...(closed || dimmed ? { opacity: dimmed ? DIAGRAM_DIM_OPACITY : closedMark.opacity } : {}),
      },
    }
  })
  const shown = new Set(drawnRows.map((r) => r.id))
  const edges: Edge[] = links
    .filter((l) => shown.has(l.from) && shown.has(l.to))
    .map((l) => {
      const lc = sched && criticalOn ? sched.links.get(`${l.from}->${l.to}`)?.criticality : undefined
      const m = lc && lc !== 'normal' ? linkClassMark(lc, theme) : plainLink
      const text = linkLabel(l.type, l.lag)
      return {
        id: l.id,
        source: l.from,
        target: l.to,
        deletable: canLink,
        // FS with no lag is the default and stays unlabelled.
        ...(text ? { label: text, labelBgPadding: [4, 2] as [number, number], labelStyle: { fontSize: 10 } } : {}),
        ariaLabel: `${t(RELATION_LABELS[l.type] ?? RELATION_LABELS.fs)}${text && l.lag ? `, ${linkLabel('fs', l.lag)}` : ''}`,
        className: lc === 'critical' ? 'critical' : lc === 'near' ? 'near-critical' : undefined,
        markerEnd: { type: 'arrowclosed' as MarkerType, color: m.color },
        style: {
          stroke: m.color,
          strokeWidth: m.width,
          ...(m.dash ? { strokeDasharray: '6 4' } : {}),
          // A labeled edge carries text: keep its label at the readable dim.
          ...(criticalDim && lc === 'normal' ? { opacity: text ? DIAGRAM_DIM_OPACITY : DIM_OPACITY } : {}),
        },
      }
    })

  // The legend lists what this view draws.
  const present = new Set<string>(drawnRows.length ? ['pert.task'] : [])
  for (const r of drawnRows) {
    if (pert.nodes[r.id]?.noEstimate) present.add('pert.noEstimate')
    if (values(r).closed === true) present.add('pert.closed')
  }
  for (const l of links) {
    if (!shown.has(l.from) || !shown.has(l.to)) continue
    present.add('pert.link')
    if (l.type && l.type !== 'fs') present.add(`pert.link.${l.type}`)
    if (Number(l.lag)) present.add('pert.lag')
  }
  if (sched && criticalOn) {
    const keys = criticalityPresent('pert', sched, drawnRows.map((r) => r.id).filter((id) => sched.tasks.get(id)?.summary === false), links.map((l) => `${l.from}->${l.to}`))
    for (const k of keys) present.add(k)
  }
  const usedColors = new Set(drawnRows.flatMap((r) => colors.get(r.id) ?? []))
  // A zone surrounds the boxes whose earliest dates overlap it (none on a cycle: no dates).
  const dark = theme.palette.mode === 'dark'
  const zoneRegions: DiagramRegion[] = []
  if (!cycle && !zoneData.hidden) {
    for (const z of zoneData.zones) {
      const after = z.end.getTime() + DAY_MS // the zone's last day is included
      const nodeIds = drawnRows
        .map((r) => r.id)
        .filter((id) => {
          const n = fig(id)
          return !!n && offsetToDate(origin, n.es).getTime() < after && offsetToDate(origin, n.ef).getTime() > z.start.getTime()
        })
      if (nodeIds.length) zoneRegions.push({ id: z.id, label: z.name, nodeIds, hex: z.hex, titleColor: ZONE_TEXT, fill: zoneBand(z, dark) })
    }
  }
  const regionZones = zoneData.zones.filter((z) => zoneRegions.some((r) => r.id === z.id))
  const legend = {
    defs: PERT,
    present,
    vars: criticalityVars(sched),
    extra: [...zoneLegendItems(regionZones, t, dark), ...colorGroupItems(new Map([...groups].filter(([c]) => usedColors.has(c))), t)],
  }
  const zoneToggle = zoneData.zones.length ? (
    <ToolButton icon="layer-group" label={t('Zones')} aria-pressed={!zoneData.hidden} onClick={() => setZonesHidden(!zoneData.hidden)} />
  ) : null
  const criticalLegend = { defs: PERT, present: ['pert.crit.critical', 'pert.crit.link.critical', `pert.crit.mode.${sched?.mode ?? 'constrained'}`], vars: criticalityVars(sched) }

  // A drawn link is finish-to-start with no lag; an undone delete re-creates the link it removed.
  const relationBody = (v: DependencyValue) => ({
    ...(dep.typeField ? { [dep.typeField]: v.type } : {}),
    ...(dep.lagField ? { [dep.lagField]: v.lag } : {}),
    ...(dep.manualField && v.manual !== undefined ? { [dep.manualField]: v.manual } : {}),
  })
  const addLink = async (from: string, to: string, v: DependencyValue = { type: 'fs', lag: 0 }) => {
    if (!ops) return
    const plain = v.type === 'fs' && !v.lag
    const created = await ops.create(dep.entity, { [dep.fromField]: from, [dep.toField]: to, ...(plain ? {} : relationBody(v)) })
    setLinks((ls) => [...ls, { id: String(created.id), from, to, ...v }])
  }
  const setLink = async (from: string, to: string, v: DependencyValue) => {
    const l = linksRef.current.find((x) => x.from === from && x.to === to)
    if (!ops?.update || !l) return
    await ops.update(dep.entity, l.id, relationBody(v))
    setLinks((ls) => ls.map((x) => (x.id === l.id ? { ...x, ...v } : x)))
  }
  // The link whose arrow was double-clicked (its type and lag are edited in a dialog).
  const [editing, setEditing] = useState<LinkRow | null>(null)
  const canEditLinks = canLink && !!dep.typeField && !!ops?.update
  const dropLink = async (from: string, to: string) => {
    const l = linksRef.current.find((x) => x.from === from && x.to === to)
    if (!ops || !l) return
    await ops.remove(dep.entity, l.id)
    setLinks((ls) => ls.filter((x) => x.id !== l.id))
  }
  const record = (run: () => Promise<unknown>, undo: () => Promise<unknown>) => {
    setError(null)
    void history.perform(run, undo)
  }

  const onConnect = ({ source, target }: Connection) => {
    if (!ops || source === target || links.some((l) => l.from === source && l.to === target)) return
    record(() => addLink(source, target), () => dropLink(source, target))
  }
  const onEdgesDelete = (deleted: Edge[]) => {
    if (!ops) return
    const gone = deleted.map((e) => linksRef.current.find((l) => l.from === e.source && l.to === e.target) ?? { from: e.source, to: e.target, type: 'fs', lag: 0 })
    record(
      () => Promise.all(gone.map((l) => dropLink(l.from, l.to))),
      () => Promise.all(gone.map((l) => addLink(l.from, l.to, { type: l.type, lag: l.lag }))),
    )
  }

  // A box with no link dropped across an arrow A → B goes in between: A → box → B.
  const canInsert = (id: string) => !links.some((l) => l.from === id || l.to === id)
  const onInsert = (id: string, { source: a, target: b }: Edge) => {
    // The new links first: a refused one leaves the old arrow in place.
    record(
      async () => {
        await Promise.all([addLink(a, id), addLink(id, b)])
        await dropLink(a, b)
      },
      async () => {
        await addLink(a, b)
        await Promise.all([dropLink(a, id), dropLink(id, b)])
      },
    )
  }

  const missing = rows.filter((r) => removedSet.has(r.id))
  const needle = query.trim().toLowerCase()
  const pickerRows = picker
    ? picker.ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is T => !!r && titleOf(r).toLowerCase().includes(needle))
    : []

  if (loaded.capped) return <DiagramCapNotice />
  if (loaded.loading) return <DiagramLoading />
  return (
    <>
      <ErrorAlert error={error ?? (loaded.error ? { code: 'INTERNAL_ERROR', message: loaded.error } : null)} />
      <ViewBanner open={cycle} status="warning">{t('Dependency cycle: critical path not computed')}</ViewBanner>
      {showCritical ? (
        <DiagramCanvas
          // Its own canvas: the user's PERT layout is neither read nor saved from here.
          key="critical"
          entity={entity}
          mode="pert"
          title={t('PERT - critical path')}
          nodes={rfNodes
            .filter((n) => criticalPositions[n.id])
            .map((n) => ({ ...n, data: { ...(n.data as TaskBoxData), editable: false, onRemove: undefined } }))}
          edges={edges.filter((e) => sched?.links.get(`${e.source}->${e.target}`)?.criticality === 'critical' && criticalPositions[e.source] && criticalPositions[e.target])}
          autoLayout={() => criticalPositions}
          positions={criticalPositions}
          readOnly
          simpleExport
          legend={criticalLegend}
          toolbarExtra={
            <>
              <ToolButton icon="route" label={t('Critical path only')} aria-pressed onClick={() => setCriticalOnly(false)} />
              {exchangeMenu}
            </>
          }
        />
      ) : (
      <DiagramCanvas
        key="full"
        entity={entity}
        mode="pert"
        title={t('PERT')}
        nodes={rfNodes}
        edges={edges}
        autoLayout={() => layoutPert(drawnRows.map((r) => r.id), links, TASK_BOX_SIZE, orderOf)}
        folded={removed}
        onFoldedChange={setRemoved}
        onConnect={canLink ? onConnect : undefined}
        onEdgesDelete={canLink ? onEdgesDelete : undefined}
        onEdgeOpen={canEditLinks ? (e) => setEditing(links.find((l) => l.id === e.id) ?? null) : undefined}
        onInsert={canLink ? onInsert : undefined}
        canInsert={canInsert}
        history={history}
        notes
        simpleExport
        legend={legend}
        regions={zoneRegions}
        toolbarExtra={
          <>
            {zoneToggle}
            <ToolButton
              icon="plus"
              label={t('Add task')}
              disabled={!missing.length}
              aria-haspopup="menu"
              // The ids listed stay those missing when it opened: unticking one takes it back off.
              onClick={(e) => {
                setQuery('')
                setPicker({ anchor: e.currentTarget, ids: missing.map((r) => r.id) })
              }}
            />
            {schedulePin ? <ToolButton icon="route" label={t('Critical path')} aria-pressed={criticalOn} onClick={() => setCriticalPath({ show: !criticalOn })} /> : null}
            {schedulePin && criticalOn ? (
              <>
                <ToolButton icon="eye-slash" label={t('Dim tasks off the path')} aria-pressed={criticalDim} onClick={() => setCriticalPath({ dim: !criticalDim })} />
                <CriticalPathSettings pin={schedulePin} schedule={server} onSaved={() => setSettingsVersion((v) => v + 1)} onError={(m) => setError({ code: 'VALIDATION_ERROR', message: m })} />
              </>
            ) : null}
            <ToolButton icon="route" label={t('Critical path only')} aria-pressed={false} disabled={!criticalIds.length} onClick={() => setCriticalOnly(true)} />
            {sched && criticalOn ? <CriticalPathSummary schedule={sched} /> : null}
            {pert.hiddenLinks > 0 ? <Chip size="small" label={pert.hiddenLinks === 1 ? t('1 hidden link') : t('{n} hidden links').replace('{n}', String(pert.hiddenLinks))} /> : null}
            {exchangeMenu}
          </>
        }
      />
      )}
      {editing ? (
        <DependencyWizard
          key={editing.id}
          open
          editing
          task={{ id: editing.to, name: titleOf(rows.find((r) => r.id === editing.to)!) || editing.to }}
          tasks={[editing.from, editing.to].map((id) => ({ id, name: titleOf(rows.find((r) => r.id === id)!) || id }))}
          links={[]}
          initial={{ type: editing.type, lag: editing.lag, role: 'successor', other: editing.from }}
          onSave={async (v) => {
            const before = { type: editing.type, lag: editing.lag }
            const { from, to } = editing
            // A type picked here is a person's choice: the Gantt will then only propose changes.
            const manual = v.type !== before.type ? { manual: true } : {}
            await history.perform(() => setLink(from, to, { type: v.type, lag: v.lag, ...manual }), () => setLink(from, to, before))
          }}
          onDelete={async () => {
            const l = editing
            await history.perform(() => dropLink(l.from, l.to), () => addLink(l.from, l.to, { type: l.type, lag: l.lag }))
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <Menu
        open={!!picker}
        onClose={() => setPicker(null)}
        anchorEl={picker?.anchor}
        autoFocus={false}
        slotProps={{ paper: { sx: { maxHeight: 420, width: 320 } } }}
        data-testid="pert-add-task-menu"
      >
        <TextField
          size="small"
          fullWidth
          autoFocus
          placeholder={t('Search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          // MenuList's typeahead would steal the letters typed here.
          onKeyDown={(e) => e.stopPropagation()}
          slotProps={{ htmlInput: { 'aria-label': t('Search') } }}
          sx={{ px: 1.5, pb: 1 }}
        />
        {pickerRows.map((r) => (
          <MenuItem key={r.id} dense onClick={() => setDrawn(r.id, removedSet.has(r.id))}>
            <Checkbox size="small" checked={!removedSet.has(r.id)} tabIndex={-1} sx={{ p: 0.5, mr: 1 }} />
            <ListItemText primary={titleOf(r)} />
          </MenuItem>
        ))}
        {picker && !pickerRows.length ? <MenuItem disabled>{t('No match')}</MenuItem> : null}
      </Menu>
    </>
  )
}
