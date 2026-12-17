'use client'
import { useState } from 'react'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { serializeError, toApiError, type SerializedError } from '../api/errors'
import { useT } from '../i18n/translate'
import { BannerScope, BannerSlot } from './banner'
import { ErrorAlert } from './error-alert'

// The editor of one dependency link (Gantt arrow, PERT arrow): its relation type and its lag,
// plus Delete. Creating a link stays where it was (the task form's Blocked by, drawing in PERT):
// a new link is finish-to-start with no lag, changed here afterwards.

export const RELATION_TYPES = ['fs', 'ss', 'ff', 'sf'] as const
export const RELATION_LABELS: Record<string, string> = {
  fs: 'Finish to start',
  ss: 'Start to start',
  ff: 'Finish to finish',
  sf: 'Start to finish',
}
/** The lag bound Go enforces (days, both ways). */
export const MAX_LAG_DAYS = 365

/** The short label drawn on an arrow: '' for a plain finish-to-start link, else e.g. "SS +3d". */
export function linkLabel(type: string | null | undefined, lag: number | null | undefined): string {
  const kind = type && type !== 'fs' ? type.toUpperCase() : ''
  const n = Number(lag) || 0
  const shift = n ? `${n > 0 ? '+' : ''}${n}d` : ''
  return [kind, shift].filter(Boolean).join(' ')
}

export interface DependencyValue {
  type: string
  lag: number
}

export function DependencyDialog({
  open,
  title,
  value,
  onSave,
  onDelete,
  onClose,
}: {
  open: boolean
  /** "Predecessor → Successor". */
  title: string
  value: DependencyValue
  onSave: (v: DependencyValue) => Promise<unknown>
  /** Omitted: no Delete button. */
  onDelete?: () => Promise<unknown>
  onClose: () => void
}) {
  const t = useT()
  const [type, setType] = useState(value.type || 'fs')
  const [lag, setLag] = useState(String(value.lag ?? 0))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<SerializedError | null>(null)
  const n = Number(lag)
  const lagValid = lag.trim() !== '' && Number.isInteger(n) && Math.abs(n) <= MAX_LAG_DAYS
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    fn().then(
      () => onClose(),
      (e: unknown) => {
        setBusy(false)
        setError(serializeError(toApiError(e)))
      },
    )
  }
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} aria-labelledby="dependency-dialog-title" maxWidth="xs" fullWidth>
      <DialogTitle id="dependency-dialog-title">{t('Dependency')}</DialogTitle>
      <BannerScope>
        <BannerSlot />
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {title}
          </Typography>
          <Stack spacing={2}>
            <TextField select label={t('Relation type')} value={type} onChange={(e) => setType(e.target.value)} size="small">
              {RELATION_TYPES.map((r) => (
                <MenuItem key={r} value={r}>
                  {t(RELATION_LABELS[r])}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label={t('Lag (days)')}
              type="number"
              size="small"
              value={lag}
              onChange={(e) => setLag(e.target.value)}
              error={!lagValid}
              helperText={lagValid ? t('Negative for a lead') : t('A whole number from -365 to 365')}
              slotProps={{ htmlInput: { step: 1, min: -MAX_LAG_DAYS, max: MAX_LAG_DAYS } }}
            />
          </Stack>
          <ErrorAlert error={error} />
        </DialogContent>
      </BannerScope>
      <DialogActions>
        {onDelete ? (
          <Button color="error" disabled={busy} onClick={() => run(onDelete)} sx={{ mr: 'auto' }}>
            {t('Delete')}
          </Button>
        ) : null}
        <Button disabled={busy} onClick={onClose}>
          {t('Cancel')}
        </Button>
        <Button variant="contained" disabled={busy || !lagValid} onClick={() => run(() => onSave({ type, lag: n }))}>
          {t('Save')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
