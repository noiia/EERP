'use client'
import { useRef, useState } from 'react'
import Button from '@mui/material/Button'
import FormControlLabel from '@mui/material/FormControlLabel'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import { useT, ViewBanner } from '@eerp/core-front'
import { saveRouting, type Routing } from '@/lib/website-settings'

// Same bare-host shape Go accepts (routing.go): labels of letters, digits and
// hyphens, no scheme, port or path, so a typo is caught here before it can
// lock the admin out of the ERP.
const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i

type HostError = 'required' | 'shape' | 'same'

export default function RoutingForm({ initial }: { initial: Routing }) {
  const t = useT()
  const [r, setR] = useState(initial)
  const [errors, setErrors] = useState<Partial<Record<'site_host' | 'erp_host', HostError>>>({})
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const siteHostRef = useRef<HTMLInputElement>(null)
  const erpHostRef = useRef<HTMLInputElement>(null)

  function hostError(value: string, other?: string): HostError | undefined {
    const trimmed = value.trim()
    if (trimmed === '') return 'required'
    if (!HOST_PATTERN.test(trimmed)) return 'shape'
    // The duplicate is reported once, on the second field.
    if (other !== undefined && other.trim() !== '' && trimmed.toLowerCase() === other.trim().toLowerCase()) return 'same'
    return undefined
  }

  async function save() {
    if (r.mode === 'host') {
      const next = {
        site_host: hostError(r.site_host),
        erp_host: hostError(r.erp_host, r.site_host),
      }
      setErrors(next)
      if (next.site_host) { siteHostRef.current?.focus(); return }
      if (next.erp_host) { erpHostRef.current?.focus(); return }
    } else {
      setErrors({})
    }
    setSaving(true)
    try {
      const res = await saveRouting(r)
      setMsg(res.ok ? { ok: true, text: t('Saved.') } : { ok: false, text: res.message || t('Could not save.') })
    } finally {
      setSaving(false)
    }
  }

  const hostField = (key: 'site_host' | 'erp_host', label: string, placeholder: string, ref: typeof siteHostRef) => (
    <TextField
      inputRef={ref}
      label={t(label)}
      placeholder={placeholder}
      value={r[key]}
      disabled={saving}
      error={!!errors[key]}
      helperText={
        errors[key] === 'required'
          ? t('Enter a host name.')
          : errors[key] === 'shape'
            ? t('Enter a bare host name, such as www.example.com.')
            : errors[key] === 'same'
              ? t('The website and ERP hosts must differ.')
              : undefined
      }
      onChange={(e) => { setR({ ...r, [key]: e.target.value }); setErrors((v) => ({ ...v, [key]: undefined })) }}
    />
  )

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <RadioGroup value={r.mode} onChange={(e) => { setR({ ...r, mode: e.target.value as Routing['mode'] }); setErrors({}) }}>
        <FormControlLabel value="path" control={<Radio />} label={t('Path — the website lives under the ERP address')} />
        <FormControlLabel value="host" control={<Radio />} label={t('Host — the website has its own domain')} />
      </RadioGroup>
      {r.mode === 'host' && (
        <>
          {hostField('site_host', 'Website host', 'www.example.com', siteHostRef)}
          {hostField('erp_host', 'ERP host', 'erp.example.com', erpHostRef)}
          <ViewBanner status="warning">
            {t(
              'To avoid locking yourself out, save this from the ERP address you are entering, e.g. https://erp.example.com/app/settings/website/routing. To recover, set the environment variable EERP_SITE_ROUTING=path.',
            )}
          </ViewBanner>
        </>
      )}
      <Button variant="contained" disabled={saving} onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>
        {t('Save')}
      </Button>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
    </Stack>
  )
}
