'use client'
import { matchesTileFilters, tileFilters, tileListOptions } from './graph-tile-filter'
import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Chip from '@mui/material/Chip'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import ReactGridLayout, { useContainerWidth, verticalCompactor, type Layout } from 'react-grid-layout'
import { GRID_UNIT, type GraphField, type GraphFieldDraft, type Tile, type TileType } from '../api/graph'
import type { SerializedError } from '../api/errors'
import { usePermission } from '../auth/Can'
import { useT } from '../i18n/translate'
import { fieldLabel, type ViewDescriptor } from './descriptor'
import { mergeListOptions, type EntityListOptions } from '../api/list-options'
import { planTile, useServerTileData } from './graph-server'
import { tileSource, useIndicatorTileData } from './graph-indicators'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { ErrorAlert } from './error-alert'
import { calcKeysIn, expandByChildren, withCalculatedFields } from './graph-aggregate'
import { useRelationOps, type RelationRecord } from './relation-ops'
import { CalcFieldDialog, CalcFieldsPanel } from './graph-calc-fields'
import { useGraphOps } from './graph-ops'
import { GraphWidgetBody } from './graph-widgets'
import { WidgetConfigDialog, type WidgetDraft } from './graph-widget-config'
import { layout as layoutTokens } from './tokens'
import type { HasId } from './stores'

// Graph display mode (docs/roadmaps/list-view-modes.md, Phase 4.6): a
// react-grid-layout (RGL) v2 canvas of resizable/movable tiles. Layout persists
// through GraphOps (a context the host provides, like RelationOps) — unlike
// Kanban/Calendar, a tile move is workspace SETTINGS state (ADR-006), not an
// entity record write, so it does NOT go through EntityActions. Tile widget
// BODIES aggregate over `records`, the SAME already-fetched page TreeRenderer's
// other modes render from — no new fetch, except the `list` widget, which
// reuses RelationOps for a real server-side filtered query (see
// graph-widgets.tsx) — none of that changed by this migration.

/** Per-type minimum tile size (grid units), replacing the old uniform floor —
 * reverse-engineered from each widget's actual rendered pixel dimensions in
 * graph-widgets.tsx (XyChart's fixed 96px-tall svg, PieChart's 84px donut +
 * legend column, a compact DataGrid needing a header + a row or two). Tune
 * visually if a widget still reads as cramped; not load-bearing for
 * correctness. */
const TILE_MIN_SIZE: Record<TileType, { minW: number; minH: number }> = {
  stat: { minW: 2, minH: 2 },
  xy: { minW: 4, minH: 5 },
  bar: { minW: 4, minH: 5 },
  pie: { minW: 5, minH: 5 },
  list: { minW: 4, minH: 4 },
}

const DEFAULT_TILE_W = 6 // 180px
const DEFAULT_TILE_H = 6 // 180px

/** Where a newly added tile lands: below the lowest existing (visible) tile,
 * at the left edge — a simple, deterministic initial guess; `verticalCompactor`
 * settles it into its final resting slot on the next render regardless. */
function nextTilePosition(tiles: Tile[]): { x: number; y: number } {
  return { x: 0, y: tiles.reduce((max, tl) => Math.max(max, tl.y + tl.h), 0) }
}

/**
 * Merge react-grid-layout's reported positions back onto our tiles by id.
 * Hidden tiles are never passed to RGL (filtered out before rendering), so
 * they never appear in `rglLayout` — their geometry must stay untouched, not
 * reset or dropped. Exported for direct unit testing.
 */
export function applyRGLLayout(tiles: Tile[], rglLayout: Layout): Tile[] {
  const byId = new Map(rglLayout.map((item) => [item.i, item]))
  return tiles.map((tl) => {
    const item = byId.get(tl.id)
    return item ? { ...tl, x: item.x, y: item.y, w: item.w, h: item.h } : tl
  })
}

/**
 * The visible tile chrome, shared by both canvas branches: an inset Card
 * (5px from the outer cell on every side, so adjacent tiles keep a real gap
 * the grid math never sees), a floating title, the editing-only ✎/× buttons,
 * and the widget body. The PARENT positions it: on desktop the outer element
 * is RGL's absolutely-positioned grid cell; in the phone projection it is a
 * plain relatively-positioned Box with an explicit height.
 */
