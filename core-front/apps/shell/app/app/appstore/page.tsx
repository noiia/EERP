import Container from '@mui/material/Container'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { ErrorAlert, layout, T, type ViewDescriptor } from '@eerp/core-front'
import {
  createServerApiClient,
  moduleRegistry,
  serializeError,
  solidIcon,
  toApiError,
} from '@eerp/core-front/server'
// Side-effect import: registers every module's FrontModule (see [id]/page.tsx).
import '@/generated/generated-modules'
import { requireAuth } from '@/lib/session'
import { AppStoreCatalog, type CatalogModule } from './AppStoreCatalog'

// Hand-built like [id]/page.tsx (the catch-all can't hand a client renderer a
// per-row control): the generic catalog, each row with its Active switch.
export default async function AppStorePage() {
  await requireAuth('/appstore')
  const descriptor = moduleRegistry.buildRegistry().get('/appstore')?.descriptor as
    | ViewDescriptor<CatalogModule>
    | undefined

  let modules: CatalogModule[] = []
  let error: ReturnType<typeof serializeError> | null = null
  try {
    const raw = await createServerApiClient().list<CatalogModule>('modules')
    // Go's /api/v1/modules returns raw module.json keys, including menu_icon
    // for non-app modules (auth, cron, payment_stripe, reportlayout, ...).
    modules = raw.map((m) => {
      const iconDef = solidIcon(typeof m.menu_icon === 'string' ? m.menu_icon : undefined)
      return iconDef ? { ...m, icon: iconDef } : m
    })
  } catch (e) {
    error = serializeError(toApiError(e))
  }

  const catalogKey = modules
    .map(
      (m) =>
        `${m.id}:${m.active}:${m.purge?.id ?? ''}:${m.active_dependents?.length ?? 0}:${m.inactive_dependencies?.length ?? 0}`,
    )
    .join('|')

  return (
    <Container
      maxWidth={false}
      disableGutters
      sx={{ maxWidth: layout.hubMaxWidth, width: '100%', mx: 'auto' }}
    >
      <Stack spacing={3}>
        <Typography variant="h4" component="h1">
          <T text="Appstore" />
        </Typography>
        <ErrorAlert error={error} />
        {descriptor && !error ? (
          // Keyed on reload-sensitive state (not full JSON with SVG icon paths):
          // the catalog store seeds once, and a toggle can flip dependents after router.refresh().
          <AppStoreCatalog key={catalogKey} descriptor={descriptor} modules={modules} />
        ) : null}
      </Stack>
    </Container>
  )
}
