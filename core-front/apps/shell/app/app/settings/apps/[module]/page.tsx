import Container from '@mui/material/Container'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { hasPermission } from '@eerp/core-front'
import { createServerApiClient, toApiError } from '@eerp/core-front/server'
import { getEffectivePermissions, requireAuth } from '@/lib/session'
import { activeModuleNames } from '@/lib/module-state'
import { getEntityViewFields } from '@/lib/view-fields'
import { getEntityChatterVisibility } from '@/lib/chatter-visibility'
import { getModulePictureSize } from '@/lib/app-settings'
import FormatSettings from '@/components/FormatSettings'
import PictureSizeSettings from '@/components/PictureSizeSettings'
import ViewsSettings, { type ViewEntityRow } from '@/components/ViewsSettings'
import ChatterSettings, { type ChatterEntityRow } from '@/components/ChatterSettings'
import StatusBarSettings, { type StatusBarEntityRow } from '@/components/StatusBarSettings'
import { getEntityStatusBarConfig } from '@/lib/status-bar-config'
import EventSettings from '@/components/EventSettings'
import { getEventSettings } from '@/lib/event-settings'
import PropertyManagementSettings from '@/components/PropertyManagementSettings'
import WarehouseSettings from '@/components/WarehouseSettings'
import { getWarehouseSettings } from '@/lib/warehouse-settings'
import { getPropertyManagementSettings } from '@/lib/propertymanagement-settings'
import { ReceiptPreview } from '@/pos/ui/ReceiptPreview'
import type { MarketRow } from '@/pos/ui/PosMarkets'
// Side-effect import: registers every discovered module's FrontModule into
// the shared registry before enumerating its tree views (mirrors
// Settings -> Views' own page, which this one replaces).
import '@/generated/generated-modules'
import { formViewEntities, treeViewEntities } from '../../views/registry'

// Settings -> Apps -> :module: one app's own settings form. `module === 'base'`
// is a reserved, synthetic slug (not a real installed module) for the
// workspace-wide defaults every app inherits unless it overrides them — see
// app/settings/apps/page.tsx's pinned Base row.
//
// This is where Views (Kanban/Calendar field picker) and Formats — previously
// their own standalone Settings Hub pages — are internalized: Format only
// makes sense at the Base level (there's no per-app override for it yet), and
// Views is naturally per-entity, so each app's page shows just the entities
// IT registered (treeViewEntities() already tags each row with its owning
// module — same registry read Settings -> Views used, just filtered).

export default async function AppSettingsPage({ params }: { params: Promise<{ module: string }> }) {
  const { module } = await params
  await requireAuth(`/settings/apps/${module}`)
  const permissions = await getEffectivePermissions()
  const canEditPictureSize = hasPermission(permissions, 'settings:apps:write')

  const isBase = module === 'base'
  const [initialOverride, base] = await Promise.all([
    getModulePictureSize(module),
    isBase ? Promise.resolve(null) : getModulePictureSize('base'),
  ])

  let displayName = module
  if (!isBase) {
    try {
      const record = await createServerApiClient().get<{ display_name: string }>('modules', module)
      displayName = record.display_name
    } catch (e) {
      toApiError(e) // degrade to the raw slug rather than failing the page
    }
  } else {
    displayName = 'Base'
  }

  // Sibling Containers rather than one shared wrapper: FormatSettings and
  // ViewsSettings are reused UNCHANGED from their old standalone pages, each
  // already bringing its own `Container` — nesting a second
  // Container around them would double their horizontal padding.
  return (
    <>
      <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pt: 6, pb: isBase ? 0 : 6 }}>
        <Stack spacing={4}>
          {/* The module's own display_name is DATA, never translated — same
              split as a catalog row's own title ("Base" is UI chrome, but
              this page is a Server Component with no t() available). */}
          <Typography variant="h4" component="h1">
            {displayName}
          </Typography>
          {!isBase ? (
            <PictureSizeSettings
              module={module}
              canEdit={canEditPictureSize}
              initialOverride={initialOverride}
              base={base}
            />
          ) : null}
        </Stack>
      </Container>

      {isBase ? (
        <>
          <FormatSettings canEdit={hasPermission(permissions, 'settings:format:write')} />
          <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', py: 6 }}>
            <PictureSizeSettings
              module={module}
              canEdit={canEditPictureSize}
              initialOverride={initialOverride}
              base={base}
            />
          </Container>
        </>
      ) : (
        <>
          {module === 'event' && (
            <EventSettingsSection canEdit={hasPermission(permissions, 'settings:events:write')} />
          )}
          {module === 'warehouse' && (
            <WarehouseSettingsSection
              canEdit={hasPermission(permissions, 'settings:warehouse:write')}
            />
          )}
          {module === 'propertymanagement' && (
            <PropertyManagementSettingsSection
              canEdit={hasPermission(permissions, 'settings:propertymanagement:write')}
            />
          )}
          {module === 'pos' && hasPermission(permissions, 'pos:markets:read') && (
            <PosReceiptSection />
          )}
          <ViewsSettingsSection
            module={module}
            canEdit={hasPermission(permissions, 'settings:views:write')}
          />
        </>
      )}
    </>
  )
}

