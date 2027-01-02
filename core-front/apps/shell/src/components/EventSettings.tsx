'use client'
import { useState } from 'react'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { erpPath, IntentLink, useT, ViewBanner } from '@eerp/core-front'
import Link from '@mui/material/Link'
import { saveEventSettings, type EventSettings as Settings } from '@/lib/event-settings'

const REMINDER_RANGE = { min: 0, max: 720 } as const
const CLAIM_RANGE = { min: 1, max: 168 } as const

/** Whole hours within the range the backend accepts; blank is not zero. */
function parseHours(raw: string, range: { min: number; max: number }): number | null {
  if (raw.trim() === '') return null
  const value = Number(raw)
  return Number.isInteger(value) && value >= range.min && value <= range.max ? value : null
}

/** Settings → Apps → Events: the workspace's booking reminder delay. */
export default function EventSettings({ initial, canEdit }: { initial: Settings; canEdit: boolean }) {
  const t = useT()
  const [hours, setHours] = useState(String(initial.reminder_hours))
  const [claimHours, setClaimHours] = useState(String(initial.waitlist_claim_hours))
  const [errors, setErrors] = useState({ reminder: false, claim: false })
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function save() {
    const reminder = parseHours(hours, REMINDER_RANGE)
    const claim = parseHours(claimHours, CLAIM_RANGE)
    setErrors({ reminder: reminder === null, claim: claim === null })
    if (reminder === null || claim === null) return
    setSaving(true)
    const res = await saveEventSettings({ reminder_hours: reminder, waitlist_claim_hours: claim })
    setSaving(false)
    setMsg(res.ok ? { ok: true, text: t('Saved.') } : { ok: false, text: res.message || t('Could not save.') })
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: 560 }}>
      <Typography variant="h6" component="h2">{t('Reminders')}</Typography>
      <TextField id="event-reminder-hours" type="number" inputMode="numeric"
        label={t('Send the reminder email this many hours before the start (0 = no reminders)')}
        value={hours} disabled={!canEdit || saving}
        error={errors.reminder}
        helperText={errors.reminder
          ? t('Enter a whole number from 0 to 720 hours.')
          : t('0 – 720 hours')}
        slotProps={{ htmlInput: { min: REMINDER_RANGE.min, max: REMINDER_RANGE.max } }}
        onChange={(e) => { setHours(e.target.value); setErrors((v) => ({ ...v, reminder: false })) }} />
      <Typography variant="body2" color="text.secondary">
        {t('Bookings made less than that before the start get no reminder: their confirmation is recent enough.')}{' '}
        <Link component={IntentLink} href={erpPath('/settings/email-templates')}>{t('Edit the email texts')}</Link>
      </Typography>
      <Typography variant="h6" component="h2">{t('Waiting list')}</Typography>
      <TextField id="event-claim-hours" type="number" inputMode="numeric"
        label={t('Hours a freed seat stays reserved for the next person on the waiting list')}
        value={claimHours} disabled={!canEdit || saving}
        error={errors.claim}
        helperText={errors.claim
          ? t('Enter a whole number from 1 to 168 hours.')
          : t('1 – 168 hours')}
        slotProps={{ htmlInput: { min: CLAIM_RANGE.min, max: CLAIM_RANGE.max } }}
        onChange={(e) => { setClaimHours(e.target.value); setErrors((v) => ({ ...v, claim: false })) }} />
      {canEdit && <Button variant="contained" disabled={saving} onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>{t('Save')}</Button>}
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
    </Stack>
  )
}
