'use client'
import { useRef } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import { useT } from '../i18n/translate'
import type { FieldDescriptor } from './descriptor'
import { useRelationLabels } from './use-relation-labels'
import type { WidgetProps } from './widgets'

// text/mindmap — read-only: this field's value in a centre box, one box per
// widgetOptions.satellites entry (label + sibling value, + `under`'s value as a
// second line) joined to it. A many2one satellite names its `entity` (and
// optional `labelField`) so its id resolves to a record label. widgetOptions.center names a
// sibling whose value is the centre box's (default: this field's own).
interface Satellite { field: string; label: string; under?: string; entity?: string; labelField?: string }

const dash = (v: string) => (v === '' ? '—' : v)

/** The centre box sized to its text: a short one keeps the 180×56 box at 14px; a longer one
 * gets a smaller font and a wider (up to 320), then taller (up to 220) box, so a long title
 * neither overflows nor dwarfs the satellites. Line count is estimated, not measured. */
export function centreBox(text: string): { font: number; w: number; h: number } {
  const n = text.length
  const font = n <= 40 ? 14 : n <= 100 ? 12 : 11
  const w = Math.min(320, Math.max(180, 180 + (n - 40) * 2))
  const perLine = Math.max(1, Math.floor((w - 16) / (font * 0.55)))
  const lines = Math.ceil(Math.max(n, 1) / perLine)
  return { font, w, h: Math.min(220, Math.max(56, Math.ceil(lines * font * 1.35) + 16)) }
}

// Satellite boxes keep the fixed 180 px width but grow taller with their
// content instead of clipping wrapped lines in a fixed 56 px box. Line
// counts are estimated from the rendered (translated / resolved) text, as
// in centreBox. Typography line-heights match the caption (1.57) and body2
// (1.43) defaults used below; +8 is padding, +2 border, +2 slack.
export function satelliteHeight(label: string, value: string, under?: string): number {
  const lines = (text: string, font: number) =>
    Math.ceil(Math.max(text.length, 1) / Math.max(1, Math.floor((180 - 16) / (font * 0.55))))
  const height =
    lines(label, 12) * 12 * 1.57 +
    lines(value, 14) * 14 * 1.43 +
    (under !== undefined ? lines(under, 12) * 12 * 1.57 : 0) +
    12
  return Math.max(56, Math.ceil(height))
}

export function MindmapWidget({ field, value, draft }: WidgetProps) {
  const t = useT()
  const th = useTheme()
  const box = useRef<HTMLDivElement>(null)
  const raw = field.widgetOptions?.satellites
  const sats = (Array.isArray(raw) ? raw : []).filter(
    (s) => typeof s === 'object' && s !== null && !Array.isArray(s) && typeof s.field === 'string',
  ) as unknown as Satellite[]
  const values = draft ?? {}
  const rel = sats.filter((s) => s.entity).map((s) => ({
    name: s.field, type: 'relation', relation: { entity: s.entity, kind: 'many2one', labelField: s.labelField ?? 'name' },
  }) as unknown as FieldDescriptor)
  const labelOf = useRelationLabels(rel, sats.map((s) => [s.field, values[s.field]]))
  // widgetOptions.center: a sibling field whose value fills the centre box (so the widget can
  // anchor on a virtual field while the real, editable field is shown elsewhere in the form).
  const centre = typeof field.widgetOptions?.center === 'string' ? values[field.widgetOptions.center] : value
  const show = (name: string) => (values[name] == null ? '' : labelOf(name, values[name]))

  const W = 180, G = 24
  const centreText = dash(centre == null ? '' : String(centre))
  const c = centreBox(centreText)
  const satHeights = sats.map((s) => satelliteHeight(t(s.label), dash(show(s.field)), s.under ? dash(show(s.under)) : undefined))
  const rows = Math.ceil(sats.length / 2)
  const rowHeights = Array.from({ length: rows }, (_, r) => Math.max(satHeights[2 * r] ?? 0, satHeights[2 * r + 1] ?? 0))
  const satsHeight = rowHeights.reduce((sum, h) => sum + h, 0) + rows * G + G
  const height = Math.max(satsHeight, c.h + 2 * G)
  const width = 2 * W + 3 * G + c.w
  const mid = height / 2
  const top = (height - satsHeight) / 2
  const pos = sats.map((_, i) => ({
    x: i % 2 === 0 ? G : width - G - W,
    y: top + G + rowHeights.slice(0, Math.floor(i / 2)).reduce((sum, h) => sum + h + G, 0),
  }))
  const line = th.palette.divider

  const doExport = () => {
    const el = box.current
    if (!el) return
    void import('./diagram/export').then((m) => m.exportElementPng(el, 'mindmap', th.palette.background.paper))
  }

  return (
    <Box>
      <Box ref={box} sx={{ bgcolor: 'background.paper', overflowX: 'auto', maxWidth: '100%' }}>
        <svg width={width} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t(field.label ?? field.name)}
          style={{ display: 'block', width, height: 'auto' }}>
          {sats.map((_, i) => (
            <line key={i} x1={width / 2} y1={mid} x2={pos[i].x + W / 2} y2={pos[i].y + satHeights[i] / 2} stroke={line} strokeWidth={2} />
          ))}
          <foreignObject x={width / 2 - c.w / 2} y={mid - c.h / 2} width={c.w} height={c.h}>
            <Box data-testid="mindmap-centre" sx={{ height: c.h, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', border: 2, borderColor: 'primary.main', borderRadius: 1, bgcolor: 'background.paper', p: 0.5, overflow: 'hidden' }}>
              <Typography variant="subtitle2" align="center" sx={{ fontSize: c.font, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{centreText}</Typography>
            </Box>
          </foreignObject>
          {sats.map((s, i) => (
            <foreignObject key={s.field} x={pos[i].x} y={pos[i].y} width={W} height={satHeights[i]}>
              <Box sx={{ height: satHeights[i], border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper', p: 0.5 }}>
                <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>{t(s.label)}</Typography>
                <Typography variant="body2" component="div" sx={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>{dash(show(s.field))}</Typography>
                {s.under && <Typography variant="caption" component="div" sx={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>{dash(show(s.under))}</Typography>}
              </Box>
            </foreignObject>
          ))}
        </svg>
      </Box>
      <Button variant="outlined" sx={{ mt: 1.5 }} onClick={doExport}>{t('Export PNG')}</Button>
    </Box>
  )
}
