'use client'
import ButtonBase from '@mui/material/ButtonBase'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import { useT } from '../../i18n/translate'
import type { FieldDescriptor } from '../descriptor'
import { usePhone } from '../use-phone'
import { alpha } from '@mui/material/styles'
import { band, heatColors, type Rgb, type RiskRow } from './scoring'
import { bandMain } from './risk-matrix'
import { registerTable } from './register-table'

// The responsible user's label: resolved by the renderer (categories come from its own read).
export const USER_FIELD = { name: 'responsible_id', type: 'relation', relation: { entity: 'users', kind: 'many2one', labelField: 'display_name' } } as unknown as FieldDescriptor

const dash = (v: unknown) => (v == null || v === '' ? '—' : String(v))

// The temperature view's row background: the criticity's heat color, translucent so text reads in both themes.
const heatBg = (c: Rgb | null) => (c ? alpha(`rgb(${c.join(',')})`, 0.35) : undefined)

export function RiskRegister({ rows, categories, responsible, onOpen, heat = false }: {
  rows: RiskRow[]
  categories: { id: string; name: string }[]
  /** The responsible user's name (the renderer resolves them once, for the exports too). */
  responsible: (r: RiskRow) => string | undefined
  onOpen: (id: string) => void
  /** Temperature view: each row tinted by its criticity, relative to the rows shown. */
  heat?: boolean
}) {
  const t = useT()
  const phone = usePhone()
  const cat = new Map(categories.map((c) => [c.id, c.name]))
  const table = registerTable(rows, categories, responsible, t)
  const colors = heatColors(rows.map((r) => r.criticity))
  if (phone) {
    return (
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        {rows.map((r, i) => (
          <Box component="li" key={r.id}>
            <ButtonBase
              component="div"
              aria-label={`${r.name} (${dash(r.criticity)})`}
              onClick={() => onOpen(r.id)}
              sx={{ width: '100%', minHeight: 48, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, textAlign: 'left', bgcolor: heat ? heatBg(colors[i]) : undefined }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Box sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{r.name}</Box>
                <Box sx={{ color: 'text.secondary', fontSize: 13 }}>{dash(r.category_id && cat.get(r.category_id))}</Box>
              </Box>
              <Chip size="small" label={dash(r.criticity)} sx={(th) => ({ bgcolor: bandMain(th, band(r.criticity)), color: th.palette.getContrastText(bandMain(th, band(r.criticity))) })} />
            </ButtonBase>
          </Box>
        ))}
      </Box>
    )
  }
  return (
    <TableContainer>
      <Table size="small">
        <TableHead>
          <TableRow>{table.heads.map((h) => <TableCell key={h} scope="col">{h}</TableCell>)}</TableRow>
        </TableHead>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow
              key={r.id}
              hover
              data-heat={heat ? (colors[i]?.join(',') ?? '') : undefined}
              tabIndex={0}
              aria-label={r.name}
              sx={(th) => ({
                cursor: 'pointer',
                bgcolor: heat ? heatBg(colors[i]) : undefined,
                '&:focus-visible': { outline: `2px solid ${th.erp?.focus ?? th.palette.primary.main}`, outlineOffset: -2 },
              })}
              onClick={() => onOpen(r.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onOpen(r.id)
                }
              }}
            >
              {table.rows[i].map((v, j) => <TableCell key={j}>{dash(v)}</TableCell>)}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
