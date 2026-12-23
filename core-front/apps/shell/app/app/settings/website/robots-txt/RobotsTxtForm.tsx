'use client'
import { useEffect, useRef, useState } from 'react'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner } from '@eerp/core-front'
import { previewSiteFile, saveRobotsExtra } from '@/lib/website-settings'

// Settings → Website → robots.txt: the ERP, API and visitor pages are always
// disallowed (and the whole ERP host in host routing mode); these lines are added after.
// Go caps the extra lines at 20000 characters.
const MAX_EXTRA = 20000

export default function RobotsTxtForm({ initial }: { initial: string }) {
  const t = useT()
  const [extra, setExtra] = useState(initial)
  const [tooLong, setTooLong] = useState(false)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [preview, setPreview] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void previewSiteFile('robots.txt').then(setPreview)
  }, [])

  async function save() {
    // [...value] counts code points, matching Go's utf8.RuneCountInString.
    if ([...extra.trim()].length > MAX_EXTRA) {
      setTooLong(true)
      inputRef.current?.focus()
      return
    }
    setSaving(true)
    try {
      const res = await saveRobotsExtra(extra)
      setMsg(
        res.ok
          ? { ok: true, text: t('Saved.') }
          : { ok: false, text: res.message || t('Could not save.') },
      )
      if (res.ok) setPreview(await previewSiteFile('robots.txt'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <TextField
        inputRef={inputRef}
        label={t('Additional rules')}
        placeholder={'Disallow: /drafts\nSitemap: https://www.example.com/sitemap.xml'}
        multiline
        minRows={4}
        value={extra}
        disabled={saving}
        error={tooLong}
        onChange={(e) => { setExtra(e.target.value); setTooLong(false) }}
        helperText={tooLong
          ? t('Keep the extra lines to {max} characters.').replace('{max}', String(MAX_EXTRA))
          : t(
            'Appended after the built-in rules, which keep crawlers out of the ERP, the API and visitor pages.',
          )}
        slotProps={{ htmlInput: { style: { fontFamily: 'monospace' } } }}
      />
      <Button variant="contained" disabled={saving} onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>
        {t('Save')}
      </Button>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
      <Typography variant="subtitle2">{t('Served file (for this address)')}</Typography>
      <Typography
        component="pre"
        variant="body2"
        sx={{ m: 0, p: 2, bgcolor: 'action.hover', borderRadius: 1, overflowX: 'auto' }}
      >
        {preview}
      </Typography>
    </Stack>
  )
}
