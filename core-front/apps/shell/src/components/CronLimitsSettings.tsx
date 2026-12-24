'use client'
import { useEffect, useState } from 'react'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner } from '@eerp/core-front'
import { getCronLimits, saveCronLimits, type CronLimits } from '@/lib/cron-settings'

const FIELDS: { key: keyof CronLimits; label: string; min: number; max: number }[] = [
  { key: 'memory_mb', label: 'Memory per run (MB)', min: 16, max: 512 },
  { key: 'timeout_seconds', label: 'Time per run (seconds)', min: 5, max: 900 },
  { key: 'max_api_calls', label: 'API calls per run', min: 1, max: 100000 },
]

/** Settings → Developer → Crons: the per-run limits of code crons. Hidden without read access. */
export default function CronLimitsSettings() {
  const t = useT()
  const [values, setValues] = useState<Record<keyof CronLimits, string> | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    void getCronLimits().then((l) => {
      if (l) setValues({ memory_mb: String(l.memory_mb), timeout_seconds: String(l.timeout_seconds), max_api_calls: String(l.max_api_calls) })
    })
  }, [])
  if (!values) return null

  async function save() {
    const res = await saveCronLimits({
      memory_mb: Number(values!.memory_mb),
      timeout_seconds: Number(values!.timeout_seconds),
      max_api_calls: Number(values!.max_api_calls),
    })
    setMsg(res.ok ? { ok: true, text: t('Saved.') } : { ok: false, text: res.message || t('Could not save.') })
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: 560 }}>
      <Typography variant="subtitle2" component="h3">{t('Code cron limits')}</Typography>
      <Typography variant="body2" color="text.secondary">
        {t('A code cron that goes past one of these limits is stopped and its run marked failed.')}
      </Typography>
      {FIELDS.map((f) => (
        <TextField key={f.key} id={`cron-${f.key}`} type="number" label={t(f.label)} value={values[f.key]}
          slotProps={{ htmlInput: { min: f.min, max: f.max } }}
          helperText={`${f.min} – ${f.max}`}
          onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
      ))}
      <Button variant="contained" onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>{t('Save')}</Button>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
    </Stack>
  )
}
