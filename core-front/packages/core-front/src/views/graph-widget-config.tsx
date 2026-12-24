'use client'
import { useEffect, useState } from 'react'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import MenuItem from '@mui/material/MenuItem'
import FormControlLabel from '@mui/material/FormControlLabel'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { TILE_TYPES, type TileType } from '../api/graph'
import { fieldLabel, type JsonValue, type ViewDescriptor } from './descriptor'
import type { BarMode, FullAggregate, NumericAggregate } from './graph-aggregate'
import { orderedFields } from './layout-fields'
import { useT } from '../i18n/translate'
import { BannerScope, BannerSlot, ViewBanner } from './banner'
import type { HasId } from './stores'
import type { TileSource } from './graph-indicators'
import { tileFilters, type TileFilter } from './graph-tile-filter'
import { TileFiltersEditor } from './graph-tile-filter-editor'

// The "+ Add widget" / "configure a tile" dialog (docs/roadmaps/list-view-modes.md,
// Phase 5) — Phase 4 shipped this as a type-picker-only placeholder; this is
// the real per-type config form the DoD calls for. Field pickers are sourced
// from the entity's OWN descriptor (never free text), so a Tile.config can
// only ever reference fields that actually exist — the same "descriptors are
// the source of truth for what fields exist" discipline the rest of the
// engine follows. Reused for both adding a new tile and re-configuring an
// existing one (`initial` present).

export interface WidgetDraft {
  type: TileType
  title: string
  config: JsonValue
}

const AGGREGATE_OPTIONS: readonly FullAggregate[] = ['sum', 'mean', 'median', 'count']
const BUCKET_OPTIONS = ['day', 'week', 'month'] as const
const XY_AGGREGATE_OPTIONS: readonly NumericAggregate[] = ['sum', 'avg', 'count']
/** Sentinel for pie's optional value field — '' can't be a Select value. */
const NO_VALUE_FIELD = '__count__'
/** Sentinel for xy/bar's optional series field — '' can't be a Select value. */
const NO_SERIES_FIELD = '__single__'
const BAR_MODE_OPTIONS: readonly BarMode[] = ['grouped', 'stacked']

