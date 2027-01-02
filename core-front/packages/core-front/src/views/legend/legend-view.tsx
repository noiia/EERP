'use client'
import { useId, type CSSProperties, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import ButtonBase from '@mui/material/ButtonBase'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import { useT } from '../../i18n/translate'
import { byPrefixAndName, FontAwesomeIcon } from '../icons'
import { useUiStore, type LegendPosition } from '../ui-store'
import { legendItems, type Encodings, type LegendItem, type LegendMark } from './legend'

// The legend as drawn on screen and in every export. Marks are plain HTML boxes, never a
// nested <svg>: an SVG export carries the page as HTML in a <foreignObject>, where viewers
// drop nested svgs (see the Gantt's arrows) — what shows the diagram shows its legend.

/** The legend rows of `defs` for this view: the present keys, or all with the user's "Show all". */
export function useLegend(defs: Encodings, opts: { present?: Iterable<string>; extra?: LegendItem[]; vars?: Record<string, string | number> } = {}): LegendItem[] {
  const theme = useTheme()
  const t = useT()
  const showAll = useUiStore((s) => s.legend.showAll)
  return legendItems(defs, theme, t, { ...opts, showAll })
}

/** A small copy of the diagram's mark: never color alone (outline, dash, shape or text too). */
export function LegendMarkIcon({ mark }: { mark: LegendMark }) {
  const border = mark.outline ? `${mark.width ?? 1}px ${mark.dash ? 'dashed' : 'solid'} ${mark.outline}` : undefined
  let inner: ReactNode
  if (mark.shape === 'box') {
    inner = <Box sx={{ width: 18, height: 12, borderRadius: 0.5, boxSizing: 'border-box' }} style={{ backgroundColor: mark.color, backgroundImage: mark.pattern, border, opacity: mark.opacity }} />
  } else if (mark.shape === 'bar') {
    inner = <Box sx={{ width: 24, borderRadius: 0.5, boxSizing: 'border-box' }} style={{ height: mark.outline ? 10 : (mark.width ?? 10), backgroundColor: mark.color, outline: border, opacity: mark.opacity }} />
  } else if (mark.shape === 'diamond') {
    inner = (
      <Box sx={{ width: 10, height: 10, transform: 'rotate(45deg)' }} style={{ backgroundColor: mark.color, border: mark.outline ? `${mark.width ?? 1}px ${mark.dash ? 'dashed' : 'solid'} ${mark.outline}` : undefined }} />
    )
  } else if (mark.shape === 'text') {
    inner = (
      <Typography component="span" sx={{ fontSize: 13, fontWeight: 700, lineHeight: 1 }} style={{ color: mark.color, fontStyle: mark.italic ? 'italic' : undefined }}>
        {mark.text}
      </Typography>
    )
  } else {
    const w = mark.width ?? 1.5
    inner = (
      <Box sx={{ position: 'relative', width: 28, height: 14 }}>
        <Box sx={{ position: 'absolute', left: 0, right: mark.arrow ? 5 : 0, top: 7 }} style={{ borderTop: `${w}px ${mark.dash ? 'dashed' : 'solid'} ${mark.color}`, marginTop: -w / 2 }} />
        {mark.arrow ? (
          <Box sx={{ position: 'absolute', right: 0, top: 4, width: 0, height: 0, borderTop: '3px solid transparent', borderBottom: '3px solid transparent' }} style={{ borderLeft: `6px solid ${mark.color}` }} />
        ) : null}
        {mark.text ? (
          <Typography component="span" sx={{ position: 'absolute', left: 0, right: 0, top: -6, textAlign: 'center', fontSize: 9, lineHeight: 1 }} style={{ color: mark.color }}>
            {mark.text}
          </Typography>
        ) : null}
      </Box>
    )
  }
  return (
    <Box aria-hidden sx={{ width: 28, height: 16, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {inner}
    </Box>
  )
}

/** The rows: mark, label, and the reason on a second line. */
export function LegendList({ items, columns = false }: { items: LegendItem[]; columns?: boolean }) {
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.75, gridTemplateColumns: columns ? 'repeat(auto-fill, minmax(220px, 1fr))' : '1fr' }}>
      {items.map((it) => (
        <Stack component="li" key={it.key} data-legend-key={it.key} direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <LegendMarkIcon mark={it.mark} />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="caption" color="text.primary" sx={{ display: 'block', fontWeight: 600, lineHeight: 1.3 }}>{it.label}</Typography>
            {it.reason ? <Typography variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.3 }}>{it.reason}</Typography> : null}
          </Box>
        </Stack>
      ))}
    </Box>
  )
}

