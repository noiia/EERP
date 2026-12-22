'use client'
import { useState } from 'react'
import { create } from 'zustand'
import Paper from '@mui/material/Paper'
import Snackbar from '@mui/material/Snackbar'
import Typography from '@mui/material/Typography'
import { isActionError } from '../api/errors'
import { useT } from '../i18n/translate'
import { byPrefixAndName, FontAwesomeIcon } from './icons'

interface SaveFeedbackStore {
  pending: number
  savedAt: number | null
  begin(): void
  end(ok: boolean): void
}

export const useSaveFeedbackStore = create<SaveFeedbackStore>((set) => ({
  pending: 0,
  savedAt: null,
  begin: () =>
    set((s) =>
      s.pending === 0 ? { pending: 1, savedAt: null } : { pending: s.pending + 1 },
    ),
  end: (ok) =>
    set((s) => {
      const pending = Math.max(0, s.pending - 1)
      return { pending, ...(ok && pending === 0 ? { savedAt: Date.now() } : {}) }
    }),
}))

export function defaultIsFailure(result: unknown): boolean {
  if (isActionError(result)) return true
  return typeof result === 'object' && result !== null && 'ok' in result && result.ok === false
}

export async function trackSave<T>(
  run: () => Promise<T>,
  isFailure: (result: T) => boolean = defaultIsFailure,
): Promise<T> {
  useSaveFeedbackStore.getState().begin()
  try {
    const result = await run()
    useSaveFeedbackStore.getState().end(!isFailure(result))
    return result
  } catch (e) {
    useSaveFeedbackStore.getState().end(false)
    throw e
  }
}

export function SaveFeedbackHost() {
  const t = useT()
  const pending = useSaveFeedbackStore((s) => s.pending)
  const savedAt = useSaveFeedbackStore((s) => s.savedAt)
  const [dismissedSavedAt, setDismissedSavedAt] = useState<number | null>(null)
  const open = pending > 0 || (savedAt !== null && savedAt !== dismissedSavedAt)
  // Remount on the Saving… -> Saved transition so the Saved display gets its own
  // autoHide window instead of inheriting the one started by the first begin().
  const snackbarKey = pending > 0
    ? 'saving'
    : savedAt !== null
      ? `saved-${savedAt}`
      : 'idle'

  return (
    <Snackbar
      key={snackbarKey}
      open={open}
      autoHideDuration={2000}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      onClose={() => setDismissedSavedAt(savedAt)}
    >
      {open ? (
      <Paper
        elevation={6}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          pl: 1,
          pr: 1,
          py: 0.5,
          borderRadius: 2,
        }}
      >
        <Typography variant="body2" sx={{ display: 'flex', alignItems: 'center', gap: 1 }} role="status" aria-live="polite">
          {pending > 0 ? (
            t('Saving…')
          ) : (
            <>
              <FontAwesomeIcon icon={byPrefixAndName.fas['check']} size="sm" />
              {t('Saved')}
            </>
          )}
        </Typography>
      </Paper>
      ) : undefined}
    </Snackbar>
  )
}
