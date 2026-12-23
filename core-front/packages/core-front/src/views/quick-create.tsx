'use client'
import { useState, type ReactNode } from 'react'
import type { EntityListOptions } from '../api/list-options'
import type { KanbanColumnsConfig } from '../api/view-fields'
import { usePermission } from '../auth/Can'
import { moduleRegistry } from '../registry'
import type { KanbanColumn } from './kanban-columns'
import { useRelationOps, type RelationRecord } from './relation-ops'
import { RelationCreateWizard } from './relation-widgets'

// Quick create from a Gantt row, a Calendar day or a Kanban column: a click on
// an empty spot opens the entity's own form as a dialog (the relation
// wizard), pre-filled from where the user clicked plus the many2one values the
// list is scoped to (a project's task list → that project); the created record
// is handed back so the view shows it in place.

/** The view's scope (`filter[col]=<id>`) as many2one values of the entity's form. */
export function scopePreset(entity: string, scope: EntityListOptions | undefined): Record<string, unknown> {
  const fields = moduleRegistry.formDescriptorFor(entity)?.fields ?? []
  const preset: Record<string, unknown> = {}
  for (const f of fields) {
    const value = scope?.filter?.[f.name]
    if (typeof value === 'string' && value && f.type === 'relation' && f.relation?.kind === 'many2one') {
      preset[f.name] = value
    }
  }
  return preset
}

export function useQuickCreate(
  entity: string,
  scope: EntityListOptions | undefined,
  onCreated: (record: RelationRecord) => void,
): { canCreate: boolean; open: (at: Record<string, unknown>) => void; dialog: ReactNode } {
  const ops = useRelationOps()
  const canWrite = usePermission(`${entity}:${entity}:write`)
  const [preset, setPreset] = useState<Record<string, unknown> | null>(null)
  const canCreate = Boolean(ops) && canWrite
  return {
    canCreate,
    open: (at) => {
      if (canCreate) setPreset({ ...scopePreset(entity, scope), ...at })
    },
    dialog:
      ops && preset ? (
        <RelationCreateWizard
          rel={{ entity, kind: 'many2one' }}
          ops={ops}
          preset={preset}
          onClose={() => setPreset(null)}
          onCreated={onCreated}
        />
      ) : null,
  }
}

/** The status value a Kanban column's empty-zone entry opens with: the
 * column key for plain selection columns, the single stage id for a scoped
 * many2one column, and nothing for a merged many2one column (several
 * scopes' stages share it, so the form leaves the status to the user). */
export function columnStatus(config: KanbanColumnsConfig | undefined, column: KanbanColumn | null): string | undefined {
  if (!column) return undefined
  if (!config) return column.key
  return column.stages.length === 1 ? column.stages[0]!.id : undefined
}

/** The preset a Kanban column's entry opens with, mouse or keyboard alike. */
export function columnPreset(statusField: string, status: string | undefined): Record<string, unknown> {
  return status === undefined ? {} : { [statusField]: status }
}

/** A click that landed on the view's own background, not on a card, bar or control. */
export function isEmptyZoneClick(event: React.MouseEvent): boolean {
  const target = event.target as Element
  return !target.closest('.MuiCard-root, button, a, input, [role="button"], [data-no-quick-create]')
}
