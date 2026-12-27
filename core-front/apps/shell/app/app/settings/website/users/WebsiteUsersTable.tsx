'use client'
import { useRef, useState } from 'react'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT } from '@eerp/core-front'
import { updateWebsiteUser, type WebsiteUser } from '@/lib/website-settings'
import EmptyState from '../EmptyState'

export default function WebsiteUsersTable({ initial }: { initial: WebsiteUser[] }) {
  const t = useT()
  const [users, setUsers] = useState(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // Value before the first edit of a field, so a denied save can restore it
  // instead of leaving a value on screen that was never stored.
  const previous = useRef<Record<string, unknown>>({})

  async function patch(id: string, p: Parameters<typeof updateWebsiteUser>[1], field?: 'name' | 'phone') {
    const key = field ? `${id}:${field}` : undefined
    const prev = key ? previous.current[key] : undefined
    if (key) delete previous.current[key]
    const res = await updateWebsiteUser(id, p)
    if (!res.ok) {
      setErrors((prevErrors) => ({ ...prevErrors, [id]: res.message || t('Could not save.') }))
      if (field && prev !== undefined) {
        setUsers((prevUsers) => prevUsers.map((u) => (u.id === id ? { ...u, [field]: prev } : u)))
      }
      return
    }
    setErrors((prevErrors) => {
      const next = { ...prevErrors }
      delete next[id]
      return next
    })
    setUsers((prevUsers) => prevUsers.map((u) => (u.id === id ? { ...u, ...p } : u)))
  }
  const edit = (id: string, k: 'name' | 'phone', v: string) => {
    const key = `${id}:${k}`
    if (!(key in previous.current)) {
      previous.current[key] = users.find((u) => u.id === id)?.[k]
    }
    setErrors((prevErrors) => {
      const next = { ...prevErrors }
      delete next[id]
      return next
    })
    setUsers((prevUsers) => prevUsers.map((u) => (u.id === id ? { ...u, [k]: v } : u)))
  }

  return (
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
      <Table size="small" aria-label={t('Website users')}>
        <TableHead>
          <TableRow>
            <TableCell>{t('Email')}</TableCell>
            <TableCell>{t('Name')}</TableCell>
            <TableCell>{t('Phone')}</TableCell>
            <TableCell>{t('Created')}</TableCell>
            <TableCell>{t('Verified')}</TableCell>
            <TableCell>{t('Disabled')}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {users.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} sx={{ p: 0 }}>
                <EmptyState title={t('No website users yet.')} />
              </TableCell>
            </TableRow>
          )}
          {users.map((u) => (
            <TableRow key={u.id}>
              <TableCell sx={{ overflowWrap: 'anywhere' }}>{u.email}</TableCell>
              <TableCell sx={{ minWidth: 140 }}>
                <TextField size="small" variant="standard" value={u.name} sx={{ width: '100%', minWidth: 0 }} onChange={(e) => edit(u.id, 'name', e.target.value)} onBlur={() => void patch(u.id, { name: u.name }, 'name')} />
              </TableCell>
              <TableCell sx={{ minWidth: 140 }}>
                <TextField size="small" variant="standard" value={u.phone} sx={{ width: '100%', minWidth: 0 }} onChange={(e) => edit(u.id, 'phone', e.target.value)} onBlur={() => void patch(u.id, { phone: u.phone }, 'phone')} />
              </TableCell>
              <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{new Date(u.created_at).toLocaleDateString()}</TableCell>
              <TableCell>{u.email_verified ? t('Yes') : t('No')}</TableCell>
              <TableCell>
                <Stack spacing={0.5}>
                  <Switch checked={u.disabled} onChange={(e) => void patch(u.id, { disabled: e.target.checked })} slotProps={{ input: { 'aria-label': t('Disabled') } }} />
                  {errors[u.id] && (
                    <Typography role="alert" variant="caption" color="error" sx={{ overflowWrap: 'anywhere' }}>
                      {errors[u.id]}
                    </Typography>
                  )}
                </Stack>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
