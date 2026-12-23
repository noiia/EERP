'use client'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n/translate'
import { fieldLabel, type FieldDescriptor } from './descriptor'
import type { TileFilter, TileFilterOp } from './graph-tile-filter'
import { byPrefixAndName, FontAwesomeIcon } from './icons'

const OP_LABELS: Record<TileFilterOp, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is one of',
  nin: 'is none of',
}

/** The Graph tile dialog's Filters section: field, operator, value(s). A
 * selection field picks among its options; any other field takes text
 * (comma-separated for "one of"/"none of"). Rows not filled in are dropped
 * when the tile is saved (tileFilters). */
export function TileFiltersEditor({
  fields,
  filters,
  onChange,
}: {
  fields: FieldDescriptor[]
  filters: TileFilter[]
  onChange: (next: TileFilter[]) => void
}) {
  const t = useT()
  const set = (i: number, patch: Partial<TileFilter>) =>
    onChange(filters.map((f, j) => (j === i ? { ...f, ...patch } : f)))
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2">{t('Filters')}</Typography>
      {filters.map((f, i) => {
        const field = fields.find((x) => x.name === f.field)
        const multi = f.op === 'in' || f.op === 'nin'
        const options = field?.type === 'selection' ? (field.selection?.options ?? []) : null
        return (
          <Stack key={i} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <TextField select size="small" label={t('Field')} value={f.field} sx={{ flex: 1 }}
              onChange={(e) => set(i, { field: e.target.value, values: [] })}>
              {fields.map((x) => (
                <MenuItem key={x.name} value={x.name}>{t(fieldLabel(x))}</MenuItem>
              ))}
            </TextField>
            <TextField select size="small" label={t('Condition')} value={f.op} sx={{ flex: 1 }}
              onChange={(e) => set(i, { op: e.target.value as TileFilterOp })}>
              {(Object.keys(OP_LABELS) as TileFilterOp[]).map((op) => (
                <MenuItem key={op} value={op}>{t(OP_LABELS[op])}</MenuItem>
              ))}
            </TextField>
            {options ? (
              <TextField select size="small" label={t('Value')} sx={{ flex: 1 }}
                value={multi ? f.values : (f.values[0] ?? '')}
                slotProps={{ select: { multiple: multi } }}
                onChange={(e) => {
                  const v = e.target.value as unknown
                  set(i, { values: Array.isArray(v) ? (v as string[]) : [String(v)] })
                }}>
                {options.map((o) => (
                  <MenuItem key={o} value={o}>{t(field?.selection?.labels?.[o] ?? o)}</MenuItem>
                ))}
              </TextField>
            ) : (
              <TextField size="small" label={t('Value')} sx={{ flex: 1 }} value={f.values.join(',')}
                onChange={(e) => set(i, { values: e.target.value.split(',').map((v) => v.trim()) })} />
            )}
            <IconButton aria-label={t('Remove filter')} onClick={() => onChange(filters.filter((_, j) => j !== i))}>
              <FontAwesomeIcon icon={byPrefixAndName.fas['xmark']} />
            </IconButton>
          </Stack>
        )
      })}
      <Button size="small" sx={{ alignSelf: 'flex-start' }} disabled={fields.length === 0}
        onClick={() => onChange([...filters, { field: fields[0]!.name, op: 'eq', values: [] }])}>
        {t('Add filter')}
      </Button>
    </Stack>
  )
}
