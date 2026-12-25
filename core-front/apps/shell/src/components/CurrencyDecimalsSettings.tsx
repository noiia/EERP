'use client'
import { useEffect, useState } from 'react'
import Button from '@mui/material/Button'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { trackSave, useCompanyStore, useT, ViewBanner } from '@eerp/core-front'
import { getCurrencyDecimals, setCurrencyDecimals } from '@/lib/preferences'

// Settings → Formats → Currency decimals: how many digits money shows in each
// currency (prices, tax amounts, totals; PDFs and card charges round to it too).
// Values stay stored exact. Without an override a currency uses its ISO 4217
// minor units, which the browser's Intl already knows.

const DEFAULT = 'default'
const DIGITS = [0, 1, 2, 3, 4, 5, 6]

/** A currency's ISO 4217 minor units (2 for a code Intl doesn't know). */
export function isoDecimals(code: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

export default function CurrencyDecimalsSettings({ canEdit }: { canEdit: boolean }) {
  const t = useT()
  const currency = useCompanyStore((s) => s.currency)
  const [overrides, setOverrides] = useState<Record<string, number> | null>(null)
  const [adding, setAdding] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void getCurrencyDecimals().then((found) => {
      if (!cancelled) setOverrides(found ?? {})
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (!overrides) return null
  const codes = [...new Set([...(currency ? [currency] : []), ...Object.keys(overrides)])].sort()

  async function save(next: Record<string, number>) {
    const previous = overrides
    setError(null)
    setOverrides(next)
    setSaving(true)
    const result = await trackSave(() => setCurrencyDecimals(next))
    setSaving(false)
    if (!result.ok) {
      setOverrides(previous)
      setError(result.message)
      return
    }
    // The active currency's displays follow at once.
    if (currency) useCompanyStore.getState().setCurrency(currency, next[currency] ?? isoDecimals(currency))
  }

  function pick(code: string, value: string) {
    const next = { ...overrides }
    if (value === DEFAULT) delete next[code]
    else next[code] = Number(value)
    void save(next)
  }

  const code = adding.trim().toUpperCase()
  const canAdd = /^[A-Z]{3}$/.test(code) && !codes.includes(code)

  return (
    <Stack spacing={2}>
      <Stack spacing={0.5}>
        <Typography variant="h6" component="h2">
          {t('Currency decimals')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t('Digits shown for amounts in each currency. Stored values stay exact; only their display, PDFs and card charges are rounded.')}
        </Typography>
      </Stack>
      {codes.map((c) => (
        <FormControl key={c} sx={{ maxWidth: 260 }} disabled={!canEdit || saving}>
          <InputLabel id={`currency-decimals-${c}`}>{c}</InputLabel>
          <Select
            labelId={`currency-decimals-${c}`}
            label={c}
            value={c in overrides ? String(overrides[c]) : DEFAULT}
            onChange={(e) => pick(c, e.target.value)}
          >
            <MenuItem value={DEFAULT}>
              {t('Currency default')} ({isoDecimals(c)})
            </MenuItem>
            {DIGITS.map((d) => (
              <MenuItem key={d} value={String(d)}>
                {d}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      ))}
      {canEdit && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <TextField
            size="small"
            label={t('Currency code')}
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 3 } }}
          />
          <Button
            disabled={!canAdd || saving}
            onClick={() => {
              setAdding('')
              void save({ ...overrides, [code]: isoDecimals(code) })
            }}
          >
            {t('Add')}
          </Button>
        </Stack>
      )}
      {error && <ViewBanner status="error">{error}</ViewBanner>}
    </Stack>
  )
}