function GraphTileCard<T extends HasId>({
  tile,
  editing,
  descriptor,
  records,
  recordTotal,
  calcFields,
  listOptions,
  onConfigure,
  onHide,
}: {
  tile: Tile
  editing: boolean
  descriptor: ViewDescriptor<T>
  records: T[]
  recordTotal: number | undefined
  calcFields: GraphField[]
  /** Active list filters, forwarded to server-side aggregation (ADR-023). */
  listOptions: EntityListOptions | undefined
  onConfigure?: () => void
  onHide?: () => void
}) {
  const t = useT()
  const graphOps = useGraphOps()
  const fieldOf = (name: string) => descriptor.fields.find((f) => f.name === name)
  const plan = planTile(
    tile,
    calcFields,
    (name) => fieldOf(name)?.type === 'number',
    (name) => {
      const f = fieldOf(name)
      return f ? fieldLabel(f) : name
    },
  )
  // The tile's own filters ride along with the search bar's (graph-tile-filter.ts).
  const filters = tileFilters(tile.config)
  const tileOptions = filters.length > 0 ? mergeListOptions(listOptions, tileListOptions(filters)) : listOptions
  const tileRecords = filters.length > 0 ? records.filter((r) => matchesTileFilters(r as Record<string, unknown>, filters)) : records
  const server = useServerTileData(descriptor.entity, plan, graphOps, tileOptions)
  // A tile reading a module's indicator for the record the list is filtered on.
  const indicator = useIndicatorTileData(tile, listOptions)
  const source = tileSource(tile)
  // In edit mode a click on the tile opens its wizard; a press that moved is a drag, not a click.
  const pressAt = useRef<{ x: number; y: number } | null>(null)
  const configurable = editing && onConfigure
  return (
    <Card
      variant="outlined"
      data-testid={`graph-card-${tile.id}`}
      onPointerDown={configurable ? (e) => (pressAt.current = { x: e.clientX, y: e.clientY }) : undefined}
      onClick={
        configurable
          ? (e) => {
              const at = pressAt.current
              pressAt.current = null
              if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > 4) return
              onConfigure()
            }
          : undefined
      }
      sx={{
        position: 'absolute',
        inset: '5px',
        borderRadius: '16px',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        cursor: editing ? 'grab' : 'default',
      }}
    >
      <Typography
        variant="subtitle1"
        noWrap
        sx={{
          position: 'absolute',
          top: 8,
          left: 12,
          right: editing ? 64 : 12,
          zIndex: 1,
          fontWeight: 600,
          pointerEvents: 'none',
        }}
      >
        {t(tile.title || tile.type)}
      </Typography>
      {editing ? (
        <Box
          className="graph-tile-no-drag"
          // Its buttons are not a click on the tile.
          onClick={(e) => e.stopPropagation()}
          sx={{ position: 'absolute', top: 2, right: 2, zIndex: 2, display: 'flex' }}
        >
          <IconButton size="small" aria-label={t('Configure widget')} onClick={onConfigure}>
            ✎
          </IconButton>
          <IconButton size="small" aria-label={t('Hide widget')} onClick={onHide}>
            ×
          </IconButton>
        </Box>
      ) : null}
      <CardContent
        sx={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          // A small inset on every side so chart content, a "No data"/"No
          // matching records" message, etc. never sit flush against the
          // tile's edges or rounded corners — top stays wider (30px) to
          // clear the floating title.
          px: 1,
          pb: 1,
          pt: '30px',
          '&:last-child': { pb: 1 },
        }}
      >
        {indicator === 'unpinned' ? (
          <Box sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
            <Typography variant="body2" color="text.secondary">
              {t('Filter the list on one {name} to see this.').replace('{name}', t(source?.scopeLabel ?? source?.scopeEntity ?? '').toLowerCase())}
            </Typography>
          </Box>
        ) : (
          <GraphWidgetBody
            tile={tile}
            descriptor={descriptor}
            records={tileRecords}
            recordTotal={recordTotal}
            server={indicator ?? server}
          />
        )}
      </CardContent>
    </Card>
  )
}

export interface GraphRendererProps<T extends HasId> {
  descriptor: ViewDescriptor<T>
  /** The same already-fetched page TreeRenderer's other modes render from —
   * xy/pie/stat aggregate over this, client-side (v1 — see the roadmap's
   * "Aggregation, v1" contract and Pitfalls). */
  records: T[]
  /** Go's total row count, when known — undefined is treated as "unknown",
   * not "complete", so the partial-data badge stays conservative. */
  recordTotal?: number
  /** The search bar's active structured filters. With a host GraphOps.aggregate,
   * xy/bar/pie/stat tiles aggregate server-side over every row matching them
   * (plus descriptor.listFilter) — ADR-023. */
  listOptions?: EntityListOptions
}

