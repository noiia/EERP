import { notFound } from 'next/navigation'
import Box from '@mui/material/Box'
import Container from '@mui/material/Container'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { EntityViewServer } from '@eerp/core-front/server'
import { layout, T, type EntityActions, type ViewDescriptor } from '@eerp/core-front'
// Side-effect import: registers every discovered module's FrontModule into the shared
// registry before we resolve the route. Regenerated at build time (gitignored).
import '@/generated/generated-modules'
import { activeModuleNames } from '@/lib/module-state'
import { requireAuth } from '@/lib/session'
import { createRecord, recordAction, removeRecord, restoreRecord, updateRecord } from './actions'
import {
  dashboardListViews,
  modulePageTitle,
  modulePathFromSegments,
  resolveModuleRoute,
} from './resolve'

// The view engine dispatches dynamically off the descriptor, so records are opaque
// here — the minimal HasId shape is all the engine needs at this boundary.
type AnyRecord = { id: string } & Record<string, unknown>

interface ModulePageProps {
  params: Promise<{ module?: string[] }>
}

export default async function ModulePage({ params }: ModulePageProps) {
  const { module: segments = [] } = await params

  // RequireAuth: module routes require a session (anon -> /login). Fine-grained
  // permission authorization is enforced by Go on every data call (the route's
  // descriptor permission re-enters the frontend gate once permissions are exposed).
  await requireAuth(modulePathFromSegments(segments))

  const match = resolveModuleRoute(segments)
  if (!match) notFound()
  const { route, params: routeParams } = match

  // Discovery now compiles every module's routes regardless of module.json
  // `active` (docs/roadmaps/app-store.md, live lifecycle) — a deactivated
  // module's route still exists in the running build, so it's blocked HERE,
  // from the live Go-sourced active state, the same one gates the module's
  // API access on the backend.
  const active = await activeModuleNames()
  if (!active.has(route.module)) notFound()

  const { entity } = route.descriptor
  // Bound Server Actions are serializable references the client form store can call.
  const actions = {
    create: createRecord.bind(null, entity),
    update: updateRecord.bind(null, entity),
    remove: removeRecord.bind(null, entity),
    restore: restoreRecord.bind(null, entity),
    action: recordAction.bind(null, entity),
  } as unknown as EntityActions<AnyRecord>

  // A dashboard rolls the owning module's list views into count blocks; other views ignore this.
  const listViews =
    route.descriptor.viewType === 'dashboard' ? dashboardListViews(route.module) : undefined

  const isForm = route.descriptor.viewType === 'form'
  const isTree = route.descriptor.viewType === 'tree'

  return (
    // maxWidth={false}: RootLayout's pageInsetX/pageInsetY (10% of the viewport per
    // axis) is already the page's width bound — MUI's own default "lg" (1200px) cap
    // would just re-narrow list/kanban/calendar/graph views a second time, wasting
    // the space the inset was meant to hand them. Forms don't need this override:
    // FormRenderer self-limits to layout.formMaxWidth regardless of the container.
    // pt: 0 for tree AND form views — RootLayout's own pageInsetY already pads above
    // this Container, and stacking this Container's py on top of it left a top gap
    // that read as oversized: on a list view's compact title row + mode switcher, and
    // on a form's own top toolbar (Save/Reset/status), which renders its own chrome
    // right at the Card's top edge with no title row above it. Dashboards/catalog
    // (which DO render a title row here) keep the full py.
    // A form ALSO cancels RootLayout's own pageInsetY top padding (negative margin
    // exactly offsetting it, plus a flat 20px back) — its toolbar (Save/Reset/
    // status/the record stepper) IS the page's top chrome, so it should sit close
    // to flush, not float in the same 5vh gap every other view keeps above its
    // own title/content.
    <Container
      maxWidth={false}
      // erp-form-page: the layout drops the negative margin below while a page
      // banner shows (Saving…/Saved., errors), so the banner never covers the form.
      className={isForm ? 'erp-form-page' : undefined}
      sx={{
        py: 4,
        ...(route.descriptor.viewType === 'tree' || route.descriptor.viewType === 'form'
          ? { pt: 0 }
          : {}),
        // The phone inset differs (layout.tsx), so each width cancels its own.
        ...(isForm
          ? { mt: { xs: `calc(${layout.pageInsetPhone} * -1 + 20px)`, sm: `calc(${layout.pageInsetY} * -1 + 20px)` } }
          : {}),
      }}
    >
      <Stack spacing={3}>
        {/* The title is computed here (RSC) but the locale is client state, so the
            <T> leaf translates it at the client boundary. A form has no title row
            here at all: the record's own name already renders as the form's big
            title field (FORM_HEADER_ID), and the options menu (docs/adr/ADR-011)
            now renders as part of FormRenderer's own top toolbar, alongside
            Save/Reset — see renderers.tsx. A tree view ALSO renders no title row
            here: its title, search bar, and Create button all need to live on one
            row inside TreeRenderer (the search bar's state lives there), so the
            (untranslated) title text is handed to EntityViewServer instead — see
            EntityViewProps.title's doc comment. */}
        {isForm || isTree ? null : (
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
            <Typography variant="h4" component="h1">
              <T text={modulePageTitle(segments, routeParams)} />
            </Typography>
          </Box>
        )}
        <EntityViewServer
          descriptor={route.descriptor as ViewDescriptor<AnyRecord>}
          actions={actions}
          recordId={routeParams.id}
          listViews={listViews}
          module={route.module}
          title={isTree ? modulePageTitle(segments, routeParams) : undefined}
        />
      </Stack>
    </Container>
  )
}