/** The legend an export captures: always open, no controls, laid out in columns. */
export function LegendBlock({ items }: { items: LegendItem[] }) {
  const t = useT()
  if (!items.length) return null
  return (
    <Box data-testid="legend-block" sx={{ mt: 2, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper', color: 'text.primary' }}>
      <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('Legend')}</Typography>
      <LegendList items={items} columns />
    </Box>
  )
}

const POSITIONS: { value: LegendPosition; label: string }[] = [
  { value: 'top-left', label: 'Top left' },
  { value: 'top-right', label: 'Top right' },
  { value: 'bottom-left', label: 'Bottom left' },
  { value: 'bottom-right', label: 'Bottom right' },
]

/** The collapsible legend panel: its corner, folded state and "Show all" are the user's
 * (useUiStore). `overlay` floats it over a canvas corner (its container must be positioned);
 * otherwise it sits in the flow and LegendFrame puts it above or below the diagram. */
export function LegendPanel({ items, overlay = false, inset = 0 }: { items: LegendItem[]; overlay?: boolean; inset?: number }) {
  const t = useT()
  const theme = useTheme()
  const id = useId()
  const { position, collapsed, showAll } = useUiStore((s) => s.legend)
  const setLegend = useUiStore((s) => s.setLegend)
  if (!items.length && showAll) return null
  const [v, h] = position.split('-') as ['top' | 'bottom', 'left' | 'right']
  const place: CSSProperties | undefined = overlay ? { position: 'absolute', zIndex: 5, [v]: 8, [h]: 8 + (h === 'left' ? inset : 0) } : undefined
  return (
    <Paper
      variant="outlined"
      data-testid="diagram-legend"
      // Wheel and drags over the panel must not pan or zoom the canvas under it.
      className="nodrag nowheel nopan"
      style={place}
      sx={{ maxWidth: 'min(360px, calc(100vw - 32px))', maxHeight: overlay ? '60%' : undefined, overflow: 'auto', bgcolor: 'background.paper' }}
    >
      <ButtonBase
        aria-expanded={!collapsed}
        aria-controls={id}
        onClick={() => setLegend({ collapsed: !collapsed })}
        sx={{ width: '100%', justifyContent: 'space-between', px: 1, py: 0.5, gap: 1, '&:focus-visible': { outline: '2px solid', outlineColor: theme.erp?.focus ?? 'primary.main' } }}
      >
        <Typography variant="caption" sx={{ fontWeight: 700 }}>{t('Legend')}</Typography>
        <FontAwesomeIcon icon={byPrefixAndName.fas[collapsed ? 'chevron-down' : 'chevron-up']} />
      </ButtonBase>
      {collapsed ? null : (
        <Box id={id} sx={{ px: 1, pb: 1 }}>
          {items.length ? <LegendList items={items} /> : <Typography variant="caption" color="text.secondary">{t('Nothing to explain in this view')}</Typography>}
          <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <FormControlLabel
              sx={{ mr: 0 }}
              control={<Checkbox size="small" checked={showAll} onChange={(e) => setLegend({ showAll: e.target.checked })} />}
              label={<Typography variant="caption">{t('Show all')}</Typography>}
            />
            <Select
              size="small"
              variant="standard"
              value={position}
              inputProps={{ 'aria-label': t('Legend position') }}
              onChange={(e) => setLegend({ position: e.target.value as LegendPosition })}
              sx={{ fontSize: 12 }}
            >
              {POSITIONS.map((p) => (
                <MenuItem key={p.value} value={p.value} sx={{ fontSize: 12 }}>{t(p.label)}</MenuItem>
              ))}
            </Select>
          </Stack>
        </Box>
      )}
    </Paper>
  )
}

/** A diagram with its legend in the flow, above or below it and aligned to the user's corner
 * (`items` null: this view has no legend, the children alone). */
export function LegendFrame({ items, children }: { items: LegendItem[] | null; children: ReactNode }) {
  const position = useUiStore((s) => s.legend.position)
  const [v, h] = position.split('-')
  if (!items) return <>{children}</>
  const panel = (
    <Box sx={{ display: 'flex', justifyContent: h === 'left' ? 'flex-start' : 'flex-end', my: 1 }}>
      <LegendPanel items={items} />
    </Box>
  )
  return (
    <>
      {v === 'top' ? panel : null}
      {children}
      {v === 'bottom' ? panel : null}
    </>
  )
}
