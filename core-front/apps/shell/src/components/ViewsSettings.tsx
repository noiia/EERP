'use client'
import { useState } from 'react'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import FormControl from '@mui/material/FormControl'
import FormControlLabel from '@mui/material/FormControlLabel'
import IconButton from '@mui/material/IconButton'
import InputLabel from '@mui/material/InputLabel'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableContainer from '@mui/material/TableContainer'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import useMediaQuery from '@mui/material/useMediaQuery'
import {
  byPrefixAndName,
  effectiveViewFields,
  type EffectiveViewFields,
  type FieldDescriptor,
  fieldLabel,
  layout,
  FontAwesomeIcon,
  useT,
  ViewBanner,
  type ViewFieldsConfig,
  type ViewModeDefaults,
} from '@eerp/core-front'
import { setEntityViewFields } from '@/lib/view-fields'

// Settings → Views: which field powers each entity's Kanban status column,
// Calendar date positioning and Gantt bars (start + end), and whether Graph mode is on
// (docs/roadmaps/list-view-modes.md, ADR-006 and its module-defaults
// amendment). The durable value is server state (app_settings key
// views.<entity>.fields, PUT /settings/views/:entity/fields, permission
// settings:views:write — Go re-authorizes every write): this component holds
// only the optimistic client-side mirror the page seeded it with, PLUS each
// entity's own `defaults` (a module's hardcoded baseline, sourced from its
// ViewDescriptor — never written here, only read and offered as "revert to").

export interface ViewEntityRow {
  entity: string
  kanbanFields: FieldDescriptor[]
  dateFields: FieldDescriptor[]
  config: ViewFieldsConfig
  defaults: ViewModeDefaults
}

/** Sentinel for "no field chosen" — a Select can't use '' AND a real empty
 * meaning both (mirrors FormatSettings' NONE_VALUE pattern). */
const NONE_VALUE = '__none__'

/** The two Gantt pickers: both offer the entity's date fields. */
const GANTT_PICKERS = [
  { key: 'ganttStartField', label: 'Gantt start' },
  { key: 'ganttEndField', label: 'Gantt end' },
] as const

/** True once ANY field/flag the module hardcoded a default for is actively
 * overridden — the only state a "revert to module settings" action makes
 * sense in. */
function hasOverride(row: ViewEntityRow): boolean {
  const { defaults, config } = row
  return (
    (defaults.kanbanStatusField !== undefined && config.kanbanStatusField != null) ||
    (defaults.calendarDateField !== undefined && config.calendarDateField != null) ||
    (defaults.enableGraphs !== undefined && config.enableGraphs != null) ||
    (defaults.ganttStartField !== undefined && config.ganttStartField != null) ||
    (defaults.ganttEndField !== undefined && config.ganttEndField != null)
  )
}

function hasAnyDefault(defaults: ViewModeDefaults): boolean {
  return (
    defaults.kanbanStatusField !== undefined ||
    defaults.calendarDateField !== undefined ||
    defaults.enableGraphs !== undefined ||
    defaults.ganttStartField !== undefined ||
    defaults.ganttEndField !== undefined
  )
}

/** The pending edit awaiting confirmation — set only when the field/flag being
 * changed has a module-declared default, so changing it is a genuine override
 * rather than just filling in a previously-unset choice. */
interface PendingOverride {
  entity: string
  patch: Partial<ViewFieldsConfig>
  label: string
  moduleValue: string
}

