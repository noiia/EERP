'use client'

import Box from '@mui/material/Box'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { fieldLabel } from './descriptor'
import { useT } from '../i18n/translate'
import type { WidgetProps } from './widgets'
import { readableZoneColor, ZONE_PALETTE, ZONE_TEXT, ZONE_TOKEN_LABELS, zoneHex, type ZoneToken } from './zone-palette'

/**
 * text/pastel: a pastel color, picked from the zone palette's swatches or typed as a custom
 * "#rrggbb" — refused (flagged, not saved by Go) when the dark title would not read on it.
 * The value is the token ("mint") or the lowercase hex.
 */
export function TextPastelWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const current = typeof value === 'string' ? value.toLowerCase() : ''
  const isToken = current in ZONE_PALETTE
  const [custom, setCustom] = useState(isToken ? '' : current)
  const customBad = custom !== '' && !readableZoneColor(custom)
  return (
    <Box component="fieldset" sx={{ border: 0, m: 0, p: 0, minWidth: 0 }}>
      {field.hideLabel ? null : (
        <Typography variant="caption" color="text.secondary" component="legend" sx={{ mb: 0.5 }}>
          {t(fieldLabel(field))}
        </Typography>
      )}
      <Box role="radiogroup" aria-label={t(fieldLabel(field))} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1 }}>
        {(Object.keys(ZONE_PALETTE) as ZoneToken[]).map((token) => {
          const on = current === token
          return (
            <Box
              key={token}
              component="button"
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={t(ZONE_TOKEN_LABELS[token])}
              title={t(ZONE_TOKEN_LABELS[token])}
              disabled={disabled}
              onClick={() => {
                setCustom('')
                onChange(token)
              }}
              sx={(theme) => ({
                width: 32,
                height: 32,
                borderRadius: '50%',
                bgcolor: ZONE_PALETTE[token],
                color: ZONE_TEXT,
                // ZONE_TEXT on every pastel is >= 11:1 in both modes; divider
                // (~1.05:1) and dark ink (~1.3:1) leave the boundary invisible.
                border: on ? 2 : 1,
                borderColor: ZONE_TEXT,
                cursor: disabled ? 'default' : 'pointer',
                fontSize: 16,
                lineHeight: 1,
                p: 0,
                '&:focus-visible': {
                  outline: `2px solid ${theme.erp?.focus ?? theme.palette.primary.main}`,
                  outlineOffset: 2,
                },
                '@media (pointer: coarse)': { width: 44, height: 44 },
              })}
            >
              {on ? '✓' : ''}
            </Box>
          )
        })}
      </Box>
      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center' }}>
        <Box aria-hidden sx={{ width: 32, height: 32, flex: 'none', borderRadius: '50%', bgcolor: zoneHex(current), border: 1, borderColor: 'divider' }} />
        <TextField
          size="small"
          label={t('Custom color')}
          disabled={disabled}
          value={custom}
          error={customBad}
          helperText={customBad ? t('Use a light #rrggbb color: dark text must stay readable on it') : undefined}
          onChange={(e) => {
            const v = e.target.value.trim().toLowerCase()
            setCustom(v)
            if (readableZoneColor(v)) onChange(v)
          }}
        />
      </Box>
    </Box>
  )
}
