import { useEffect, useState } from 'react'
import { useRelationOps } from './relation-ops'
import { parseSchedule, type CriticalPathMode, type Schedule } from './criticality'

/** Where a pinned scope's schedule is read: `ops.get(scopeEntity, `${id}/${path}`)`. */
export interface ScheduleSource { scopeEntity: string; path: string }

/** The pinned scope's schedule, read once per pin, mode, milestone and `version` (bump it
 * after a link edit). null while off, loading or failed. */
export function useSchedule(
  source: ScheduleSource | null | undefined,
  pin: string | null,
  opts: { enabled?: boolean; milestone?: string; mode?: CriticalPathMode | ''; version?: number | string } = {},
): Schedule | null {
  const ops = useRelationOps()
  const [schedule, setSchedule] = useState<Schedule | null>(null)
  const get = ops?.get
  const { enabled = true, milestone = '', mode = '', version = 0 } = opts
  const entity = source?.scopeEntity
  const path = source?.path
  useEffect(() => {
    if (!enabled || !pin || !entity || !path || !get) {
      setSchedule(null)
      return
    }
    const q = new URLSearchParams()
    if (milestone) q.set('milestone', milestone)
    if (mode) q.set('mode', mode)
    const query = q.toString()
    let cancelled = false
    get(entity, `${pin}/${path}${query ? `?${query}` : ''}`)
      .then((res) => {
        // The relation op returns a record; a host (or a test double) may hand the payload back bare.
        if (!cancelled) setSchedule(parseSchedule((res as { body?: unknown }).body ?? res))
      })
      .catch(() => {
        if (!cancelled) setSchedule(null)
      })
    return () => {
      cancelled = true
    }
  }, [enabled, pin, entity, path, get, milestone, mode, version])
  return schedule
}