export function GraphRenderer<T extends HasId>({ descriptor, records, recordTotal, listOptions }: GraphRendererProps<T>) {
  const t = useT()
  const graphOps = useGraphOps()
  const relationOps = useRelationOps()
  const canEdit = usePermission('settings:views:write')
  const { width: containerWidth, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true })

  // null = still loading; [] once the read resolves (even to an empty canvas).
  const [saved, setSaved] = useState<Tile[] | null>(null)
  const [defaults, setDefaults] = useState<Tile[]>([])
  // null = view mode; a non-null array is the in-progress edit draft.
  const [draft, setDraft] = useState<Tile[] | null>(null)
  const [error, setError] = useState<SerializedError | null>(null)
  const [saving, setSaving] = useState(false)
  // Which tile the config dialog is editing, or 'new' to add one, or null (closed).
  const [dialogTarget, setDialogTarget] = useState<Tile | 'new' | null>(null)
  // Calculated fields visible to this user (Go filters by role); [] when the host has none.
  const [calcFields, setCalcFields] = useState<GraphField[]>([])
  const [fieldDialogOpen, setFieldDialogOpen] = useState(false)
  // The variable being edited (null = the dialog creates a new one).
  const [editingField, setEditingField] = useState<GraphField | null>(null)
  // Dated variables are computed once per row of this child entity (descriptor.graphDatedRows).
  const datedEntity = descriptor.graphDatedRows?.entity
  const datedLink = descriptor.graphDatedRows?.link
  const [datedRows, setDatedRows] = useState<RelationRecord[]>([])
  const recordIds = records.map((r) => r.id).join(',')
  const wantsDatedRows = calcFields.some((f) => f.dated)
  useEffect(() => {
    if (!wantsDatedRows || !relationOps || !datedEntity || !datedLink || recordIds === '') {
      setDatedRows([])
      return
    }
    let cancelled = false
    relationOps
      .list(datedEntity, { in: { [datedLink]: recordIds.split(',') }, pageSize: 1000 })
      .then((rows) => !cancelled && setDatedRows(rows), () => !cancelled && setDatedRows([]))
    return () => {
      cancelled = true
    }
  }, [wantsDatedRows, relationOps, datedEntity, datedLink, recordIds])

  useEffect(() => {
    graphOps?.listFields?.(descriptor.entity).then(setCalcFields, () => setCalcFields([]))
  }, [graphOps, descriptor.entity])

  useEffect(() => {
    let cancelled = false
    if (!graphOps) {
      setSaved([])
      return
    }
    graphOps.get(descriptor.entity).then(
      (layout) => {
        if (cancelled) return
        setSaved(layout.tiles)
        setDefaults(layout.defaults ?? [])
      },
      () => {
        if (!cancelled) setSaved([])
      },
    )
    return () => {
      cancelled = true
    }
  }, [graphOps, descriptor.entity])

  const editing = draft != null
  const tiles = editing ? draft : (saved ?? [])
  const visibleTiles = tiles.filter((tl) => !tl.hidden)
  // Calculated fields ride the descriptor + records as plain number columns, so
  // every tile type (and the config dialog's pickers) treats them like real
  // ones. A key a tile still references but no longer exists reads 0.
  const calcDescriptor: ViewDescriptor<T> = {
    ...descriptor,
    fields: [
      ...descriptor.fields,
      ...calcFields.map((f) => ({ name: f.key, label: f.label, type: 'number' as const })),
    ],
  }
  const calcRecords = withCalculatedFields(records, calcFields, calcKeysIn(tiles.map((tl) => tl.config)))
  const datedKeys = new Set(calcFields.filter((f) => f.dated).map((f) => f.key))
  /** A tile using a dated variable computes over one row per dated child (each
   * line, or only the last per day — tile config `datedMode`), not per record. */
  const recordsFor = (tile: Tile): T[] => {
    const cfg = tile.config as Record<string, unknown>
    if (!datedLink || !calcKeysIn([cfg]).some((k) => datedKeys.has(k))) return calcRecords
    const expanded = expandByChildren(records, datedRows, datedLink, {
      dateField: typeof cfg.xField === 'string' ? cfg.xField : 'generated_at',
      lastPerDay: cfg.datedMode === 'lastPerDay',
    })
    return withCalculatedFields(expanded, calcFields, calcKeysIn([cfg]))
  }
  const hiddenTiles = editing ? (draft ?? []).filter((tl) => tl.hidden) : []
  // Default tiles not on the canvas right now (absent, or hidden): what "Add default graphs" brings in.
  const missingDefaults = editing ? defaults.filter((d) => !draft?.some((tl) => tl.id === d.id && !tl.hidden)) : []
  // The route's fixed refinement always applies, like loadView's merge.
  const aggregateOptions: EntityListOptions | undefined =
    descriptor.listFilter || listOptions
      ? { ...descriptor.listFilter, ...listOptions, filter: { ...descriptor.listFilter?.filter, ...listOptions?.filter } }
      : undefined

  function startEdit() {
    setError(null)
    setDraft(saved ?? [])
  }

  function cancelEdit() {
    setDraft(null)
    setError(null)
  }

  async function saveEdit() {
    if (!graphOps || !draft) return
    setSaving(true)
    setError(null)
    const result = await graphOps.save(descriptor.entity, draft)
    setSaving(false)
    if (result.ok) {
      setSaved(draft)
      setDraft(null)
    } else {
      setError({ code: 'VALIDATION_ERROR', message: result.message })
    }
  }

  function submitWidget(target: Tile | 'new', wd: WidgetDraft) {
    if (!draft) return
    if (target === 'new') {
      const { x, y } = nextTilePosition(draft.filter((tl) => !tl.hidden))
      const tile: Tile = {
        id: crypto.randomUUID(),
        x,
        y,
        w: DEFAULT_TILE_W,
        h: DEFAULT_TILE_H,
        type: wd.type,
        title: wd.title || undefined,
        config: wd.config,
      }
      setDraft([...draft, tile])
    } else {
      setDraft(draft.map((tl) => (tl.id === target.id ? { ...tl, ...wd, title: wd.title || undefined } : tl)))
    }
    setDialogTarget(null)
  }

  /** Create, or update when a variable is being edited. Returns an error message, or null. */
  async function saveField(draft: GraphFieldDraft) {
    const res = editingField
      ? await graphOps?.updateField?.(editingField.id, {
          label: draft.label,
          formula: draft.formula,
          roles: draft.roles,
          dated: draft.dated,
        })
      : await graphOps?.createField?.(descriptor.entity, draft)
    if (!res || !res.ok) return res?.message ?? 'Calculated fields are not available.'
    setCalcFields((await graphOps?.listFields?.(descriptor.entity)) ?? [])
    setFieldDialogOpen(false)
    return null
  }

  async function deleteField(field: GraphField) {
    const res = await graphOps?.deleteField?.(field.id)
    if (res?.ok) setCalcFields((prev) => prev.filter((f) => f.id !== field.id))
    else setError({ code: 'VALIDATION_ERROR', message: res?.message ?? 'Could not delete the field.' })
  }

  /** Brings the module's missing default tiles onto the draft: a hidden one is shown again where it
   * was, an absent one is added below the current tiles, keeping the preset's own arrangement. */
  function addDefaults() {
    setDraft((prev) => {
      if (!prev) return prev
      const bottom = Math.max(0, ...prev.filter((tl) => !tl.hidden).map((tl) => tl.y + tl.h))
      const ids = new Set(prev.map((tl) => tl.id))
      return [
        ...prev.map((tl) => (tl.hidden && defaults.some((d) => d.id === tl.id) ? { ...tl, hidden: false } : tl)),
        ...defaults.filter((d) => !ids.has(d.id)).map((d) => ({ ...d, y: bottom + d.y, hidden: undefined })),
      ]
    })
  }

  function hideTile(id: string) {
    setDraft((prev) => prev?.map((tl) => (tl.id === id ? { ...tl, hidden: true } : tl)) ?? null)
  }

  function restoreTile(id: string) {
    setDraft((prev) => prev?.map((tl) => (tl.id === id ? { ...tl, hidden: false } : tl)) ?? null)
  }

  function handleLayoutChange(newLayout: Layout) {
    if (!editing) return
    setDraft((prev) => (prev ? applyRGLLayout(prev, newLayout) : prev))
  }

  const canvasCols = Math.max(4, Math.round(containerWidth / GRID_UNIT))
  // Read mode centers the tiles: the grid shrinks to the columns they actually
  // use instead of spanning the page from its left edge. Edit mode keeps the
  // full canvas, so there's room to drag a tile into the empty space.
  const usedCols = Math.max(1, ...visibleTiles.map((tl) => tl.x + tl.w))
  const gridCols = editing ? canvasCols : Math.min(canvasCols, usedCols)
  const gridWidth = editing ? containerWidth : Math.min(containerWidth, gridCols * GRID_UNIT)
  const rglLayout: Layout = visibleTiles.map((tl) => ({
    i: tl.id,
    x: tl.x,
    y: tl.y,
    w: tl.w,
    h: tl.h,
    minW: TILE_MIN_SIZE[tl.type].minW,
    minH: TILE_MIN_SIZE[tl.type].minH,
  }))

  // Phone projection (docs/roadmaps/responsive-displays.md, Phase 2): below
  // the phone width — measured on the canvas's OWN container, the same
  // measurement RGL sizing uses, never the viewport — the canvas renders as a
  // read-only single-column stack instead of mounting RGL at all. It is a
  // PROJECTION of the saved layout, never a migration: it always renders from
  // `saved` (not the draft), shows no toolbar, and has no code path that can
  // write geometry — so a phone visit (or a mid-edit window shrink, which
  // parks the untouched draft until the canvas is wide again) can never
  // corrupt a desktop layout. Editing is desktop-only by design: native HTML5
  // drag doesn't fire on touch anyway (see the roadmap's Pitfalls).
  const phone = mounted && containerWidth > 0 && containerWidth < layoutTokens.phoneMaxWidth
  const phoneTiles = (saved ?? [])
    .filter((tl) => !tl.hidden)
    .sort((a, b) => a.y - b.y || a.x - b.x)

  const loading = saved == null // a settings read resolves fast; nothing to show yet.
  const notAvailable = !loading && !graphOps
  const ready = !loading && !notAvailable

  // The `containerRef` Box below is rendered UNCONDITIONALLY, on every branch,
  // including while loading/not-available — never behind an early return. RGL's
  // useContainerWidth attaches its ResizeObserver in an effect keyed on a ref
  // whose identity only changes once `mounted` first flips true; if this Box
  // only entered the tree on a LATER render (e.g. behind `if (loading) return
  // null`), the observer would have already attached to nothing on the first
  // render and `mounted` would never become true — a real bug this component
  // hit once, not a hypothetical.
  return (
    <Box>
      {notAvailable ? (
        <Typography color="text.secondary">
          {t('Graph layouts are not available in this deployment.')}
        </Typography>
      ) : null}
      {ready ? (
        <>
          <ErrorAlert error={error} />
          {/* No toolbar in the phone projection: it is read-only by contract. */}
          {!phone ? (
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mb: 1 }}>
              {editing ? (
                <>
                  {missingDefaults.length ? (
                    <Button size="small" startIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['plus']} />} onClick={addDefaults} disabled={saving}>
                      {t('Add default graphs')}
                    </Button>
                  ) : null}
                  <Button size="small" onClick={cancelEdit} disabled={saving}>
                    {t('Cancel')}
                  </Button>
                  <Button size="small" variant="contained" onClick={() => void saveEdit()} disabled={saving}>
                    {saving ? t('Saving…') : t('Save')}
                  </Button>
                </>
              ) : canEdit ? (
                <Button size="small" onClick={startEdit}>
                  {t('Edit')}
                </Button>
              ) : null}
            </Box>
          ) : null}
        </>
      ) : null}
      <Box sx={{ display: 'flex', alignItems: 'flex-start' }}>
      {ready && editing && !phone ? (
        <CalcFieldsPanel
          fields={calcFields}
          onAddWidget={() => setDialogTarget('new')}
          onAdd={
            graphOps?.createField
              ? () => {
                  setEditingField(null)
                  setFieldDialogOpen(true)
                }
              : undefined
          }
          onEdit={(f) => {
            setEditingField(f)
            setFieldDialogOpen(true)
          }}
          onDelete={(f) => void deleteField(f)}
        />
      ) : null}
      <Box ref={containerRef} sx={{ position: 'relative', flex: 1, minWidth: 0 }}>
        {ready && editing && !phone ? (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              width: containerWidth,
              pointerEvents: 'none',
              // The "grid of 30px squares" made visible, not just used for math.
              backgroundImage:
                'linear-gradient(to right, rgba(127,127,127,0.15) 1px, transparent 1px), ' +
                'linear-gradient(to bottom, rgba(127,127,127,0.15) 1px, transparent 1px)',
              backgroundSize: `${GRID_UNIT}px ${GRID_UNIT}px`,
            }}
          />
        ) : null}
        {ready && mounted && phone ? (
          // The phone projection: one full-width tile per row, ordered by
          // (y, x) — top-to-bottom, left-to-right of the saved desktop layout.
          // Each wrapper Box provides what RGL's grid cell provides on desktop
          // (a positioned box with an explicit height) so the SAME inset
          // GraphTileCard chrome works unchanged; widgets keep their own
          // useElementSize responsiveness and just get a narrow, full-width box.
          <Stack data-testid="graph-phone-stack">
            {phoneTiles.map((tile) => (
              <Box
                key={tile.id}
                data-testid={`graph-tile-${tile.id}`}
                sx={{
                  position: 'relative',
                  height: Math.max(tile.h, TILE_MIN_SIZE[tile.type].minH) * GRID_UNIT,
                }}
              >
                <GraphTileCard
                  tile={tile}
                  editing={false}
                  descriptor={calcDescriptor}
                  records={recordsFor(tile)}
                  recordTotal={recordTotal}
                  calcFields={calcFields}
                  listOptions={aggregateOptions}
                />
              </Box>
            ))}
          </Stack>
        ) : null}
        {ready && mounted && !phone ? (
          <Box data-testid="graph-grid" sx={{ width: gridWidth, mx: 'auto' }}>
            <ReactGridLayout
              layout={rglLayout}
              width={gridWidth}
              gridConfig={{ cols: gridCols, rowHeight: GRID_UNIT, margin: [0, 0], containerPadding: [0, 0] }}
              // No dragConfig.handle: the whole tile is the drag surface (there's no
              // dedicated header bar anymore) — dragConfig.cancel still excludes the
              // floating configure/hide buttons, and RGL itself always excludes its
              // own resize handles regardless.
              dragConfig={{ enabled: editing, cancel: '.graph-tile-no-drag' }}
              resizeConfig={{ enabled: editing, handles: ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] }}
              compactor={verticalCompactor}
              onLayoutChange={handleLayoutChange}
            >
              {visibleTiles.map((tile) => (
                // This OUTER element is the one RGL clones its computed position/size
                // onto (the full occupied grid cell, positioned absolute by RGL itself
                // — that alone already makes it a valid containing block, nothing extra
                // needed here) — kept bare (no border/radius/background) so the VISIBLE
                // Card inside GraphTileCard can be inset 5px from it on every side,
                // leaving a real empty gap between adjacent tiles that the grid math
                // itself never sees (drag/resize/compaction still operate on the full,
                // un-inset cell).
                <Box key={tile.id} data-testid={`graph-tile-${tile.id}`}>
                  <GraphTileCard
                    tile={tile}
                    editing={editing}
                    descriptor={calcDescriptor}
                    records={recordsFor(tile)}
                    recordTotal={recordTotal}
                    calcFields={calcFields}
                    listOptions={aggregateOptions}
                    onConfigure={() => setDialogTarget(tile)}
                    onHide={() => hideTile(tile.id)}
                  />
                </Box>
              ))}
            </ReactGridLayout>
          </Box>
        ) : null}
      </Box>
      </Box>

      {ready && editing && !phone && hiddenTiles.length > 0 ? (
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary">
            {t('Hidden widgets:')}
          </Typography>
          {hiddenTiles.map((tl) => (
            <Chip
              key={tl.id}
              data-testid={`graph-hidden-chip-${tl.id}`}
              size="small"
              label={tl.title || t(tl.type)}
              onClick={() => restoreTile(tl.id)}
            />
          ))}
        </Stack>
      ) : null}

      <CalcFieldDialog
        open={fieldDialogOpen}
        initial={editingField}
        numberFieldNames={calcDescriptor.fields.filter((f) => f.type === 'number').map((f) => f.name)}
        onClose={() => setFieldDialogOpen(false)}
        onSubmit={saveField}
      />

      {ready ? (
        <WidgetConfigDialog
          open={dialogTarget != null}
          descriptor={calcDescriptor}
          initial={
            dialogTarget && dialogTarget !== 'new'
              ? { type: dialogTarget.type, title: dialogTarget.title ?? '', config: dialogTarget.config }
              : null
          }
          onClose={() => setDialogTarget(null)}
          onSubmit={(wd) => dialogTarget && submitWidget(dialogTarget, wd)}
        />
      ) : null}
    </Box>
  )
}