// The Event app's own workspace settings (reminders) — apps with settings
// beyond views/pictures get a plain module check here.
async function EventSettingsSection({ canEdit }: { canEdit: boolean }) {
  const settings = await getEventSettings()
  if (!settings) return null
  return (
    <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
      <EventSettings initial={settings} canEdit={canEdit} />
    </Container>
  )
}

// The warehouse app's own workspace settings (product references).
async function WarehouseSettingsSection({ canEdit }: { canEdit: boolean }) {
  const settings = await getWarehouseSettings()
  if (!settings) return null
  return (
    <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
      <WarehouseSettings initial={settings} canEdit={canEdit} />
    </Container>
  )
}

// The Point of Sale app's receipt preview: what each market's till prints.
async function PosReceiptSection() {
  let markets: MarketRow[] = []
  try {
    markets = await createServerApiClient().list<MarketRow>('pos_market', { order: 'name' })
  } catch (e) {
    toApiError(e) // no market list: the preview says there is none to show
  }
  return (
    <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
      <ReceiptPreview markets={markets} />
    </Container>
  )
}

// The Property management app's own workspace settings (rent receipt PDFs).
async function PropertyManagementSettingsSection({ canEdit }: { canEdit: boolean }) {
  const settings = await getPropertyManagementSettings()
  if (!settings) return null
  return (
    <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
      <PropertyManagementSettings initial={settings} canEdit={canEdit} />
    </Container>
  )
}

async function ViewsSettingsSection({ module, canEdit }: { module: string; canEdit: boolean }) {
  const active = await activeModuleNames()

  const treeEntities = treeViewEntities().filter((e) => e.module === module && active.has(e.module))
  const rows: ViewEntityRow[] = await Promise.all(
    treeEntities.map(async (e) => ({ ...e, config: await getEntityViewFields(e.entity) })),
  )

  const formEntities = formViewEntities().filter((e) => e.module === module && active.has(e.module))
  const chatterRows: ChatterEntityRow[] = await Promise.all(
    formEntities.map(async (e) => ({
      entity: e.entity,
      moduleDefault: e.showChatterDefault,
      config: await getEntityChatterVisibility(e.entity),
    })),
  )

  const statusBarRows: StatusBarEntityRow[] = await Promise.all(
    formEntities
      .filter((e) => e.statusBarField !== undefined)
      .map(async (e) => ({
        entity: e.entity,
        moduleField: e.statusBarField as string,
        fields: e.selectionFields,
        config: await getEntityStatusBarConfig(e.entity),
      })),
  )

  return (
    <>
      <ViewsSettings rows={rows} canEdit={canEdit} />
      {statusBarRows.length > 0 ? (
        <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
          <StatusBarSettings rows={statusBarRows} canEdit={canEdit} />
        </Container>
      ) : null}
      {chatterRows.length > 0 ? (
        <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
          <ChatterSettings rows={chatterRows} canEdit={canEdit} />
        </Container>
      ) : null}
    </>
  )
}
