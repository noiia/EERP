'use client'
import { useState } from 'react'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT } from '@eerp/core-front'
import { listOutbox, retryOutbox, type OutboxMail, type OutboxStatus } from '@/lib/website-settings'
import EmptyState from '../EmptyState'

const COLORS = { pending: 'default', sent: 'success', failed: 'error' } as const

export default function OutboxTable({ initial }: { initial: OutboxMail[] }) {
  const t = useT()
  const [mails, setMails] = useState(initial)
  const [status, setStatus] = useState<OutboxStatus | ''>('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [retrying, setRetrying] = useState<string | null>(null)

  async function load(s: OutboxStatus | '') {
    setStatus(s)
    setMails(await listOutbox(s || undefined))
  }

  async function retry(id: string) {
    setErrors((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setRetrying(id)
    try {
      const res = await retryOutbox(id)
      if (!res.ok) setErrors((prev) => ({ ...prev, [id]: res.message || t('Could not retry.') }))
    } finally {
      setRetrying(null)
    }
    await load(status)
  }

  return (
    <Stack spacing={2}>
      <TextField
        select
        size="small"
        label={t('Status')}
        value={status}
        onChange={(e) => void load(e.target.value as OutboxStatus | '')}
        sx={{ maxWidth: 200 }}
      >
        <MenuItem value="">{t('All')}</MenuItem>
        <MenuItem value="pending">{t('pending')}</MenuItem>
        <MenuItem value="sent">{t('sent')}</MenuItem>
        <MenuItem value="failed">{t('failed')}</MenuItem>
      </TextField>
      <TableContainer
        sx={(theme) => ({
          overflowX: 'auto',
          bgcolor: 'background.paper',
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: '8px',
          '& .MuiTableHead-root .MuiTableCell-root': {
            backgroundColor: theme.erp?.subtle ?? theme.palette.action.hover,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          },
        })}
      >
        <Table size="small" aria-label={t('Outgoing emails')}>
          <TableHead>
            <TableRow>
              <TableCell>{t('Recipient')}</TableCell>
              <TableCell>{t('Subject')}</TableCell>
              <TableCell>{t('Status')}</TableCell>
              <TableCell>{t('Attempts')}</TableCell>
              <TableCell>{t('Last error')}</TableCell>
              <TableCell>{t('Created')}</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {mails.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} sx={{ p: 0 }}>
                  {status ? (
                    <EmptyState title={t('No matches')} helper={t('Remove the status filter to see more emails.')} />
                  ) : (
                    <EmptyState title={t('No outgoing emails.')} />
                  )}
                </TableCell>
              </TableRow>
            )}
            {mails.map((m) => (
              <TableRow key={m.id}>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{m.to_address}</TableCell>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{m.subject}</TableCell>
                <TableCell>
                  <Chip size="small" label={t(m.status)} color={COLORS[m.status]} />
                </TableCell>
                <TableCell sx={{ fontVariantNumeric: 'tabular-nums' }}>{m.attempts}</TableCell>
                <TableCell sx={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{m.last_error}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{new Date(m.created_at).toLocaleString()}</TableCell>
                <TableCell>
                  {m.status === 'failed' && (
                    <Stack spacing={0.5}>
                      <Button size="small" disabled={retrying === m.id} onClick={() => void retry(m.id)}>
                        {t('Retry')}
                      </Button>
                      {errors[m.id] && (
                        <Typography role="alert" variant="caption" color="error" sx={{ overflowWrap: 'anywhere' }}>
                          {errors[m.id]}
                        </Typography>
                      )}
                    </Stack>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Stack>
  )
}
