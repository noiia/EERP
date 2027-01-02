'use client'
import { useRef, useState } from 'react'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner, type PasswordPolicy } from '@eerp/core-front'
import { savePasswordPolicy } from '@/lib/auth-settings'

const KINDS = [
  ['require_upper', 'An uppercase letter'],
  ['require_lower', 'A lowercase letter'],
  ['require_digit', 'A digit'],
  ['require_special', 'A special character'],
] as const

/** The workspace password policy (#114): checked whenever a local password is set. */
export default function PasswordPolicyForm({ initial }: { initial: PasswordPolicy }) {
  const t = useT()
  const [p, setP] = useState(initial)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const minLengthRef = useRef<HTMLInputElement>(null)

  async function save() {
    const res = await savePasswordPolicy(p)
    setMsg(
      res.ok
        ? { ok: true, text: t('Saved.') }
        : { ok: false, text: res.message || t('Could not save.') },
    )
    // A rejected policy leaves the user at the first fixable field (the
    // minimum length), not at the Save button (DESIGN.md Forms and validation).
    if (!res.ok) minLengthRef.current?.focus()
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: 720, width: '100%' }}>
      <Typography variant="h6">{t('Password policy')}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: '70ch', overflowWrap: 'anywhere' }}>
        {t(
          'Applies when a password is set (new accounts, password changes); existing passwords keep working.',
        )}
      </Typography>
      <TextField
        inputRef={minLengthRef}
        id="password-policy-min"
        label={t('Minimum length')}
        type="number"
        slotProps={{ htmlInput: { min: 8, max: 72 } }}
        value={p.min_length}
        onChange={(e) => setP({ ...p, min_length: Number(e.target.value) })}
        sx={{ maxWidth: 200 }}
      />
      <Stack>
        {KINDS.map(([key, label]) => (
          <FormControlLabel
            key={key}
            control={
              <Checkbox
                checked={p[key]}
                onChange={(e) => setP({ ...p, [key]: e.target.checked })}
              />
            }
            label={t(label)}
          />
        ))}
      </Stack>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
      <Button variant="contained" onClick={save} sx={{ alignSelf: 'flex-start' }}>
        {t('Save password policy')}
      </Button>
    </Stack>
  )
}
