'use client'
import { useEffect, useRef, useState } from 'react'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogTitle from '@mui/material/DialogTitle'
import InputAdornment from '@mui/material/InputAdornment'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TablePagination from '@mui/material/TablePagination'
import TableRow from '@mui/material/TableRow'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { ApiError, ErrorAlert, formatTotal, T, TableSkeleton, trackSave, unwrapActionResult, useT } from '@eerp/core-front'
import { listRecordsPage } from '@/lib/relation-actions'
import type { PosClient } from '../client'
import { TOUCH } from './Collection'

type Err = { code: string; message: string } | null
type ProductRow = { id: string; name: string; reference?: string; pos_hidden?: boolean | null }

const DEBOUNCE_MS = 300
const MAX_IDS = 500
const PAGE_SIZES = [10, 25, 50]

/** Fills `{name}` placeholders: the i18n layer translates 1:1, so interpolation happens here. */
function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? `{${k}}`))
}

/** Paginated, searchable product list with cross-page bulk hide/show, rendered in Settings. */
export function ProductsSection({
  client,
  refreshCatalog,
}: {
  client: Pick<PosClient, 'setVisibility' | 'setVisibilityBulk'>
  refreshCatalog: () => Promise<void>
}) {
  const t = useT()
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [rows, setRows] = useState<ProductRow[]>([])
  const [loading, setLoading] = useState(true)
  const [total, setTotal] = useState(0)
  const [totalEstimated, setTotalEstimated] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [allMatching, setAllMatching] = useState(false)
  const [error, setError] = useState<Err>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState<'show' | 'hide' | null>(null)
  const [reload, setReload] = useState(0)
  const toggleSeq = useRef<Map<string, number>>(new Map())
  const confirmedHiddenRef = useRef<Map<string, boolean | null | undefined>>(new Map())

  const fail = (e: unknown) => setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })

  // Only a real change of the debounced value resets page/selection: the
  // mount (and any no-op keystroke) must not wipe a selection made within
  // DEBOUNCE_MS of the first render.
  const appliedSearch = useRef('')
  useEffect(() => {
    const id = setTimeout(() => {
      if (input === appliedSearch.current) return
      appliedSearch.current = input
      setQ(input)
      setPage(1)
      setSelected(new Set())
      setAllMatching(false)
    }, DEBOUNCE_MS)
    return () => clearTimeout(id)
  }, [input])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    listRecordsPage('product', { order: 'name', page, pageSize, search: q ? { name: q } : undefined })
      .then((res) => {
        if (cancelled) return
        const data = unwrapActionResult(res)
        const records = data.records as ProductRow[]
        confirmedHiddenRef.current = new Map(records.map((r) => [r.id, r.pos_hidden]))
        setRows(records)
        setTotal(data.total)
        setTotalEstimated(Boolean(data.totalEstimated))
      })
      .catch((e: unknown) => {
        if (cancelled) return
        if (e instanceof ApiError && e.status === 403) setError({ code: 'FORBIDDEN', message: t("Can't read the product list (permission product read needed)") })
        else fail(e)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [page, pageSize, q, reload, t])

  async function toggle(p: ProductRow, onTill: boolean) {
    const nextHidden = !onTill
    if (!confirmedHiddenRef.current.has(p.id)) confirmedHiddenRef.current.set(p.id, p.pos_hidden)
    const seq = (toggleSeq.current.get(p.id) ?? 0) + 1
    toggleSeq.current.set(p.id, seq)
    setError(null)
    setRows((rs) => rs.map((x) => (x.id === p.id ? { ...x, pos_hidden: nextHidden } : x)))
    try {
      await trackSave(() => client.setVisibility(p.id, nextHidden))
      confirmedHiddenRef.current.set(p.id, nextHidden)
      void Promise.resolve().then(() => refreshCatalog()).catch(fail)
    } catch (e) {
      if (toggleSeq.current.get(p.id) === seq) {
        const confirmed = confirmedHiddenRef.current.get(p.id)
        setRows((rs) => rs.map((x) => (x.id === p.id ? { ...x, pos_hidden: confirmed } : x)))
        fail(e)
      }
    }
  }

  const pageIds = rows.map((r) => r.id)
  const allPageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const somePageSelected = rows.some((r) => selected.has(r.id))
  const overLimit = !allMatching && selected.size > MAX_IDS

  function togglePage() {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allPageSelected) pageIds.forEach((id) => next.delete(id))
      else pageIds.forEach((id) => next.add(id))
      return next
    })
  }

  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function clearSelection() {
    setSelected(new Set())
    setAllMatching(false)
  }

  async function doBulk(hidden: boolean) {
    setPending(true)
    setError(null)
    setNotice(null)
    try {
      const res = await trackSave(() =>
        allMatching
          ? client.setVisibilityBulk({ hidden, all: true, search: q })
          : client.setVisibilityBulk({ hidden, ids: [...selected] }),
      )
      await refreshCatalog()
      clearSelection()
      setConfirm(null)
      setNotice(fill(t('{updated} products updated'), { updated: res.updated }))
      setReload((r) => r + 1)
    } catch (e) { fail(e) }
    setPending(false)
  }

  function bulk(hidden: boolean) {
    if (allMatching) setConfirm(hidden ? 'hide' : 'show')
    else void doBulk(hidden)
  }

  const bulkBar = allMatching || selected.size > 0
  return (
    <Stack spacing={1.5}>
      <ErrorAlert error={error} />
      {notice && <Typography role="status">{notice}</Typography>}
      <TextField
        label={t('Search')}
        placeholder={t('Search by name')}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        slotProps={{
          input: {
            endAdornment: input ? (
              <InputAdornment position="end">
                <Button onClick={() => setInput('')}><T text="Clear" /></Button>
              </InputAdornment>
            ) : undefined,
          },
        }}
      />
      {bulkBar && (
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
          <Typography>
            {fill(t('{count} products selected'), { count: allMatching ? formatTotal(total, totalEstimated) : selected.size })}
          </Typography>
          <Button variant="outlined" sx={{ minHeight: TOUCH }} disabled={pending || overLimit} onClick={() => bulk(false)}>
            <T text="Show on the till" />
          </Button>
          <Button variant="outlined" sx={{ minHeight: TOUCH }} disabled={pending || overLimit} onClick={() => bulk(true)}>
            <T text="Hide from the till" />
          </Button>
          <Button sx={{ minHeight: TOUCH }} onClick={clearSelection}><T text="Clear selection" /></Button>
          {overLimit && (
            <Typography color="text.secondary">
              <T text="Select at most 500 products one by one, or use Select all matching" />
            </Typography>
          )}
        </Stack>
      )}
      {!allMatching && allPageSelected && total > rows.length && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography>{fill(t('All {n} products on this page are selected'), { n: rows.length })}</Typography>
          <Button sx={{ minHeight: TOUCH }} onClick={() => setAllMatching(true)}>
            {fill(t('Select all {total} products matching the search'), { total: formatTotal(total, totalEstimated) })}
          </Button>
        </Stack>
      )}
      <TableContainer>
        {loading && rows.length === 0 ? (
          <TableSkeleton rows={5} columns={4} label={t('Loading')} />
        ) : (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell padding="checkbox">
                  <Checkbox
                    checked={allPageSelected}
                    indeterminate={somePageSelected && !allPageSelected}
                    onChange={togglePage}
                    slotProps={{ input: { 'aria-label': t('Select all') } }}
                    sx={{ minHeight: TOUCH }}
                  />
                </TableCell>
                <TableCell><T text="Name" /></TableCell>
                <TableCell><T text="Reference" /></TableCell>
                <TableCell><T text="On the till" /></TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((p) => (
                <TableRow key={p.id}>
                  <TableCell padding="checkbox">
                    <Checkbox
                      checked={selected.has(p.id)}
                      onChange={() => toggleRow(p.id)}
                      slotProps={{ input: { 'aria-label': `${t('Select')} ${p.name}` } }}
                      sx={{ minHeight: TOUCH }}
                    />
                  </TableCell>
                  <TableCell>{p.name}</TableCell>
                  <TableCell>{p.reference ?? ''}</TableCell>
                  <TableCell>
                    <Switch
                      checked={!p.pos_hidden}
                      onChange={(e) => void toggle(p, e.target.checked)}
                      slotProps={{ input: { 'aria-label': p.name } }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TableContainer>
      <TablePagination
        component="div"
        count={totalEstimated ? -1 : total}
        page={page - 1}
        rowsPerPage={pageSize}
        rowsPerPageOptions={PAGE_SIZES}
        onPageChange={(_, p) => setPage(p + 1)}
        onRowsPerPageChange={(e) => { setPageSize(Number(e.target.value)); setPage(1) }}
      />
      <Dialog open={confirm !== null} onClose={() => setConfirm(null)}>
        <DialogTitle>{fill(t('This changes {total} products'), { total: formatTotal(total, totalEstimated) })}</DialogTitle>
        <DialogActions>
          <Button sx={{ minHeight: TOUCH }} onClick={() => setConfirm(null)}><T text="Cancel" /></Button>
          <Button
            variant="contained"
            sx={{ minHeight: TOUCH }}
            disabled={pending}
            onClick={() => { if (confirm) void doBulk(confirm === 'hide') }}
          >
            <T text={confirm === 'hide' ? 'Hide from the till' : 'Show on the till'} />
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
