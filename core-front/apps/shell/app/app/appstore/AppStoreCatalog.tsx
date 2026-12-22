'use client'
import { CatalogRenderer, type ViewDescriptor } from '@eerp/core-front'
import { ActivateButton } from './[id]/ActivateButton'

export type CatalogModule = {
  id: string
  display_name: string
  active: boolean
  purge?: { id: string; purge_at: string } | null
  active_dependents?: { name: string; display_name?: string }[]
  inactive_dependencies?: { name: string; display_name?: string }[]
} & Record<string, unknown>

// The generic catalog plus one Active switch per row — the same toggle (and
// dependents confirm dialog) as the module form's Activate button.
export function AppStoreCatalog({
  descriptor,
  modules,
}: {
  descriptor: ViewDescriptor<CatalogModule>
  modules: CatalogModule[]
}) {
  return (
    <CatalogRenderer
      descriptor={descriptor}
      initialData={modules}
      rowAction={(m) => (
        <ActivateButton
          compact
          name={m.id}
          displayName={m.display_name}
          active={m.active}
          purgePending={!!m.purge}
          activeDependents={m.active_dependents}
          inactiveDependencies={m.inactive_dependencies}
        />
      )}
    />
  )
}
