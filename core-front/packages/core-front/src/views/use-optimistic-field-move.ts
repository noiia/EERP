import { useEffect, useState } from 'react'
import { toApiError, type SerializedError } from '../api/errors'
import { trackSave } from './save-feedback'
import type { EntityActions, HasId } from './stores'

// Shared drag-to-update mechanics for Kanban (Phase 2) and Calendar (Phase 3)
// of docs/roadmaps/list-view-modes.md: both move a record by PATCHing ONE
// field through the entity's existing update Server Action — the same one
// FormRenderer's Save calls — optimistically, reverting on a rejected write.
// Written once here so Calendar reuses Kanban's logic instead of duplicating it.

export interface OptimisticFieldMove<T extends HasId> {
  /** The working record set: initialData, plus any in-flight optimistic edits. */
  records: T[]
  /** The last rejected move's error, or null. Cleared at the start of the next move. */
  error: SerializedError | null
  /**
   * Set `field` to `value` on the record `id`, optimistically, then PATCH it
   * via `actions.update`. A no-op if the record already holds that value. On
   * rejection (permission, a `states.required` block, ...) the record reverts
   * to its prior value and `error` is set — the same failure mode a form's
   * Save has, because this is a real write, not a display trick.
   */
  moveField: (id: string, value: unknown) => Promise<boolean>
  /** moveField for several fields at once (one PATCH, one revert) — Gantt's
   * bar move shifts its start and end together. */
  /** Resolves true once the write landed (or had nothing to change), false when it was refused. */
  moveFields: (id: string, patch: Record<string, unknown>) => Promise<boolean>
  /** Shows a record just created from the view (quick-create) without a reload. */
  addRecord: (record: T) => void
}

export function useOptimisticFieldMove<T extends HasId>(
  initialData: T[],
  actions: EntityActions<T>,
  field: string,
): OptimisticFieldMove<T> {
  const [records, setRecords] = useState(initialData)
  const [error, setError] = useState<SerializedError | null>(null)

  // The server re-seeds initialData on every load (a fresh navigation, or a
  // revalidated Server Action elsewhere reflecting through this page); local
  // optimistic edits only need to survive until that authoritative data lands.
  useEffect(() => {
    setRecords(initialData)
  }, [initialData])

  async function moveFields(id: string, patch: Record<string, unknown>) {
    const record = records.find((r) => r.id === id) as Record<string, unknown> | undefined
    if (!record) return false
    if (Object.entries(patch).every(([k, v]) => (record[k] ?? null) === (v ?? null))) return true
    // Restore only this record's patched fields: another record's concurrent write stays.
    const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, record[k]]))
    setError(null)
    setRecords((rs) => rs.map((r) => (r.id === id ? ({ ...r, ...patch } as T) : r)))
    try {
      await trackSave(() => actions.update(id, patch as Partial<T>))
      return true
    } catch (e) {
      setRecords((rs) => rs.map((r) => (r.id === id ? ({ ...r, ...previous } as T) : r)))
      const err = toApiError(e)
      setError({ code: err.code, message: err.message, requestId: err.requestId })
      return false
    }
  }

  const moveField = (id: string, value: unknown) => moveFields(id, { [field]: value })

  const addRecord = (record: T) =>
    setRecords((rs) => (rs.some((r) => r.id === record.id) ? rs : [...rs, record]))

  return { records, error, moveField, moveFields, addRecord }
}
