'use client'
import { useState } from 'react'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT, ViewBanner } from '@eerp/core-front'
import { savePublished, type PublishedTable } from '@/lib/website-settings'
import EmptyState from '../EmptyState'

// One card per table the website module declares: which columns the public
// site may read, and optional "only rows where column = value" filters.
function TableCard({ table }: { table: PublishedTable }) {
  const t = useT()
  const [fields, setFields] = useState(new Set(table.fields))
  const [rows, setRows] = useState(Object.entries(table.filter ?? {}))
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const toggle = (f: string) =>
    setFields((prev) => {
      const next = new Set(prev)
      if (!next.delete(f)) next.add(f)
      return next
    })
  const setRow = (i: number, k: 0 | 1, v: string) =>
    setRows((prev) => prev.map((r, j) => (j === i ? (k === 0 ? [v, r[1]] : [r[0], v]) : r)))

  async function save() {
    const filter = Object.fromEntries(rows.filter(([c]) => c.trim() !== ''))
    setSaving(true)
    try {
      const res = await savePublished(table.table, { fields: [...fields], filter })
      setMsg(res.ok ? { ok: true, text: t('Saved.') } : { ok: false, text: res.message || t('Could not save.') })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card variant="outlined" sx={{ p: 2.5 }}>
      <Stack spacing={1.5}>
        <Typography variant="h6">{table.table}</Typography>
        {table.declared.length === 0 ? (
          <Typography color="text.secondary">{t('No fields are declared for publication.')}</Typography>
        ) : (
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}>
            {table.declared.map((f) => (
              <FormControlLabel
                key={f}
                label={f}
                disabled={saving}
                control={<Checkbox checked={fields.has(f)} disabled={saving} onChange={() => toggle(f)} />}
              />
            ))}
          </Stack>
        )}
        <Typography variant="subtitle2">{t('Only rows where')}</Typography>
        {rows.map(([c, v], i) => (
          <Stack key={i} direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <TextField size="small" label={t('Column')} value={c} disabled={saving} sx={{ flex: '1 1 120px', minWidth: 0 }} onChange={(e) => setRow(i, 0, e.target.value)} />
            <TextField size="small" label={t('Value')} value={v} disabled={saving} sx={{ flex: '1 1 120px', minWidth: 0 }} onChange={(e) => setRow(i, 1, e.target.value)} />
            <IconButton aria-label={t('Remove filter')} disabled={saving} sx={{ minWidth: 44, minHeight: 44 }} onClick={() => setRows((p) => p.filter((_, j) => j !== i))}>
              ×
            </IconButton>
          </Stack>
        ))}
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          <Button disabled={saving} onClick={() => setRows((p) => [...p, ['', '']])}>{t('Add filter')}</Button>
          <Button variant="contained" disabled={saving} onClick={() => void save()}>
            {t('Save')}
          </Button>
        </Stack>
        {msg && <ViewBanner status={msg.ok ? 'info' : 'error'}>{msg.text}</ViewBanner>}
      </Stack>
    </Card>
  )
}

export default function PublishedDataForm({ tables }: { tables: PublishedTable[] }) {
  const t = useT()
  if (tables.length === 0) return <EmptyState title={t('No table is declared for publication.')} />
  return (
    <Stack spacing={2}>
      {tables.map((tb) => (
        <TableCard key={tb.table} table={tb} />
      ))}
    </Stack>
  )
}
