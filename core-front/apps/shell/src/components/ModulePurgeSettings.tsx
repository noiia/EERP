'use client'
import { useCallback, useEffect, useState } from 'react'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { ErrorAlert, usePermission, useT } from '@eerp/core-front'
import { getPurgeDelay, listPurges, rollbackPurge, setPurgeDelay, type ModulePurge } from '@/lib/module-purges'
import { formatCountdown } from '@/lib/countdown'
import { formatBytes } from './BackupSettings'

// Settings → Developer → Data deletion: module data purges scheduled from the
// App Store (Go: internal/module/purge.go), each rollbackable until its
// countdown ends, and the delay new requests wait.

const STATUS_LABEL: Record<ModulePurge['status'], string> = {
  pending: 'Pending',
  done: 'Done',
  failed: 'Failed',
  rolled_back: 'Rolled back',
}

const when = (iso: string) => new Date(iso).toLocaleString()

export default function ModulePurgeSettings() {
  const t = useT()
  const canWrite = usePermission('module_purges:module_purges:delete')
  const canSetDelay = usePermission('module_purges:settings:write')
  const [purges, setPurges] = useState<ModulePurge[]>([])
  const [delay, setDelay] = useState('')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [, tick] = useState(0)

  const fail = (e: unknown) =>
    setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })

  const reload = useCallback(async () => {
    try {
      setPurges(await listPurges())
    } catch (e) {
      fail(e)
    }
  }, [])

  useEffect(() => {
    void reload()
    getPurgeDelay().then((d) => setDelay(String(d)), fail)
  }, [reload])

  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [])

  async function act(fn: () => Promise<unknown>) {
    setError(null)
    try {
      await fn()
      await reload()
    } catch (e) {
      fail(e)
    }
  }

  return (
    <Stack spacing={2}>
      <ErrorAlert error={error} />
      <Typography variant="body2" color="text.secondary">
        {t('Module data deleted from the App Store stays recoverable until its countdown ends.')}
      </Typography>
      {purges.length === 0 ? (
        <Typography variant="body2">{t('No data deletion requested.')}</Typography>
      ) : (
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                {['Module', 'Tables', 'Rows', 'Size', 'Requested by', 'Requested at', 'Status', 'Purge in'].map((h) => (
                  <TableCell key={h}>{t(h)}</TableCell>
                ))}
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {purges.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>{p.module_name}</TableCell>
                  <TableCell>{p.tables.join(', ')}</TableCell>
                  <TableCell>{p.rows}</TableCell>
                  <TableCell>{formatBytes(p.size_bytes)}</TableCell>
                  <TableCell>{p.requested_by_email ?? '—'}</TableCell>
                  <TableCell>{when(p.requested_at)}</TableCell>
                  <TableCell>
                    {t(STATUS_LABEL[p.status])}
                    {p.status === 'failed' && p.error ? `: ${p.error}` : ''}
                  </TableCell>
                  <TableCell>
                    {p.status === 'pending' ? formatCountdown(Date.parse(p.purge_at) - Date.now()) : '—'}
                  </TableCell>
                  <TableCell>
                    {canWrite && (p.status === 'pending' || p.status === 'failed') ? (
                      <Button size="small" onClick={() => void act(() => rollbackPurge(p.id))}>
                        {t('Roll back')}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Stack direction="row" spacing={2} sx={{ alignItems: "center" }}>
        <TextField
          size="small"
          type="number"
          label={t('Delay before deletion (days)')}
          value={delay}
          disabled={!canSetDelay}
          onChange={(e) => setDelay(e.target.value)}
        />
        {canSetDelay ? (
          <Button
            variant="contained"
            onClick={() => {
              setError(null)
              setPurgeDelay(Number(delay)).then((d) => setDelay(String(d)), fail)
            }}
          >
            {t('Save')}
          </Button>
        ) : null}
      </Stack>
    </Stack>
  )
}
