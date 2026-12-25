'use client'
import { useEffect, useState } from 'react'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner } from '@eerp/core-front'
import { getCronLimits, saveCronLimits, type CronLimits } from '@/lib/cron-settings'

const FIELDS: { key: keyof CronLimits; label: string; min: number; max: number; unit: string }[] = [
  { key: 'memory_mb', label: 'Memory per run (MB)', min: 16, max: 512, unit: 'MB' },
  { key: 'timeout_seconds', label: 'Time per run (seconds)', min: 5, max: 900, unit: 'seconds' },
  { key: 'max_api_calls', label: 'API calls per run', min: 1, max: 100000, unit: 'calls' },
]

/** Whole value within the range the backend accepts; blank is not zero. */
function parseLimit(raw: string, field: (typeof FIELDS)[number]): number | null {
  if (raw.trim() === '') return null
  const value = Number(raw)
  return Number.isInteger(value) && value >= field.min && value <= field.max ? value : null
}

/** Settings → Developer → Crons: the per-run limits of code crons. Hidden without read access. */
export default function CronLimitsSettings() {
  const t = useT()
  const [values, setValues] = useState<Record<keyof CronLimits, string> | null>(null)
  const [errors, setErrors] = useState<Partial<Record<keyof CronLimits, boolean>>>({})
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    void getCronLimits().then((l) => {
      if (l) setValues({ memory_mb: String(l.memory_mb), timeout_seconds: String(l.timeout_seconds), max_api_calls: String(l.max_api_calls) })
    })
  }, [])
  if (!values) return null

  async function save() {
    const parsed = Object.fromEntries(
      FIELDS.map((f) => [f.key, parseLimit(values![f.key], f)]),
    ) as Record<keyof CronLimits, number | null>
    setErrors(Object.fromEntries(FIELDS.map((f) => [f.key, parsed[f.key] === null])) as Partial<Record<keyof CronLimits, boolean>>)
    if (FIELDS.some((f) => parsed[f.key] === null)) return
    setSaving(true)
    const res = await saveCronLimits({
      memory_mb: parsed.memory_mb as number,
      timeout_seconds: parsed.timeout_seconds as number,
      max_api_calls: parsed.max_api_calls as number,
    })
    setSaving(false)
    setMsg(res.ok ? { ok: true, text: t('Saved.') } : { ok: false, text: res.message || t('Could not save.') })
  }

  return (
    <Stack spacing={2.5} sx={{ maxWidth: 560 }}>
      <Typography variant="subtitle2" component="h3">{t('Code cron limits')}</Typography>
      <Typography variant="body2" color="text.secondary">
        {t('A code cron that goes past one of these limits is stopped and its run marked failed.')}
      </Typography>
      {FIELDS.map((f) => (
        <TextField key={f.key} id={`cron-${f.key}`} type="number" inputMode="numeric" label={t(f.label)} value={values[f.key]}
          disabled={saving}
          error={!!errors[f.key]}
          helperText={errors[f.key]
            ? t('Enter a whole number from {min} to {max} {unit}.').replace('{min}', String(f.min)).replace('{max}', String(f.max)).replace('{unit}', f.unit)
            : t('{min} – {max} {unit}').replace('{min}', String(f.min)).replace('{max}', String(f.max)).replace('{unit}', f.unit)}
          slotProps={{ htmlInput: { min: f.min, max: f.max } }}
          onChange={(e) => { setValues({ ...values, [f.key]: e.target.value }); setErrors((v) => ({ ...v, [f.key]: false })) }} />
      ))}
      <Button variant="contained" disabled={saving} onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>{t('Save')}</Button>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
    </Stack>
  )
}
