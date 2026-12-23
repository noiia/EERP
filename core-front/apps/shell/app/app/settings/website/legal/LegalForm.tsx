'use client'
import { useRef, useState } from 'react'
import Button from '@mui/material/Button'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner } from '@eerp/core-front'
import { saveLegal, type LegalNotice } from '@/lib/website-settings'

type Field = { key: keyof LegalNotice; label: string; multiline?: boolean; type?: string }

const PUBLISHER: Field[] = [
  { key: 'company_name', label: 'Company name' },
  { key: 'legal_form', label: 'Legal form' },
  { key: 'share_capital', label: 'Share capital' },
  { key: 'address', label: 'Registered office', multiline: true },
  { key: 'registration', label: 'Registration (SIRET / RCS)' },
  { key: 'vat_number', label: 'VAT number' },
  { key: 'publication_director', label: 'Publication director' },
  { key: 'contact_email', label: 'Email', type: 'email' },
  { key: 'contact_phone', label: 'Phone', type: 'tel' },
]
const HOSTING: Field[] = [
  { key: 'host_name', label: 'Host' },
  { key: 'host_address', label: 'Address', multiline: true },
  { key: 'host_phone', label: 'Phone', type: 'tel' },
]

// Go caps every short field at 500 characters and the free text at 20000.
const MAX_FIELD = 500
const MAX_LONG_FIELD = 20000
const EMAIL = /^[^@\s]+@[^@\s]+$/

// Settings → Website → Legal notice: shown on the site at /legal-notice (footer
// link) and in the ERP at /app/legal-notice. Leaving every field empty hides it.
export default function LegalForm({ initial }: { initial: LegalNotice }) {
  const t = useT()
  const [l, setL] = useState(initial)
  const [errors, setErrors] = useState<Partial<Record<keyof LegalNotice, 'length' | 'email'>>>({})
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const refs = useRef<Partial<Record<keyof LegalNotice, HTMLInputElement | null>>>({})

  async function save() {
    const next: typeof errors = {}
    for (const f of [...PUBLISHER, ...HOSTING]) {
      const value = l[f.key].trim()
      // [...value] counts code points, matching Go's utf8.RuneCountInString.
      if ([...value].length > MAX_FIELD) next[f.key] = 'length'
      else if (f.key === 'contact_email' && value !== '' && !EMAIL.test(value)) next[f.key] = 'email'
    }
    if ([...l.extra_text.trim()].length > MAX_LONG_FIELD) next.extra_text = 'length'
    setErrors(next)
    const first = ([...PUBLISHER, ...HOSTING].map((f) => f.key) as (keyof LegalNotice)[]).find((k) => next[k]) ?? (next.extra_text ? 'extra_text' : undefined)
    if (first) { refs.current[first]?.focus(); return }
    setSaving(true)
    try {
      const res = await saveLegal(l)
      setMsg(
        res.ok
          ? { ok: true, text: t('Saved.') }
          : { ok: false, text: res.message || t('Could not save.') },
      )
    } finally {
      setSaving(false)
    }
  }

  const helper = (f: Field) => {
    if (errors[f.key] === 'email') return t('Enter a valid email address.')
    if (errors[f.key] === 'length') return t('Keep this field to {max} characters.').replace('{max}', String(MAX_FIELD))
    return undefined
  }

  const fields = (list: Field[]) =>
    list.map((f) => (
      <TextField
        key={f.key}
        inputRef={(el: HTMLInputElement | null) => { refs.current[f.key] = el }}
        label={t(f.label)}
        type={f.type}
        multiline={f.multiline}
        minRows={f.multiline ? 2 : undefined}
        value={l[f.key]}
        disabled={saving}
        error={!!errors[f.key]}
        helperText={helper(f)}
        onChange={(e) => { setL({ ...l, [f.key]: e.target.value }); setErrors((v) => ({ ...v, [f.key]: undefined })) }}
      />
    ))

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <Typography variant="h6" component="h2">
        {t('Publisher')}
      </Typography>
      {fields(PUBLISHER)}
      <Typography variant="h6" component="h2">
        {t('Hosting')}
      </Typography>
      {fields(HOSTING)}
      <TextField
        inputRef={(el: HTMLInputElement | null) => { refs.current.extra_text = el }}
        label={t('Additional text (privacy, cookies, credits…)')}
        multiline
        minRows={6}
        value={l.extra_text}
        disabled={saving}
        error={!!errors.extra_text}
        helperText={errors.extra_text ? t('Keep the free text to {max} characters.').replace('{max}', String(MAX_LONG_FIELD)) : undefined}
        onChange={(e) => { setL({ ...l, extra_text: e.target.value }); setErrors((v) => ({ ...v, extra_text: undefined })) }}
      />
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Button variant="contained" disabled={saving} onClick={() => void save()}>
          {t('Save')}
        </Button>
        <Link href="/legal-notice" target="_blank" rel="noopener">
          {t('View on the website')}
        </Link>
      </Stack>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
    </Stack>
  )
}
