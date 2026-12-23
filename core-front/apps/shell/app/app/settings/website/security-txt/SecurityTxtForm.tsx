'use client'
import { useEffect, useRef, useState } from 'react'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner } from '@eerp/core-front'
import { previewSiteFile, saveSecurityTxt, type SecurityTxt } from '@/lib/website-settings'

// RFC 3339 <-> the datetime-local input (local time, no zone).
const toLocal = (iso: string) => {
  const d = new Date(iso)
  if (!iso || isNaN(d.getTime())) return ''
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
const fromLocal = (v: string) => (v ? new Date(v).toISOString().replace(/\.\d{3}Z$/, 'Z') : '')

const LANGS_PATTERN = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*(, ?[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*)*$/

function isContact(value: string): boolean {
  if (value.startsWith('https://')) return value.length > 'https://'.length && !/[\s\r\n]/.test(value)
  if (value.startsWith('mailto:')) {
    const rest = value.slice('mailto:'.length)
    // Go only runs mail.ParseAddress here, which accepts dotless domains.
    return !/[\s\r\n]/.test(rest) && /^[^@\s]+@[^@\s]+$/.test(rest)
  }
  if (value.startsWith('tel:')) return value.length > 'tel:'.length && !/[\s\r\n]/.test(value)
  return false
}

function isHttpsURL(value: string): boolean {
  return value.startsWith('https://') && value.length > 'https://'.length && !/[\s\r\n]/.test(value)
}

/** In the future and at most a year ahead, as Go requires (AddDate(1, 0, 1)). */
function expiryError(rawLocal: string): boolean {
  if (rawLocal === '') return true
  const when = new Date(rawLocal)
  if (isNaN(when.getTime())) return true
  const limit = new Date()
  limit.setFullYear(limit.getFullYear() + 1)
  limit.setDate(limit.getDate() + 1)
  return !(when > new Date() && when <= limit)
}

// Settings → Website → security.txt: RFC 9116, served at /.well-known/security.txt
// and /security.txt. No contact = not served; past its expiry Go stops serving it.
export default function SecurityTxtForm({ initial }: { initial: SecurityTxt }) {
  const t = useT()
  const [s, setS] = useState(initial)
  const [errors, setErrors] = useState<Partial<Record<'contacts' | 'expires' | 'policy' | 'acknowledgments' | 'encryption' | 'preferred_languages', boolean>>>({})
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [preview, setPreview] = useState('')
  const contactsRef = useRef<HTMLInputElement>(null)
  const expiresRef = useRef<HTMLInputElement>(null)
  const urlRefs = {
    policy: useRef<HTMLInputElement>(null),
    acknowledgments: useRef<HTMLInputElement>(null),
    encryption: useRef<HTMLInputElement>(null),
  }
  const languagesRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void previewSiteFile('security.txt').then(setPreview)
  }, [])

  async function save() {
    const contacts = s.contacts.map((c) => c.trim()).filter(Boolean)
    // Go stops validating once there is no contact: the file is simply not
    // served, so an unchecked URL or expiry must still be savable.
    const next: typeof errors = {}
    if (contacts.length > 0) {
      if (contacts.some((c) => !isContact(c))) next.contacts = true
      if (expiryError(toLocal(s.expires))) next.expires = true
      for (const key of ['policy', 'acknowledgments', 'encryption'] as const) {
        if (s[key].trim() !== '' && !isHttpsURL(s[key].trim())) next[key] = true
      }
      if (s.preferred_languages.trim() !== '' && !LANGS_PATTERN.test(s.preferred_languages.trim())) {
        next.preferred_languages = true
      }
    }
    setErrors(next)
    const first = (['contacts', 'expires', 'policy', 'acknowledgments', 'encryption', 'preferred_languages'] as const).find((k) => next[k])
    if (first) {
      const refs = { contacts: contactsRef, expires: expiresRef, policy: urlRefs.policy, acknowledgments: urlRefs.acknowledgments, encryption: urlRefs.encryption, preferred_languages: languagesRef }
      refs[first].current?.focus()
      return
    }
    setSaving(true)
    try {
      const res = await saveSecurityTxt(s)
      setMsg(
        res.ok
          ? { ok: true, text: t('Saved.') }
          : { ok: false, text: res.message || t('Could not save.') },
      )
      if (res.ok) setPreview(await previewSiteFile('security.txt'))
    } finally {
      setSaving(false)
    }
  }

  const clear = (key: keyof typeof errors) => setErrors((v) => ({ ...v, [key]: undefined }))

  const text = (
    key: Exclude<keyof SecurityTxt, 'contacts' | 'expires'>,
    label: string,
    placeholder: string,
  ) => (
    <TextField
      inputRef={key === 'preferred_languages' ? languagesRef : urlRefs[key as keyof typeof urlRefs]}
      label={t(label)}
      placeholder={placeholder}
      value={s[key]}
      disabled={saving}
      error={!!errors[key]}
      helperText={
        errors[key]
          ? key === 'preferred_languages'
            ? t('Enter a comma-separated list of language tags, such as en, fr.')
            : t('Enter an https:// URL.')
          : undefined
      }
      onChange={(e) => { setS({ ...s, [key]: e.target.value }); clear(key) }}
    />
  )

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <TextField
        inputRef={contactsRef}
        label={t('Contacts (one per line)')}
        placeholder={'mailto:security@example.com\nhttps://example.com/security'}
        multiline
        minRows={2}
        value={s.contacts.join('\n')}
        disabled={saving}
        error={!!errors.contacts}
        onChange={(e) => { setS({ ...s, contacts: e.target.value.split('\n') }); clear('contacts') }}
        helperText={errors.contacts
          ? t('Each contact must be a mailto:, tel: or https:// address.')
          : t('mailto:, tel: or https:// addresses. Leave empty to stop serving the file.')}
      />
      <TextField
        inputRef={expiresRef}
        label={t('Expires')}
        type="datetime-local"
        value={toLocal(s.expires)}
        disabled={saving}
        error={!!errors.expires}
        onChange={(e) => { setS({ ...s, expires: fromLocal(e.target.value) }); clear('expires') }}
        helperText={errors.expires
          ? t('Choose an expiry date in the future, at most a year away.')
          : t('At most a year away. Renew it before then, or the file stops being served.')}
        slotProps={{ inputLabel: { shrink: true } }}
      />
      {text('policy', 'Policy URL', 'https://example.com/security-policy')}
      {text('acknowledgments', 'Acknowledgments URL', 'https://example.com/hall-of-fame')}
      {text('encryption', 'Encryption key URL', 'https://example.com/pgp-key.txt')}
      {text('preferred_languages', 'Preferred languages', 'en, fr')}
      <Button variant="contained" disabled={saving} onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>
        {t('Save')}
      </Button>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
      <Typography variant="subtitle2">{t('Served file')}</Typography>
      <Typography
        component="pre"
        variant="body2"
        sx={{ m: 0, p: 2, bgcolor: 'action.hover', borderRadius: 1, overflowX: 'auto' }}
      >
        {preview || t('Not served.')}
      </Typography>
    </Stack>
  )
}