export default function ViewsSettings({
  rows: initialRows,
  canEdit,
}: {
  rows: ViewEntityRow[]
  canEdit: boolean
}) {
  const t = useT()
  const [rows, setRows] = useState(initialRows)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingOverride | null>(null)

  async function apply(entity: string, patch: Partial<ViewFieldsConfig>) {
    const row = rows.find((r) => r.entity === entity)
    if (!row) return
    const nextConfig = { ...row.config, ...patch }
    const previous = rows
    setError(null)
    setRows((rs) => rs.map((r) => (r.entity === entity ? { ...r, config: nextConfig } : r)))
    const result = await setEntityViewFields(entity, nextConfig)
    if (!result.ok) {
      setRows(previous)
      setError(result.message)
    }
  }

  /** Routes a UI-initiated change through the override warning when the
   * touched field/flag has a module default; applies immediately otherwise
   * (the pre-existing, no-module-opinion behavior). */
  function requestChange(
    row: ViewEntityRow,
    patch: Partial<ViewFieldsConfig>,
    label: string,
    moduleValue: string | undefined,
  ) {
    if (moduleValue !== undefined) {
      setPending({ entity: row.entity, patch, label, moduleValue })
    } else {
      void apply(row.entity, patch)
    }
  }

  function revert(row: ViewEntityRow) {
    const patch: Partial<ViewFieldsConfig> = {}
    if (row.defaults.kanbanStatusField !== undefined) patch.kanbanStatusField = null
    if (row.defaults.calendarDateField !== undefined) patch.calendarDateField = null
    if (row.defaults.enableGraphs !== undefined) patch.enableGraphs = null
    if (row.defaults.ganttStartField !== undefined) patch.ganttStartField = null
    if (row.defaults.ganttEndField !== undefined) patch.ganttEndField = null
    void apply(row.entity, patch)
  }

  // Below layout.mobileBreakpoint the six-column matrix cannot fit the
  // page inset, so each entity stacks vertically instead of scrolling
  // sideways. Both layouts render through the same helpers below, so the
  // pickers, toggle and save behaviour are identical either way.
  const stacked = useMediaQuery(`(max-width:${layout.mobileBreakpoint - 0.05}px)`)

  type FieldKey = 'kanbanStatusField' | 'calendarDateField' | 'ganttStartField' | 'ganttEndField'

  function picker(
    row: ViewEntityRow,
    effective: EffectiveViewFields,
    {
      id,
      key,
      label,
      fields,
      fullWidth,
      elementKey,
    }: {
      id: string
      key: FieldKey
      label: string
      fields: FieldDescriptor[]
      fullWidth: boolean
      /** React key when this picker is one of several rendered from a map. */
      elementKey?: string
    },
  ) {
    return (
      <FormControl
        key={elementKey}
        size="small"
        sx={fullWidth ? { width: '100%' } : { minWidth: 140 }}
        disabled={!canEdit || fields.length === 0}
      >
        <InputLabel id={`${id}-${row.entity}`}>{t(label)}</InputLabel>
        <Select
          labelId={`${id}-${row.entity}`}
          label={t(label)}
          value={effective[key] ?? NONE_VALUE}
          onChange={(e) => {
            const value = e.target.value === NONE_VALUE ? null : e.target.value
            requestChange(row, { [key]: value }, t(label), row.defaults[key])
          }}
        >
          <MenuItem value={NONE_VALUE}>{t('None')}</MenuItem>
          {fields.map((f) => (
            <MenuItem key={f.name} value={f.name}>
              {t(fieldLabel(f))}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
    )
  }

  function graphsToggle(row: ViewEntityRow, effective: EffectiveViewFields) {
    return (
      <FormControlLabel
        sx={{ minHeight: 44, alignItems: 'center' }}
        control={
          <Switch
            size="small"
            checked={effective.enableGraphs}
            disabled={!canEdit}
            onChange={(e) =>
              requestChange(
                row,
                { enableGraphs: e.target.checked },
                t('Enable Graphs'),
                row.defaults.enableGraphs === undefined
                  ? undefined
                  : String(row.defaults.enableGraphs),
              )
            }
          />
        }
        label={t('Enable Graphs')}
      />
    )
  }

  function revertButton(row: ViewEntityRow) {
    if (!hasAnyDefault(row.defaults) || !hasOverride(row)) return null
    return (
      <Tooltip title={t('Revert to module settings')}>
        <span>
          <IconButton
            size="small"
            aria-label={t('Revert to module settings')}
            disabled={!canEdit}
            onClick={() => revert(row)}
          >
            <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-rotate-left']} size="sm" />
          </IconButton>
        </span>
      </Tooltip>
    )
  }

  function entityHeading(row: ViewEntityRow) {
    return (
      <Stack>
        <Typography sx={{ overflowWrap: 'anywhere' }}>{row.entity}</Typography>
        {hasAnyDefault(row.defaults) ? (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: 'block', overflowWrap: 'anywhere' }}
          >
            {hasOverride(row) ? t('Overrides module settings') : t('Using module settings')}
          </Typography>
        ) : null}
      </Stack>
    )
  }

  return (
    <>
      <Stack spacing={3}>
        <Stack spacing={1}>
          <Typography variant="h4" component="h1">
            {t('Views')}
          </Typography>
          <Typography color="text.secondary">
            {t(
              "Which field powers each list's Kanban, Calendar and Gantt display modes, and whether Graph mode is on.",
            )}
          </Typography>
        </Stack>

        {rows.length === 0 ? (
          <Typography color="text.secondary">{t('No list views are registered yet.')}</Typography>
        ) : (
          stacked ? (
            <Stack spacing={3}>
              {rows.map((row) => {
                const effective = effectiveViewFields(row.defaults, row.config)
                return (
                  <Stack
                    key={row.entity}
                    spacing={2}
                    sx={{
                      pb: 3,
                      borderBottom: 1,
                      borderColor: 'divider',
                      '&:last-child': { pb: 0, borderBottom: 0 },
                    }}
                  >
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                      {entityHeading(row)}
                      {revertButton(row)}
                    </Stack>
                    {picker(row, effective, {
                      id: 'kanban',
                      key: 'kanbanStatusField',
                      label: 'Status field',
                      fields: row.kanbanFields,
                      fullWidth: true,
                    })}
                    {picker(row, effective, {
                      id: 'calendar',
                      key: 'calendarDateField',
                      label: 'Date field',
                      fields: row.dateFields,
                      fullWidth: true,
                    })}
                    {GANTT_PICKERS.map(({ key, label }) =>
                      picker(row, effective, {
                        id: key,
                        key,
                        label,
                        fields: row.dateFields,
                        fullWidth: true,
                        elementKey: key,
                      }),
                    )}
                    {graphsToggle(row, effective)}
                  </Stack>
                )
              })}
            </Stack>
          ) : (
            // Declared minWidth: the pickers' 140 px floor puts the matrix at
            // 695 px, so 720 px fits the 736 px container at 768 px and
            // wider; anything narrower scrolls inside this region only.
            <TableContainer
              sx={(theme) => ({
                overflowX: 'auto',
                maxWidth: '100%',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: '8px',
                '& .MuiTableHead-root .MuiTableCell-root': {
                  backgroundColor: theme.erp?.subtle ?? theme.palette.action.hover,
                  fontWeight: 600,
                },
              })}
            >
              <Table size="small" sx={{ minWidth: 720 }}>
                <TableHead>
                  <TableRow>
                    <TableCell />
                    <TableCell>{t('Entity')}</TableCell>
                    <TableCell>{t('Kanban status field')}</TableCell>
                    <TableCell>{t('Calendar date field')}</TableCell>
                    <TableCell>{t('Gantt')}</TableCell>
                    <TableCell>{t('Graphs')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rows.map((row) => {
                    const effective = effectiveViewFields(row.defaults, row.config)
                    return (
                      <TableRow key={row.entity}>
                        <TableCell sx={{ width: 40 }}>{revertButton(row)}</TableCell>
                        <TableCell>{entityHeading(row)}</TableCell>
                        <TableCell>
                          {picker(row, effective, {
                            id: 'kanban',
                            key: 'kanbanStatusField',
                            label: 'Status field',
                            fields: row.kanbanFields,
                            fullWidth: false,
                          })}
                        </TableCell>
                        <TableCell>
                          {picker(row, effective, {
                            id: 'calendar',
                            key: 'calendarDateField',
                            label: 'Date field',
                            fields: row.dateFields,
                            fullWidth: false,
                          })}
                        </TableCell>
                        <TableCell>
                          <Stack spacing={2}>
                            {GANTT_PICKERS.map(({ key, label }) =>
                              picker(row, effective, {
                                id: key,
                                key,
                                label,
                                fields: row.dateFields,
                                fullWidth: false,
                                elementKey: key,
                              }),
                            )}
                          </Stack>
                        </TableCell>
                        <TableCell>{graphsToggle(row, effective)}</TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          ))}

        {!canEdit && (
          <Typography variant="body2" color="text.secondary">
            {t('Changing view field configuration requires the settings:views:write permission.')}
          </Typography>
        )}
        {error && <ViewBanner status="error">{error}</ViewBanner>}
      </Stack>

      <Dialog open={pending != null} onClose={() => setPending(null)}>
        <DialogTitle>{t('Override the module default?')}</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5}>
            <Typography variant="body2">
              {t('The module sets')} <strong>{pending?.label}</strong> {t('to')}{' '}
              <strong>{pending?.moduleValue}</strong> {t('by default.')}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t(
                'Overriding it here only changes this workspace — the module keeps its own default, and you can revert to it at any time.',
              )}
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPending(null)}>{t('Cancel')}</Button>
          <Button
            variant="contained"
            onClick={() => {
              if (pending) void apply(pending.entity, pending.patch)
              setPending(null)
            }}
          >
            {t('Override anyway')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