function readString(config: Record<string, unknown>, key: string): string {
  const v = config[key]
  return typeof v === 'string' ? v : ''
}
function readStringArray(config: Record<string, unknown>): string[] {
  const v = config.displayFields
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

export function WidgetConfigDialog<T extends HasId>({
  open,
  descriptor,
  initial,
  onClose,
  onSubmit,
}: {
  open: boolean
  descriptor: ViewDescriptor<T>
  /** Present when re-configuring an existing tile; absent when adding a new one. */
  initial?: WidgetDraft | null
  onClose: () => void
  onSubmit: (draft: WidgetDraft) => void
}) {
  const t = useT()
  const [type, setType] = useState<TileType>('stat')
  const [title, setTitle] = useState('')

  const [xField, setXField] = useState('')
  // One entry = a single line; several = several lines on the same chart.
  const [yFields, setYFields] = useState<string[]>([])
  const [seriesField, setSeriesField] = useState('')
  const [xyAggregate, setXyAggregate] = useState<NumericAggregate>('sum')
  const [bucket, setBucket] = useState<'day' | 'week' | 'month'>('month')
  const [barMode, setBarMode] = useState<BarMode>('grouped')
  // Dated variables: every dated line (default) or only the last one per day.
  const [lastPerDay, setLastPerDay] = useState(false)

  const [groupByField, setGroupByField] = useState('')
  const [valueField, setValueField] = useState('')

  const [statField, setStatField] = useState('')
  const [statAggregate, setStatAggregate] = useState<FullAggregate>('count')

  const [tileFilterRows, setTileFilterRows] = useState<TileFilter[]>([])
  const [filterField, setFilterField] = useState('')
  const [filterValue, setFilterValue] = useState('')
  const [displayFields, setDisplayFields] = useState<string[]>([])
  // A module indicator tile (config.source): its figure comes from the module, so only
  // its title and unit are editable; the rest of the source is kept as it is.
  const [source, setSource] = useState<TileSource | null>(null)
  const [unit, setUnit] = useState('')

  // (Re)seed local state whenever the dialog opens — from `initial` when
  // configuring an existing tile, or sensible defaults for a new one.
  useEffect(() => {
    if (!open) return
    const seedType = initial?.type ?? 'stat'
    const config = (initial?.config && typeof initial.config === 'object' && !Array.isArray(initial.config)
      ? (initial.config as Record<string, unknown>)
      : {}) as Record<string, unknown>
    setType(seedType)
    setTitle(initial?.title ?? '')
    const src = config.source as Partial<TileSource> | undefined
    const sourced = src && src.scopeField && src.scopeEntity && src.path && src.key ? (src as TileSource) : null
    setSource(sourced)
    setUnit(sourced?.unit ?? '')
    setXField(readString(config, 'xField'))
    const seededYs = Array.isArray(config.yFields)
      ? config.yFields.filter((x): x is string => typeof x === 'string')
      : []
    setYFields(seededYs.length > 0 ? seededYs : readString(config, 'yField') ? [readString(config, 'yField')] : [])
    setSeriesField(readString(config, 'seriesField'))
    const rawXyAgg = config.aggregate
    setXyAggregate(rawXyAgg === 'avg' || rawXyAgg === 'count' ? rawXyAgg : 'sum')
    const rawBucket = config.bucket
    setBucket(rawBucket === 'day' || rawBucket === 'week' ? rawBucket : 'month')
    const rawBarMode = config.mode
    setBarMode(rawBarMode === 'stacked' ? 'stacked' : 'grouped')
    setLastPerDay(config.datedMode === 'lastPerDay')
    setGroupByField(readString(config, 'groupByField'))
    setValueField(readString(config, 'valueField'))
    setStatField(readString(config, 'field'))
    const rawStatAgg = config.aggregate
    setStatAggregate(
      rawStatAgg === 'mean' || rawStatAgg === 'median' || rawStatAgg === 'sum' || rawStatAgg === 'count'
        ? rawStatAgg
        : 'count',
    )
    setTileFilterRows(tileFilters(config))
    setFilterField(readString(config, 'filterField'))
    setFilterValue(readString(config, 'filterValue'))
    const seededDisplay = readStringArray(config)
    setDisplayFields(
      seededDisplay.length > 0 ? seededDisplay : orderedFields(descriptor, { limit: 3 }).map((f) => f.name),
    )
  }, [open, initial, descriptor])

  // `*_at` text fields (e.g. rent receipts' generated_at, an ISO timestamp) bucket
  // exactly like dates — bucketKey only reads the leading YYYY-MM-DD.
  const dateFields = descriptor.fields.filter((f) => f.type === 'date' || f.name.endsWith('_at'))
  const numberFields = descriptor.fields.filter((f) => f.type === 'number')
  const groupableFields = descriptor.fields.filter(
    (f) => f.type === 'selection' || f.type === 'text' || f.type === 'boolean',
  )
  const fieldsByName = new Map(descriptor.fields.map((f) => [f.name, f]))

  /** The config this draft would produce, or an error message if it's not
   * valid yet — checked live so Add/Save disables instead of failing later,
   * and a mismatched combination (e.g. a text field on a mean stat) surfaces
   * IN the dialog, never silently at render time. */
  function build(): { config: JsonValue } | { error: string } {
    if (source) {
      const next: Record<string, string> = { ...source }
      delete next.unit
      if (unit.trim()) next.unit = unit.trim()
      return { config: { source: next } }
    }
    switch (type) {
      case 'xy':
        if (!xField) return { error: t('Pick a date field for X.') }
        if (yFields.length === 0) return { error: t('Pick a number field for Y.') }
        return {
          config: {
            xField,
            yField: yFields[0]!,
            ...(yFields.length > 1 ? { yFields } : {}),
            ...(seriesField ? { seriesField } : {}),
            ...(lastPerDay ? { datedMode: 'lastPerDay' } : {}),
            aggregate: xyAggregate,
            bucket,
          },
        }
      case 'bar':
        if (!xField) return { error: t('Pick a date field for X.') }
        if (yFields.length === 0) return { error: t('Pick a number field for Y.') }
        return {
          config: {
            xField,
            yField: yFields[0]!,
            ...(yFields.length > 1 ? { yFields } : {}),
            ...(seriesField ? { seriesField } : {}),
            ...(lastPerDay ? { datedMode: 'lastPerDay' } : {}),
            mode: barMode,
            aggregate: xyAggregate,
            bucket,
          },
        }
      case 'pie':
        // No aggregate here on purpose: slices are always sized by record
        // count per group (docs/roadmaps/list-view-modes.md Phase 5.2) —
        // valueField, if picked, only adds a displayed sum to the tooltip.
        if (!groupByField) return { error: t('Pick a field to group by.') }
        return { config: valueField ? { groupByField, valueField } : { groupByField } }
      case 'stat': {
        if (!statField) return { error: t('Pick a field.') }
        if (statAggregate !== 'count' && fieldsByName.get(statField)?.type !== 'number') {
          return { error: t('Mean, median and sum need a number field.') }
        }
        return { config: { field: statField, aggregate: statAggregate } }
      }
      case 'list':
        if (!filterField) return { error: t('Pick a field to filter on.') }
        if (!filterValue) return { error: t('Enter a value to filter on.') }
        if (displayFields.length === 0) return { error: t('Pick at least one column to display.') }
        return { config: { filterField, filterValue, displayFields } }
    }
  }
  // stat/xy/bar/pie: the tile's own filters, filled-in rows only.
  const builtFilters = tileFilters({ filters: tileFilterRows })
  const built = ((): { config: JsonValue } | { error: string } => {
    const b = build()
    if ('error' in b || source || type === 'list' || builtFilters.length === 0) return b
    return { config: { ...(b.config as Record<string, JsonValue>), filters: builtFilters as unknown as JsonValue } }
  })()

  function reset() {
    setType('stat')
    setTitle('')
  }
  function handleCancel() {
    reset()
    onClose()
  }
  function handleSubmit() {
    if ('error' in built) return
    onSubmit({ type, title: title.trim(), config: built.config })
    reset()
  }

  return (
    <Dialog open={open} onClose={handleCancel} fullWidth maxWidth="xs">
      {/* The dialog's own banner scope: its warnings show at its top. */}
      <BannerScope>
      <DialogTitle>{initial ? t('Configure widget') : t('Add widget')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <BannerSlot sx={{ mb: 0 }} />
          {source ? (
            <Typography variant="body2" color="text.secondary" data-testid="graph-widget-source">
              {t('Module indicator')}: {source.key}
            </Typography>
          ) : (
          <FormControl fullWidth>
            <InputLabel id="graph-widget-type">{t('Widget type')}</InputLabel>
            <Select
              labelId="graph-widget-type"
              label={t('Widget type')}
              value={type}
              onChange={(e) => setType(e.target.value as TileType)}
            >
              {TILE_TYPES.map((candidate) => (
                <MenuItem key={candidate} value={candidate}>
                  {t(candidate)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          )}
          <TextField label={t('Title')} value={title} onChange={(e) => setTitle(e.target.value)} fullWidth />
          {source && type === 'stat' ? (
            <TextField label={t('Unit')} value={unit} onChange={(e) => setUnit(e.target.value)} fullWidth />
          ) : null}

          {!source && type === 'xy' || type === 'bar' ? (
            <>
              <FormControl fullWidth>
                <InputLabel id="graph-xy-x">{t('X field (date)')}</InputLabel>
                <Select
                  labelId="graph-xy-x"
                  label={t('X field (date)')}
                  value={xField}
                  onChange={(e) => setXField(e.target.value)}
                >
                  {dateFields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl fullWidth>
                <InputLabel id="graph-xy-y">{t('Y fields (number, several = several lines)')}</InputLabel>
                <Select
                  labelId="graph-xy-y"
                  label={t('Y fields (number, several = several lines)')}
                  multiple
                  value={yFields}
                  onChange={(e) =>
                    setYFields(typeof e.target.value === 'string' ? e.target.value.split(',') : e.target.value)
                  }
                >
                  {numberFields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl fullWidth>
                <InputLabel id="graph-xy-aggregate">{t('Aggregate')}</InputLabel>
                <Select
                  labelId="graph-xy-aggregate"
                  label={t('Aggregate')}
                  value={xyAggregate}
                  onChange={(e) => setXyAggregate(e.target.value as NumericAggregate)}
                >
                  {XY_AGGREGATE_OPTIONS.map((a) => (
                    <MenuItem key={a} value={a}>
                      {t(a)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl fullWidth>
                <InputLabel id="graph-xy-bucket">{t('Bucket')}</InputLabel>
                <Select
                  labelId="graph-xy-bucket"
                  label={t('Bucket')}
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value as 'day' | 'week' | 'month')}
                >
                  {BUCKET_OPTIONS.map((b) => (
                    <MenuItem key={b} value={b}>
                      {t(b)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl fullWidth>
                <InputLabel id="graph-xy-series">{t('Series field (optional)')}</InputLabel>
                <Select
                  labelId="graph-xy-series"
                  label={t('Series field (optional)')}
                  value={seriesField || NO_SERIES_FIELD}
                  onChange={(e) => setSeriesField(e.target.value === NO_SERIES_FIELD ? '' : e.target.value)}
                >
                  <MenuItem value={NO_SERIES_FIELD}>{t('None (single line)')}</MenuItem>
                  {groupableFields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControlLabel
                control={<Switch checked={lastPerDay} onChange={(e) => setLastPerDay(e.target.checked)} />}
                label={t('Dated variables: last line per day only (off = every line)')}
              />
              {type === 'bar' ? (
                <FormControl fullWidth>
                  <InputLabel id="graph-bar-mode">{t('Bar mode')}</InputLabel>
                  <Select
                    labelId="graph-bar-mode"
                    label={t('Bar mode')}
                    value={barMode}
                    onChange={(e) => setBarMode(e.target.value as BarMode)}
                  >
                    {BAR_MODE_OPTIONS.map((m) => (
                      <MenuItem key={m} value={m}>
                        {t(m)}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              ) : null}
            </>
          ) : null}

          {!source && type === 'pie' ? (
            <>
              <FormControl fullWidth>
                <InputLabel id="graph-pie-group">{t('Group by field')}</InputLabel>
                <Select
                  labelId="graph-pie-group"
                  label={t('Group by field')}
                  value={groupByField}
                  onChange={(e) => setGroupByField(e.target.value)}
                >
                  {groupableFields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl fullWidth>
                <InputLabel id="graph-pie-value">{t('Value field (shown in tooltip only)')}</InputLabel>
                <Select
                  labelId="graph-pie-value"
                  label={t('Value field (shown in tooltip only)')}
                  value={valueField || NO_VALUE_FIELD}
                  onChange={(e) => setValueField(e.target.value === NO_VALUE_FIELD ? '' : e.target.value)}
                >
                  <MenuItem value={NO_VALUE_FIELD}>{t('None')}</MenuItem>
                  {numberFields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <Typography variant="caption" color="text.secondary">
                {t('Slices are always sized by how many records fall in each group.')}
              </Typography>
            </>
          ) : null}

          {!source && type === 'stat' ? (
            <>
              <FormControl fullWidth>
                <InputLabel id="graph-stat-field">{t('Field')}</InputLabel>
                <Select
                  labelId="graph-stat-field"
                  label={t('Field')}
                  value={statField}
                  onChange={(e) => setStatField(e.target.value)}
                >
                  {descriptor.fields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl fullWidth>
                <InputLabel id="graph-stat-aggregate">{t('Aggregate')}</InputLabel>
                <Select
                  labelId="graph-stat-aggregate"
                  label={t('Aggregate')}
                  value={statAggregate}
                  onChange={(e) => setStatAggregate(e.target.value as FullAggregate)}
                >
                  {AGGREGATE_OPTIONS.map((a) => (
                    <MenuItem key={a} value={a}>
                      {t(a)}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </>
          ) : null}

          {!source && type === 'list' ? (
            <>
              <FormControl fullWidth>
                <InputLabel id="graph-list-filter-field">{t('Filter field')}</InputLabel>
                <Select
                  labelId="graph-list-filter-field"
                  label={t('Filter field')}
                  value={filterField}
                  onChange={(e) => setFilterField(e.target.value)}
                >
                  {descriptor.fields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <TextField
                label={t('Filter value')}
                value={filterValue}
                onChange={(e) => setFilterValue(e.target.value)}
                fullWidth
              />
              <FormControl fullWidth>
                <InputLabel id="graph-list-display-fields">{t('Columns to show')}</InputLabel>
                <Select
                  labelId="graph-list-display-fields"
                  label={t('Columns to show')}
                  multiple
                  value={displayFields}
                  onChange={(e) =>
                    setDisplayFields(
                      typeof e.target.value === 'string' ? e.target.value.split(',') : e.target.value,
                    )
                  }
                >
                  {descriptor.fields.map((f) => (
                    <MenuItem key={f.name} value={f.name}>
                      {t(fieldLabel(f))}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </>
          ) : null}

          {!source && type !== 'list' ? (
            <TileFiltersEditor fields={groupableFields} filters={tileFilterRows} onChange={setTileFilterRows} />
          ) : null}

          <ViewBanner status="warning" open={'error' in built}>
            {'error' in built ? built.error : null}
          </ViewBanner>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleCancel}>{t('Cancel')}</Button>
        <Button variant="contained" onClick={handleSubmit} disabled={'error' in built}>
          {initial ? t('Save') : t('Add')}
        </Button>
      </DialogActions>
      </BannerScope>
    </Dialog>
  )
}
