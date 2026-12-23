'use client'
import { useRef, useState } from 'react'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { localeDisplayName, translationRegistry, useT, ViewBanner } from '@eerp/core-front'
import { saveWebsiteLocalization, type WebsiteLocalizationView } from '@/lib/website-settings'

/** Offered currencies whose hand-set rate is below the live one: the site would
 * show (and a visitor compare) a lower price than the market conversion. */
export function underpricedCurrencies(l: Pick<WebsiteLocalizationView, 'currencies' | 'overrides' | 'live'>): string[] {
  return l.currencies.filter((c) => l.overrides[c] != null && l.live[c] != null && l.overrides[c] < l.live[c])
}

const SOURCE = ''

const without = (o: Record<string, number>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key))

/** Go accepts only a positive rate up to 1e9 for an offered currency. */
function parseRate(raw: string): number | null {
  if (raw.trim() === '') return null
  const v = Number(raw.replace(',', '.'))
  return Number.isFinite(v) && v > 0 && v <= 1e9 ? v : null
}

export default function LocalizationForm({ initial }: { initial: WebsiteLocalizationView }) {
  const t = useT()
  const [l, setL] = useState(initial)
  const [adding, setAdding] = useState('')
  const [addError, setAddError] = useState(false)
  const [rates, setRates] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(initial.overrides).map(([code, v]) => [code, String(v)])),
  )
  const [rateErrors, setRateErrors] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const rateRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const locales = translationRegistry.locales().map((i) => i.locale)
  const underpriced = underpricedCurrencies(l)

  function add() {
    const code = adding.trim().toUpperCase()
    if (!/^[A-Z]{3}$/.test(code) || code === l.base || l.currencies.includes(code)) {
      setAddError(true)
      return
    }
    setL({ ...l, currencies: [...l.currencies, code] })
    setAdding('')
    setAddError(false)
  }
  function remove(code: string) {
    const overrides = without(l.overrides, code)
    setL({ ...l, currencies: l.currencies.filter((c) => c !== code), overrides, default_currency: l.default_currency === code ? '' : l.default_currency })
    setRates((v) => Object.fromEntries(Object.entries(v).filter(([k]) => k !== code)))
  }
  function setOverride(code: string, raw: string) {
    setRates((v) => ({ ...v, [code]: raw }))
    setRateErrors((v) => ({ ...v, [code]: false }))
    const overrides = without(l.overrides, code)
    const parsed = parseRate(raw)
    setL({ ...l, overrides: parsed === null ? overrides : { ...overrides, [code]: parsed } })
  }
  async function save() {
    const errors: Record<string, boolean> = {}
    for (const code of l.currencies) {
      const raw = rates[code] ?? ''
      if (raw.trim() !== '' && parseRate(raw) === null) errors[code] = true
    }
    setRateErrors(errors)
    const first = l.currencies.find((c) => errors[c])
    if (first) { rateRefs.current[first]?.focus(); return }
    setSaving(true)
    try {
      const res = await saveWebsiteLocalization({
        default_locale: l.default_locale, default_currency: l.default_currency, currencies: l.currencies, overrides: l.overrides,
      })
      setMsg(res.ok ? { ok: true, text: t('Saved.') } : { ok: false, text: res.message || t('Could not save.') })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack spacing={3} sx={{ maxWidth: 720 }}>
      <Typography color="text.secondary">
        {t('What a first-time visitor sees. Visitors can change both in the website footer; an account keeps its own choice.')}
      </Typography>
      <TextField select label={t('Default language')} value={l.default_locale} disabled={saving} onChange={(e) => setL({ ...l, default_locale: e.target.value })}>
        <MenuItem value={SOURCE} sx={{ overflowWrap: 'anywhere' }}>{localeDisplayName('en', 'en')}</MenuItem>
        {locales.map((c) => <MenuItem key={c} value={c} sx={{ overflowWrap: 'anywhere' }}>{localeDisplayName(c, c)}</MenuItem>)}
      </TextField>

      <Stack spacing={1.5}>
        <Typography variant="h6" component="h2">{t('Currencies')}</Typography>
        <Typography variant="body2" color="text.secondary">
          {t('Prices are stored in the workspace currency; other currencies are converted for display only, at the live rate (European Central Bank) unless you set one. Bookings are still charged in the workspace currency.')}
        </Typography>
        <Typography>{t('Workspace currency')}: <strong>{l.base || '—'}</strong></Typography>
        {l.currencies.map((code) => (
          <Stack key={code} direction="row" spacing={2} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography sx={{ width: 48, flexShrink: 0, fontWeight: 600 }}>{code}</Typography>
            <TextField
              inputRef={(el: HTMLInputElement | null) => { rateRefs.current[code] = el }}
              size="small"
              sx={{ flex: '1 1 160px', minWidth: 0 }}
              label={`${t('Rate')}: 1 ${l.base} =`}
              placeholder={l.live[code] != null ? String(Number(l.live[code].toFixed(6))) : t('No live rate')}
              value={rates[code] ?? ''}
              disabled={saving}
              error={!!rateErrors[code]}
              onChange={(e) => setOverride(code, e.target.value)}
              helperText={rateErrors[code]
                ? t('Enter a positive rate, or clear the field to use the live rate.')
                : l.live[code] != null ? `${t('Live rate')}: ${Number(l.live[code].toFixed(6))}` : t('No live rate: set one, or the currency is not offered.')}
              slotProps={{ htmlInput: { inputMode: 'decimal' } }}
            />
            <IconButton aria-label={t('Remove')} disabled={saving} sx={{ minWidth: 44, minHeight: 44 }} onClick={() => remove(code)}>×</IconButton>
          </Stack>
        ))}
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <TextField size="small" label={t('Add a currency (ISO code)')} placeholder="USD" value={adding}
            error={addError}
            helperText={addError ? t('Enter a three-letter ISO code, other than the workspace currency or one already offered.') : undefined}
            onChange={(e) => { setAdding(e.target.value); setAddError(false) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
            slotProps={{ htmlInput: { maxLength: 3 } }} />
          <Button onClick={add} disabled={saving}>{t('Add')}</Button>
        </Stack>
        {underpriced.length > 0 && (
          <ViewBanner status="warning">
            {t('The rate you set is below the live rate, so prices show lower than their market conversion:')} {underpriced.join(', ')}
          </ViewBanner>
        )}
      </Stack>

      <TextField select label={t('Default currency')} value={l.default_currency || l.base} disabled={saving} onChange={(e) => setL({ ...l, default_currency: e.target.value === l.base ? '' : e.target.value })}>
        {[l.base, ...l.currencies].filter(Boolean).map((c) => <MenuItem key={c} value={c} sx={{ overflowWrap: 'anywhere' }}>{c}</MenuItem>)}
      </TextField>

      <Button variant="contained" disabled={saving} onClick={() => void save()} sx={{ alignSelf: 'flex-start' }}>{t('Save')}</Button>
      {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
    </Stack>
  )
}
