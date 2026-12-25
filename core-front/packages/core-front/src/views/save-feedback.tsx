'use client'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { isActionError } from '../api/errors'
import { useT } from '../i18n/translate'
import { ViewBanner } from './banner'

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

/** The page's info banner (the same one settings forms show "Saved." in):
 * "Saving…" while any tracked write is in flight, then "Saved." for 2 s. */
export function SaveFeedbackHost() {
  const t = useT()
  const pending = useSaveFeedbackStore((s) => s.pending)
  const savedAt = useSaveFeedbackStore((s) => s.savedAt)
  const [dismissedSavedAt, setDismissedSavedAt] = useState<number | null>(null)
  // Each Saved gets its own window, started when it appears.
  useEffect(() => {
    if (pending > 0 || savedAt === null) return
    const timer = setTimeout(() => setDismissedSavedAt(savedAt), 2000)
    return () => clearTimeout(timer)
  }, [pending, savedAt])
  const open = pending > 0 || (savedAt !== null && savedAt !== dismissedSavedAt)
  return <ViewBanner open={open}>{pending > 0 ? t('Saving…') : t('Saved.')}</ViewBanner>
}
