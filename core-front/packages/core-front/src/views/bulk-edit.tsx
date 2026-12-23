'use client'
import { useMemo, useState } from 'react'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import IconButton from '@mui/material/IconButton'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n/translate'
import { BannerScope, BannerSlot, ViewBanner } from './banner'
import { fieldLabel, isVirtualRelation, type FieldDescriptor, type ViewDescriptor } from './descriptor'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { trackSave } from './save-feedback'
import { fieldWidget } from './widgets'

// The list's bulk editor: the rows ticked in a list, one editable field, then
// either one value for all of them or — for a number — one value per row. A
// number's −/+ steps by 1; in "one value" mode with no value typed they shift
// every row's own value instead, keeping the gaps between them (re-ranking
// several taxes at once). Saved with one update per row through the generic
// API, so permissions, validation and MCP stay what a form edit gets — not
// atomic: the rows Go refused are listed and the others stay saved.

type Row = Record<string, unknown> & { id: string }

/** Whether a field can be bulk-edited: a plain, writable column of the record. */
export function isBulkEditable(field: FieldDescriptor): boolean {
  if (field.readOnly || field.compute || field.store === false || field.invisible) return false
  if (isVirtualRelation(field)) return false
  if (['address', 'geo', 'distance', 'totals'].includes(field.type)) return false
  // Picture/signature/file flags are owned by their upload service.
  if (field.type === 'boolean' && ['picture', 'signature', 'file'].includes(field.widget ?? '')) return false
  return true
}

/** Each row's new value, or undefined where it doesn't change. */
export function bulkValues(
  rows: Row[],
  field: string,
  mode: 'same' | 'each',
  value: unknown,
  shift: number,
  each: Record<string, unknown>,
): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const row of rows) {
    let next: unknown
    if (mode === 'each') next = each[row.id]
    else if (value !== undefined && value !== '') next = value
    else if (shift !== 0) next = (Number(row[field]) || 0) + shift
    else continue
    if (next !== row[field]) out.set(row.id, next)
  }
  return out
}

function rowLabel(descriptor: ViewDescriptor, row: Row): string {
  const titleField = descriptor.fields.find((f) => f.type === 'text' && f.widget !== 'long')
  const label = titleField ? row[titleField.name] : undefined
  return label != null && label !== '' ? String(label) : row.id
}

export interface BulkEditDialogProps {
  descriptor: ViewDescriptor
  rows: Row[]
  update: (id: string, patch: Record<string, unknown>) => Promise<Row>
  onClose: () => void
  /** The rows Go saved, as it answered them. */
  onSaved: (saved: Row[]) => void
}

export function BulkEditDialog({ descriptor, rows, update, onClose, onSaved }: BulkEditDialogProps) {
  const t = useT()
  const fields = useMemo(() => descriptor.fields.filter(isBulkEditable), [descriptor.fields])
  const [fieldName, setFieldName] = useState(fields[0]?.name ?? '')
  const field = fields.find((f) => f.name === fieldName)
  const isNumber = field?.type === 'number'
  const [mode, setMode] = useState<'same' | 'each'>('same')
  const [value, setValue] = useState<unknown>(undefined)
  const [shift, setShift] = useState(0)
  const [each, setEach] = useState<Record<string, unknown>>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string[]>([])

  const pickField = (name: string) => {
    setFieldName(name)
    setMode('same')
    setValue(undefined)
    setShift(0)
    setEach(Object.fromEntries(rows.map((r) => [r.id, r[name]])))
    setFailed([])
  }
  // Seeded lazily so the per-row values start from the rows' own.
  const eachValues = Object.keys(each).length > 0 ? each : Object.fromEntries(rows.map((r) => [r.id, r[fieldName]]))
  const step = (delta: number) => {
    if (value !== undefined && value !== '') setValue((Number(value) || 0) + delta)
    else setShift((s) => s + delta)
  }
  const changes = field ? bulkValues(rows, field.name, mode, value, shift, eachValues) : new Map<string, unknown>()

  const save = async () => {
    if (!field) return
    setBusy(true)
    setFailed([])
    const ids = [...changes.keys()]
    const results = await trackSave(() =>
      Promise.allSettled(ids.map((id) => update(id, { [field.name]: changes.get(id) }))),
    )
    setBusy(false)
    const saved = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    const refused = ids.filter((_, i) => results[i].status === 'rejected')
    onSaved(saved)
    if (refused.length === 0) onClose()
    else setFailed(refused.map((id) => rowLabel(descriptor, rows.find((r) => r.id === id)!)))
  }

  const Widget = field ? fieldWidget(field) : null
  const stepper = (onStep: (d: number) => void, label: string) => (
    <>
      <IconButton aria-label={`${t('Decrease')} ${label}`} onClick={() => onStep(-1)} size="small">
        <FontAwesomeIcon icon={byPrefixAndName.fas['minus']} />
      </IconButton>
      <IconButton aria-label={`${t('Increase')} ${label}`} onClick={() => onStep(1)} size="small">
        <FontAwesomeIcon icon={byPrefixAndName.fas['plus']} />
      </IconButton>
    </>
  )

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <BannerScope>
        <DialogTitle>{`${t('Edit')} ${rows.length} ${t('records')}`}</DialogTitle>
        <BannerSlot />
        <ViewBanner status="error" open={failed.length > 0}>
          {`${t('Not saved')}: ${failed.join(', ')}`}
        </ViewBanner>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField select label={t('Field')} value={fieldName} onChange={(e) => pickField(e.target.value)}>
              {fields.map((f) => (
                <MenuItem key={f.name} value={f.name}>
                  {t(fieldLabel(f))}
                </MenuItem>
              ))}
            </TextField>
            {isNumber && (
              <ToggleButtonGroup exclusive size="small" value={mode} onChange={(_e, m) => m && setMode(m)}>
                <ToggleButton value="same">{t('One value for all')}</ToggleButton>
                <ToggleButton value="each">{t('One value per record')}</ToggleButton>
              </ToggleButtonGroup>
            )}
            {field && Widget && mode === 'same' && (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Widget field={field} value={value ?? (isNumber ? '' : undefined)} onChange={setValue} entity={descriptor.entity} />
                {isNumber && stepper(step, t(fieldLabel(field)))}
              </Stack>
            )}
            {isNumber && mode === 'same' && shift !== 0 && (value === undefined || value === '') && (
              <Typography variant="body2" color="text.secondary">
                {`${t('Each value shifted by')} ${shift > 0 ? '+' : ''}${shift}`}
              </Typography>
            )}
            {field && Widget && mode === 'each' &&
              rows.map((row) => (
                <Stack key={row.id} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Typography sx={{ flex: 1, minWidth: 0 }} noWrap>
                    {rowLabel(descriptor, row)}
                  </Typography>
                  <Widget
                    field={field}
                    value={eachValues[row.id]}
                    onChange={(v) => setEach({ ...eachValues, [row.id]: v })}
                    entity={descriptor.entity}
                  />
                  {stepper(
                    (d) => setEach({ ...eachValues, [row.id]: (Number(eachValues[row.id]) || 0) + d }),
                    rowLabel(descriptor, row),
                  )}
                </Stack>
              ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="contained" disabled={busy || changes.size === 0} onClick={() => void save()}>
            {t('Save')}
          </Button>
        </DialogActions>
      </BannerScope>
    </Dialog>
  )
}
