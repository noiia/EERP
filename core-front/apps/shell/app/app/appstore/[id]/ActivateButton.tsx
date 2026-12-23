'use client'
import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import Tooltip from '@mui/material/Tooltip'
import {
  ErrorAlert,
  toApiError,
  serializeError,
  useRecentlyChangedStore,
  usePermission,
  useT,
  type SerializedError,
} from '@eerp/core-front'
import { setModuleActive } from '@/lib/module-actions'

// The ONE write affordance on the App Store's form (docs/roadmaps/
// app-store.md, decision #6) — host chrome rendered BESIDE the generic,
// entirely read-only LayoutForm, never inside it (CreateBar's exact
// posture). Its own Server Action, entirely independent of the record
// form's store/commit — every field on this form is readOnly, so that path
// never fires regardless. Optimistic flip + revert-and-ErrorAlert, the same
// posture use-optimistic-field-move.ts established for Kanban/Calendar.
//
// The write is now LIVE: PUT /api/v1/modules/:id flips the backend's runtime
// active-gate before it even writes module.json (internal/module/
// runtime.go), so there is nothing to tell the operator to come back for —
// no more "requires restart" notice.
//
// Deactivating a module also deactivates every active module depending on it,
// and activating one also activates every inactive module it depends on (the
// backend does both in the same call). activeDependents / inactiveDependencies
// list them, and a confirm dialog names them before anything changes.
export function ActivateButton({
  name,
  active,
  purgePending = false,
  displayName = name,
  activeDependents = [],
  inactiveDependencies = [],
  compact = false,
}: {
  name: string
  active: boolean
  purgePending?: boolean
  displayName?: string
  activeDependents?: { name: string; display_name?: string }[]
  inactiveDependencies?: { name: string; display_name?: string }[]
  /** A switch instead of a button: the App Store list's per-row toggle. */
  compact?: boolean
}) {
  const t = useT()
  const router = useRouter()
  const allowed = usePermission('modules:modules:write')
  const [pending, startTransition] = useTransition()
  const [optimisticActive, setOptimisticActive] = useState(active)
  const [error, setError] = useState<SerializedError | null>(null)
  const [confirming, setConfirming] = useState(false)
  const markChanged = useRecentlyChangedStore((s) => s.markChanged)

  // Hidden entirely without the permission — CreateBar's posture, not a
  // disabled affordance (the hooks above still run unconditionally either way).
  // The list's switch stays, disabled: there it is also the state display.
  if (!allowed && !compact) return null

  // Mirrors the backend's self-protection: the store must not brick its own UI.
  const selfProtected = name === 'appstore' && optimisticActive

  // The modules the click changes too, in the direction it goes.
  const carried = optimisticActive ? activeDependents : inactiveDependencies

  const toggle = () => {
    setConfirming(false)
    const next = !optimisticActive
    setError(null)
    setOptimisticActive(next)
    startTransition(async () => {
      try {
        const result = await setModuleActive(name, next)
        setOptimisticActive(result.active)
        markChanged(name)
        router.refresh()
      } catch (e) {
        setOptimisticActive(!next)
        setError(serializeError(toApiError(e)))
      }
    })
  }

  const onClick = () => (carried.length > 0 ? setConfirming(true) : toggle())
  const button = compact ? (
    <Switch
      checked={optimisticActive}
      disabled={!allowed || pending || selfProtected || (purgePending && !optimisticActive)}
      onChange={onClick}
      slotProps={{ input: { 'aria-label': `${t('Active')}: ${displayName}` } }}
    />
  ) : (
    <Button
      variant="contained"
      color={optimisticActive ? 'error' : 'primary'}
      disabled={pending || selfProtected || (purgePending && !optimisticActive)}
      onClick={onClick}
    >
      {optimisticActive ? t('Deactivate') : t('Activate')}
    </Button>
  )

  return (
    <Stack spacing={1} sx={{ alignItems: 'flex-end' }}>
      {selfProtected || purgePending ? (
        <Tooltip
          title={
            selfProtected ? t('The App Store cannot deactivate itself.') : t('Data deletion is scheduled for this module.')
          }
        >
          <span>{button}</span>
        </Tooltip>
      ) : (
        button
      )}
      <ErrorAlert error={error} />
      <Dialog open={confirming} onClose={() => setConfirming(false)} aria-labelledby="activate-dialog-title">
        <DialogTitle id="activate-dialog-title">{optimisticActive ? t('Deactivate') : t('Activate')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {(optimisticActive
              ? t('Deactivating {module} also deactivates the modules that depend on it:')
              : t('Activating {module} also activates the modules it depends on:')
            ).replace('{module}', displayName)}
          </DialogContentText>
          <ul style={{ overflowWrap: 'anywhere' }}>
            {carried.map((d) => (
              <li key={d.name} style={{ overflowWrap: 'anywhere' }}>
                {d.display_name || d.name}
              </li>
            ))}
          </ul>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirming(false)}>{t('Cancel')}</Button>
          <Button color={optimisticActive ? 'error' : 'primary'} onClick={toggle}>
            {optimisticActive ? t('Deactivate all') : t('Activate all')}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
