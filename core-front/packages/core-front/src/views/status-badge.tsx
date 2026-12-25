'use client'
import Chip from '@mui/material/Chip'
import { useTheme } from '@mui/material/styles'
import { useT } from '../i18n/translate'

// Business-status badges for selection `status` cells only (DESIGN.md
// "Status badges and workflow steps"). This is a presentation mapping of
// known (entity, value) pairs: an unmapped entity or value is neutral.
// Never infer rank, lateness or completion from option order, the clock
// or another entity's values. Workflow steps (status-bar.tsx) are a
// separate, editable/read-only concern and never render through here.

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning'

const TONES: Record<string, Readonly<Record<string, StatusTone>>> = {
  invoice: {
    draft: 'neutral',
    cancelled: 'neutral',
    confirmed: 'info',
    sent: 'info',
    paid: 'success',
    overdue: 'warning',
  },
  quote: {
    draft: 'neutral',
    declined: 'neutral',
    confirmed: 'info',
    sent: 'info',
    accepted: 'success',
    expired: 'warning',
  },
  stock_move: {
    cancelled: 'neutral',
    planned: 'info',
    done: 'success',
  },
  crm: {
    closed: 'neutral',
    lost: 'neutral',
    incoming: 'info',
    running: 'info',
    won: 'success',
  },
}

export function statusTone(entity: string, value: string): StatusTone {
  return TONES[entity]?.[value] ?? 'neutral'
}

export interface StatusBadgeProps {
  entity: string
  value: string
  /** Source label for this value (selection.labels); defaults to `value`. */
  label?: string
}

export function StatusBadge({ entity, value, label }: StatusBadgeProps) {
  const t = useT()
  const theme = useTheme()
  if (!value) return null
  const tone = statusTone(entity, value)
  const erp = theme.erp
  const pair = erp
    ? tone === 'info'
      ? { backgroundColor: erp['info-bg'], color: erp.info }
      : tone === 'success'
        ? { backgroundColor: erp['success-bg'], color: erp.success }
        : tone === 'warning'
          ? { backgroundColor: erp['warning-bg'], color: erp.warning }
          : { backgroundColor: erp['neutral-bg'], color: erp.neutral }
    : undefined
  return (
    <Chip
      size="small"
      data-tone={tone}
      label={t(label ?? value)}
      color={tone === 'neutral' ? 'default' : tone}
      variant="filled"
      sx={{
        height: 24,
        minHeight: 24,
        borderRadius: '4px',
        fontSize: '0.8125rem',
        fontWeight: 600,
        lineHeight: '1.125rem',
        '& .MuiChip-label': { padding: '0 8px', whiteSpace: 'nowrap' },
        ...(pair ?? {}),
      }}
    />
  )
}
