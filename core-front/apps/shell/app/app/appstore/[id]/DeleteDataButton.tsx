'use client'
import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import {
  ErrorAlert,
  toApiError,
  serializeError,
  usePermission,
  useT,
  type SerializedError,
} from '@eerp/core-front'
import { getPurgeDelay, schedulePurge } from '@/lib/module-purges'

// Schedules the deletion of a deactivated module's data (module_purges,
// ADR for module state in the database). The date shown is now + the
// workspace delay; the server's purge_at is the truth once scheduled.
export function DeleteDataButton({
  name,
  displayName,
  active,
  purgeable,
  purge,
  dataPurgedAt,
  tables = [],
}: {
  name: string
  displayName: string
  active: boolean
  purgeable?: boolean
  purge?: { id: string; purge_at: string } | null
  dataPurgedAt?: string | null
  tables?: string[]
}) {
  const t = useT()
  const router = useRouter()
  const allowed = usePermission('module_purges:module_purges:write')
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState('')
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<SerializedError | null>(null)

  useEffect(() => {
    if (!open) return
    getPurgeDelay()
      .then((days) => setDate(new Date(Date.now() + days * 86_400_000).toLocaleDateString()))
      .catch(() => setDate(''))
  }, [open])

  if (!allowed || !purgeable) return null
  if (purge) {
    return (
      <Chip
        color="warning"
        label={t('Data deletion scheduled {date}').replace('{date}', new Date(purge.purge_at).toLocaleDateString())}
      />
    )
  }
  if (dataPurgedAt) return <Chip color="success" label={t('Data deleted')} />

  const confirm = () => {
    setError(null)
    startTransition(async () => {
      try {
        await schedulePurge(name)
        setOpen(false)
        router.refresh()
      } catch (e) {
        setError(serializeError(toApiError(e)))
      }
    })
  }

  const button = (
    <Button variant="outlined" color="error" disabled={active} onClick={() => setOpen(true)}>
      {t('Delete data')}
    </Button>
  )

  return (
    <Stack spacing={1} sx={{ alignItems: 'flex-end' }}>
      {active ? (
        <Tooltip title={t('Deactivate the module first.')}>
          <span>{button}</span>
        </Tooltip>
      ) : (
        button
      )}
      <Dialog open={open} onClose={() => setOpen(false)} aria-labelledby="delete-data-dialog-title">
        <DialogTitle id="delete-data-dialog-title">{t('Delete data')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('Delete the data of {module} on {date}?').replace('{module}', displayName).replace('{date}', date)}
          </DialogContentText>
          {tables.length > 0 && (
            <DialogContentText sx={{ mt: 1 }}>
              {t('Tables deleted: {tables}').replace('{tables}', tables.join(', '))}
            </DialogContentText>
          )}
          <DialogContentText sx={{ mt: 1 }}>
            {t(
              'All data stored by this module will be deleted for every company on that date. You can roll it back until then from Settings → Developer.',
            )}
          </DialogContentText>
          <ErrorAlert error={error} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>{t('Cancel')}</Button>
          <Button color="error" disabled={pending} onClick={confirm}>
            {t('Delete data')}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
