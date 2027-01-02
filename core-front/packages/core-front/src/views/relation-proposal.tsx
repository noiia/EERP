'use client'
import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Paper from '@mui/material/Paper'
import Snackbar from '@mui/material/Snackbar'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n/translate'
import { byPrefixAndName, FontAwesomeIcon } from './icons'

// A proposal at the bottom of the screen that goes away on its own: a manually typed
// dependency the Gantt would retype is never changed without Apply. The bar under the
// message shows the time left, draining from right to left; hovering it stops the
// countdown, and leaving without a click starts the full duration again.

export const PROPOSAL_MS = 10_000
const TICK_MS = 100

export function RelationProposal({
  message,
  onApply,
  onClose,
}: {
  message: string
  /** Applies the proposal; the banner closes once it settles. */
  onApply: () => Promise<unknown> | void
  /** Called when the banner goes away without Apply (time out or dismiss). */
  onClose: () => void
}) {
  const t = useT()
  const [left, setLeft] = useState(PROPOSAL_MS)
  const [paused, setPaused] = useState(false)
  const [busy, setBusy] = useState(false)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // The time left when a countdown run starts (a run restarts only on pause/resume).
  const leftRef = useRef(left)
  leftRef.current = left

  useEffect(() => {
    if (paused || busy) return
    const started = Date.now()
    const from = leftRef.current
    const id = setInterval(() => {
      const rest = Math.max(from - (Date.now() - started), 0)
      setLeft(rest)
      if (rest === 0) {
        clearInterval(id)
        closeRef.current()
      }
    }, TICK_MS)
    return () => clearInterval(id)
  }, [paused, busy])

  const apply = () => {
    setBusy(true)
    Promise.resolve(onApply()).finally(() => closeRef.current())
  }
  const seconds = Math.ceil(left / 1000)
  return (
    <Snackbar open anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
      <Paper
        elevation={6}
        data-testid="relation-proposal"
        onPointerEnter={() => setPaused(true)}
        onPointerLeave={() => {
          // Leaving without a click: the full duration again.
          setLeft(PROPOSAL_MS)
          setPaused(false)
        }}
        sx={{ borderRadius: '8px', minWidth: 320, overflow: 'hidden' }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 2, pr: 1, py: 0.5 }}>
          <Typography variant="body2" sx={{ flexGrow: 1 }} role="status">
            {message}
          </Typography>
          <Button size="small" variant="contained" disabled={busy} onClick={apply}>
            {t('Apply')}
          </Button>
          <IconButton size="small" aria-label={t('Dismiss')} disabled={busy} onClick={() => closeRef.current()}>
            <FontAwesomeIcon icon={byPrefixAndName.fas['xmark']} size="sm" />
          </IconButton>
        </Box>
        <Box
          role="progressbar"
          aria-label={paused ? t('Paused') : t('{n} seconds left').replace('{n}', String(seconds))}
          aria-valuemin={0}
          aria-valuemax={PROPOSAL_MS / 1000}
          aria-valuenow={seconds}
          sx={{ height: 4, bgcolor: 'action.hover' }}
        >
          {/* Anchored left, so the bar drains from right to left. */}
          <Box
            data-testid="relation-proposal-bar"
            sx={{ height: '100%', bgcolor: 'primary.main', transition: `width ${TICK_MS}ms linear` }}
            style={{ width: `${(left / PROPOSAL_MS) * 100}%` }}
          />
        </Box>
      </Paper>
    </Snackbar>
  )
}
