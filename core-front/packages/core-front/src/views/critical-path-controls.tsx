'use client'

import { useEffect, useState } from 'react'
import Chip from '@mui/material/Chip'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n'
import { useRelationOps } from './relation-ops'
import { round1, type Criticality, type CriticalPathMode, type Schedule } from './criticality'
import type { CriticalFilter } from './ui-store'

// The critical path controls shared by the Gantt and the PERT: the project's mode and
// near-critical threshold (stored on the project, so only its manager or an admin edits
// them — Go refuses anyone else) and the one-line summary of the path.

interface SettingsProps {
  /** The pinned project. */
  pin: string
  schedule: Schedule | null
  /** Called once a setting is saved: read the schedule again. */
  onSaved: () => void
  onError?: (message: string) => void
}

/** Mode select and threshold input. Disabled for a caller who can't manage the project. */
export function CriticalPathSettings({ pin, schedule, onSaved, onError }: SettingsProps) {
  const t = useT()
  const ops = useRelationOps()
  const [canManage, setCanManage] = useState(false)
  const get = ops?.get
  useEffect(() => {
    if (!get) return
    let cancelled = false
    get('project', `${pin}/can_manage`)
      .then((res) => {
        const body = ((res as { body?: unknown }).body ?? res) as { can_manage?: boolean } | null
        if (!cancelled) setCanManage(body?.can_manage === true)
      })
      .catch(() => !cancelled && setCanManage(false))
    return () => {
      cancelled = true
    }
  }, [get, pin])
  const [threshold, setThreshold] = useState('')
  const [thresholdError, setThresholdError] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setThreshold(schedule ? String(round1(schedule.threshold)) : '')
    setThresholdError(false)
  }, [schedule])

  const save = (body: Record<string, unknown>) => {
    if (!ops?.update || saving) return
    setSaving(true)
    ops.update('project', pin, body).then(
      onSaved,
      (e: unknown) => onError?.(e instanceof Error ? e.message : t('Action failed.')),
    ).finally(() => setSaving(false))
  }
  const disabled = !canManage || !ops?.update || !schedule || saving
  return (
    <>
      <Select
        size="small"
        aria-label={t('Critical path mode')}
        value={schedule?.mode ?? 'constrained'}
        disabled={disabled}
        onChange={(e) => save({ critical_path_mode: e.target.value as CriticalPathMode })}
      >
        <MenuItem value="constrained">{t('Constrained mode')}</MenuItem>
        <MenuItem value="logical">{t('Logical mode')}</MenuItem>
      </Select>
      <TextField
        size="small"
        type="number"
        label={t('Near-critical within (days)')}
        value={threshold}
        disabled={disabled}
        error={thresholdError}
        helperText={thresholdError ? t('Enter a number of 0 or more days.') : t('Leave empty to use the default.')}
        slotProps={{ htmlInput: { min: 0, step: 1 } }}
        sx={{ width: 170 }}
        onChange={(e) => setThreshold(e.target.value)}
        onBlur={() => {
          const n = Number(threshold)
          // Empty puts the default (10% of the span) back.
          if (threshold.trim() === '') {
            setThresholdError(false)
            save({ near_critical_threshold_days: null })
          } else if (Number.isFinite(n) && n >= 0 && n !== round1(schedule?.threshold ?? -1)) {
            setThresholdError(false)
            save({ near_critical_threshold_days: n })
          } else if (!(Number.isFinite(n) && n >= 0)) {
            // An invalid entry saves nothing and falls back to the stored value.
            setThresholdError(true)
            setThreshold(schedule ? String(round1(schedule.threshold)) : '')
          } else {
            setThresholdError(false)
          }
        }}
      />
    </>
  )
}

/** The task list filter: every task, critical only, or critical and near-critical. */
export function CriticalFilterSelect({ value, onChange }: { value: CriticalFilter; onChange: (v: CriticalFilter) => void }) {
  const t = useT()
  return (
    <Select size="small" aria-label={t('Show tasks')} value={value} onChange={(e) => onChange(e.target.value as CriticalFilter)}>
      <MenuItem value="all">{t('All tasks')}</MenuItem>
      <MenuItem value="critical">{t('Critical only')}</MenuItem>
      <MenuItem value="near">{t('Critical and near-critical')}</MenuItem>
    </Select>
  )
}

/** Keeps `c` under `filter`. */
export const passesFilter = (c: Criticality | undefined, filter: CriticalFilter) =>
  filter === 'all' || c === 'critical' || (filter === 'near' && c === 'near')

/** Path length (days and hours), margin before the project end, the class counts and
 * the active mode — the project's critical path at a glance. */
export function CriticalPathSummary({ schedule }: { schedule: Schedule }) {
  const t = useT()
  if (schedule.cycle) return null
  const margin = schedule.margin
  return (
    <Typography variant="caption" color="text.secondary" role="status" data-testid="critical-path-summary">
      {[
        t('Critical path: {d} d ({h} h)').replace('{d}', String(round1(schedule.pathDays))).replace('{h}', String(round1(schedule.pathHours))),
        margin == null ? t('No project end date') : margin < 0 ? t('{n} d late').replace('{n}', String(round1(-margin))) : t('Margin: {n} d').replace('{n}', String(round1(margin))),
        t('{c} critical, {n} near-critical').replace('{c}', String(schedule.criticalCount)).replace('{n}', String(schedule.nearCount)),
        schedule.mode === 'logical' ? t('Logical mode') : t('Constrained mode'),
      ].join(' · ')}
    </Typography>
  )
}

/** A task's class as a badge: text plus color, so it never relies on color alone. Nothing
 * for a normal task. */
export function CriticalityBadge({ criticality }: { criticality: Criticality | undefined }) {
  const t = useT()
  if (criticality !== 'critical' && criticality !== 'near') return null
  return (
    <Chip
      size="small"
      variant={criticality === 'critical' ? 'filled' : 'outlined'}
      color={criticality === 'critical' ? 'error' : 'warning'}
      label={criticality === 'critical' ? t('Critical') : t('Near-critical')}
      data-testid={`criticality-${criticality}`}
    />
  )
}
