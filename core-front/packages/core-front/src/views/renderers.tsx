'use client'
import { formatTotal } from './total-format'
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { IntentLink } from '../intent-link'
import { erpPath } from '../navigation'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CircularProgress from '@mui/material/CircularProgress'
import IconButton from '@mui/material/IconButton'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import { useCompanyStore } from './company-store'
import { exactIfRounded, useNumberFormat } from './format-store'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import type { DataGridProps, GridColDef, GridRowSelectionModel, GridSortModel } from '@mui/x-data-grid'
import { DataGrid, GraphRenderer, InsightsRenderer, MatrixRenderer, ObsRenderer, PbsRenderer, PertRenderer, RichTreeView, RiskRenderer, WbsRenderer } from './lazy-widgets'
import type { TreeViewDefaultItemModelProperties } from '@mui/x-tree-view/models'
import { serializeError, toApiError, unwrapActions, type SerializedError } from '../api/errors'
import { useRelationLabels } from './use-relation-labels'
import {
  availableDisplayModes,
  pinnedId,
  DISPLAY_MODES,
  effectiveViewFields,
  EMPTY_VIEW_FIELDS,
  type DisplayMode,
  type ViewFieldsConfig,
} from '../api/view-fields'
import { usePermission } from '../auth/Can'
import { useT } from '../i18n/translate'
import { moduleRegistry } from '../registry'
import { useBreadcrumbStore } from './breadcrumb-store'
import { CalendarRenderer } from './calendar-renderer'
import { GanttRenderer } from './gantt-renderer'
import { CatalogRenderer } from './catalog-renderer'
import { ChatterPanel } from './chatter-panel'
import { useChatterOps } from './chatter-ops'
import {
  evaluateCondition,
  fieldLabel,
  isVirtualRelation,
  layoutFieldOrder,
  normalizeLayout,
  titleFieldName,
  type FieldDescriptor,
  type LayoutNode,
  type ViewDescriptor,
} from './descriptor'
import { CHATTER_REFRESH, useEntityRefreshStore } from './entity-refresh-store'
import { ErrorAlert } from './error-alert'
import { formatDistance } from './distance-format'
import { useUnitStore } from './unit-store'
import { useI18nStore } from '../i18n/i18n-store'
import { FormActionsMenu } from './form-actions-menu'
import { HeaderButtonContainer } from './header-button-container'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { KanbanRenderer } from './kanban-renderer'
import { useGridMetrics, usePhone } from './use-phone'
import { LayoutForm } from './layout-renderer'
import { orderLabel } from './layout-fields'
import { useListNavStore, type ListNav } from './list-nav-store'
import { SelectionBar } from './list-selection'
import { BulkEditDialog } from './bulk-edit'
import { PictureSizeProvider } from './picture-widgets'
import { AvatarWithPresence } from './presence-bubble'
import { useRecordLabelStore } from './record-label-store'
import { useRelationOps } from './relation-ops'
import { junctionColumns, relationOf, type PendingManyToMany } from './relation-widgets'
import { SearchBar } from './search-bar'
import { StatusBar } from './status-bar'
import { StatusBadge } from './status-badge'
import { BannerScope, BannerSlot, ViewBanner } from './banner'
import { FormContextProvider } from './form-context'
import { trackSave } from './save-feedback'
import { isServerSortable, orderFromSortModel, sortModelFromOrder } from './list-sort'
import { resolveStatusBar, type StatusBarConfig } from '../api/status-bar-config'
import { layout as layoutTokens, tabularNums } from './tokens'
import { useUiStore } from './ui-store'
import { ColorDot } from './color-tags'
import { isHexColor } from './palette'
import { useUndoToastStore } from './undo-toast'
import {
  createDashboardStore,
  createFormStore,
  createTreeStore,
  useFormDirty,
  useFormDraft,
  useFormError,
  type EntityActions,
  type HasId,
  type TreeNode,
  type Widget,
} from './stores'
import { useStore } from 'zustand'
import { mergeListOptions, type EntityListOptions } from '../api/list-options'

// Client renderers. Each builds its Zustand store ONCE from the descriptor +
// server-seeded initialData (no fetch on mount), then dispatches by viewType. New
// entity = a descriptor; new view type = one store factory + one renderer here +
// one server loader path. Nothing entity-specific lives in this file.

/** Shared small-screen threshold (tokens.ts) for this file's own responsive
 * bits — the Save button's icon-only mode. */
const mobileMediaQuery = `@media (min-width:${layoutTokens.mobileBreakpoint}px)` as const

export interface EntityViewProps<T extends HasId> {
  descriptor: ViewDescriptor<T>
  initialData: T[]
  /** Server Actions the form/refresh stores invoke; provided by the host. */
  actions: EntityActions<T>
  /** A load error surfaced by the server loader (plain object — RSC-serializable). */
  error?: SerializedError | null
  /** Dashboard seed + refresh (only meaningful for viewType 'dashboard'). */
  widgets?: Widget[]
  onRefresh?: () => Promise<Widget[]>
  /** Kanban status field / Calendar date field config (tree views only —
   * docs/roadmaps/list-view-modes.md). Absent/undefined behaves as
   * unconfigured (Kanban/Calendar disabled), never a render error. */
  viewFields?: ViewFieldsConfig
  /** Go's total row count for this entity (tree views only), when known —
   * Graph mode's aggregate widgets (Phase 5) use it to detect a
   * page_size-truncated `initialData` instead of silently aggregating a
   * partial set. Undefined is treated as "unknown", not "complete". */
  recordTotal?: number
  /** `recordTotal` is Go's planner estimate, not an exact count. */
  recordTotalEstimated?: boolean
  /** The boolean/picture widget's admin-configured box size (Settings ->
   * Apps, form views only), already resolved through the Base cascade by
   * loader.tsx's loadPictureSize. `null`/undefined means no admin setting at
   * any level — the widget falls back to its own widgetOptions/default. */
  pictureSize?: { width: number; height: number } | null
  /** Whether the chatter panel renders on this form (form views only),
   * already resolved (module default + admin override) by loader.tsx's
   * loadChatterVisibility via effectiveChatterVisible. Undefined (a host
   * that skips the fetch, e.g. Settings -> Users) behaves as true — chatter
   * is on by design unless something says otherwise. */
  chatterVisible?: boolean
  /** The admin's status-breadcrumb override for this form (field + steps),
   * fetched by loader.tsx only when the descriptor declares `statusBar`.
   * Undefined = no override: the module's field, every one of its options. */
  statusBarConfig?: StatusBarConfig
  /** The form's context values (ViewDescriptor.formContext), read by the
   * loader; field conditions test them as `context.<key>`. */
  formContext?: Record<string, unknown>
  /** The page title (tree views only) — passed down so TreeRenderer can put
   * it on the SAME row as the search bar and Create button instead of the
   * host page rendering a separate title row above. Untranslated source
   * text; TreeRenderer runs it through its own `useT()`, same as the host
   * page's `<T>` leaf did before. */
  title?: string
}

/** Top-level dispatcher: render a load error, otherwise the renderer for the viewType. */
export function EntityView<T extends HasId>(rawProps: EntityViewProps<T>) {
  // The bound Server Actions return failures as values (settleAction) — the
  // only way Go's code/message/fields/request id survive a production build.
  // Unwrapped once here, so every renderer below keeps plain try/catch.
  const actions = useMemo(() => unwrapActions(rawProps.actions), [rawProps.actions])
  const props = { ...rawProps, actions }
  if (props.error) return <ErrorAlert error={props.error} />
  switch (props.descriptor.viewType) {
    case 'form':
      return <FormRenderer {...props} />
    case 'tree':
      return <TreeRenderer {...props} />
    case 'dashboard':
      return <DashboardRenderer {...props} />
    case 'catalog':
      return <CatalogRenderer descriptor={props.descriptor} initialData={props.initialData} />
  }
}

// --- create affordance (tree views) ---

/**
 * The Create button for tree (list) views — dashboards and forms deliberately
 * offer none. Default-closed: it renders only when the descriptor declares BOTH
 * formPath and createPermission AND the session's role-derived permissions grant
 * it (the client mirror — display gating only, Go re-authorizes the POST).
 * Navigates to the empty form (formPath with ':id' → 'new'); the form store
 * creates on commit since the draft has no id. The list URL's filter[<col>]
 * params ride along, so the new form starts linked to the record the list is
 * scoped to (newFormSeed).
 *
 * Exported so a host page can place it inline on its own title row (right
 * side) next to the tree view — most host pages (e.g. Settings -> Users)
 * still do this themselves. The one exception is the module catch-all route
 * (`apps/shell/app/[...module]/page.tsx`), which instead passes `title`
 * to `EntityViewProps` and lets `TreeRenderer` render title + search bar +
 * this button together on one row (the search bar's state has to live in
 * that renderer, so the row does too) — a host page that already renders its
 * own title+CreateBar row must NOT also pass `title`, or the button doubles.
 */
export function CreateBar<T extends HasId>({ descriptor }: { descriptor: ViewDescriptor<T> }) {
  const t = useT()
  const router = useRouter()
  const { formPath, createPermission } = descriptor
  // The hook runs unconditionally (rules of hooks); '' never matches a grant.
  const allowed = usePermission(createPermission ?? '')
  const searchParams = useSearchParams()
  const phone = usePhone()
  if (!formPath || !createPermission || !allowed) return null
  const filters = new URLSearchParams()
  searchParams?.forEach((value, key) => {
    if (key.startsWith('filter[')) filters.append(key, value)
  })
  const query = filters.size > 0 ? `?${filters.toString()}` : ''
  return (
    <Box sx={{ display: 'flex', justifyContent: 'flex-end', minWidth: 0 }}>
      <Button
        variant="contained"
        sx={phone ? { minHeight: 40, minWidth: 0, whiteSpace: 'normal' } : undefined}
        onClick={() => router.push(erpPath(formPath.replace(':id', 'new')) + query)}
      >
        {t('Create')}
      </Button>
    </Box>
  )
}

// --- form ---

/**
 * A new record's starting values from the URL's filter[<col>]=<id> (CreateBar
 * forwards its list's): many2one fields only — an id is unambiguous, while
 * other filters (`filter[active]=true`) are text that may not match the type.
 */
export function newFormSeed<T extends HasId>(
  descriptor: ViewDescriptor<T>,
  params: Pick<URLSearchParams, 'get'> | null,
): Partial<T> {
  const seed: Record<string, unknown> = {}
  for (const f of descriptor.fields) {
    const value = params?.get(`filter[${f.name}]`)
    if (value && f.type === 'relation' && f.relation?.kind === 'many2one') seed[f.name] = value
  }
  return seed as Partial<T>
}

function displayValue(value: unknown): string {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

/**
 * A short, human-readable summary of which fields changed between two
 * snapshots of the same record — its state before this save, and what Go
 * just confirmed after it — posted as a chatter "log" entry once an EDIT
 * (not a first-time create) succeeds. Virtual relations (o2m/m2m) are
 * skipped — the commit payload never carries them, so `after` never
 * reflects a real change there. A relation/date value renders as its raw
 * stored value (an FK id, an ISO string) rather than a resolved label —
 * resolving one would mean a lookup per changed field per save; acceptable
 * for an activity-feed summary, not a polished audit trail.
 *
 * One line per changed field, "<field> : <old> → <new>" — chatter-panel.tsx's
 * ChatterEntry prefixes each line with the author ("<author> - <field> : ...")
 * and swaps the "→" glyph for a rendered FontAwesome arrow at display time
 * (the stored body stays plain text; only the arrow's PRESENTATION is an
 * icon). Joined with newlines, not "; ", so each field lands on its own line.
 */
export function summarizeFieldChanges(
  fields: FieldDescriptor[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  t: (text: string) => string = (text) => text,
): string | null {
  const changes: string[] = []
  for (const field of fields) {
    if (isVirtualRelation(field)) continue
    const prev = before[field.name]
    const next = after[field.name]
    if (prev === next) continue
    if ((prev ?? '') === (next ?? '')) continue
    // Objects (a geo field's GeoJSON) arrive as fresh instances on every
    // save: compare their content, not their identity.
    if (typeof prev === 'object' && typeof next === 'object' && JSON.stringify(prev) === JSON.stringify(next)) {
      continue
    }
    // A geometry has no readable one-line value: say that it changed.
    if (field.type === 'geo') {
      changes.push(`${fieldLabel(field)} : ${t('changed')}`)
      continue
    }
    changes.push(`${fieldLabel(field)} : ${displayValue(prev)} → ${displayValue(next)}`)
  }
  return changes.length > 0 ? changes.join('\n') : null
}

/**
 * The </> record stepper — a DEFAULT element of every form's toolbar row,
 * alongside Save (not opt-in). Reads the list-nav store's last-known
 * filtered order for this entity (set by TreeRenderer when the user actually
 * browsed a list) and, when the CURRENT record is in it, renders
 * "position / total" plus prev/next buttons that route straight to the
 * neighboring record's own form (`formPath`), never back through the list.
 * A record reached with no such order yet (direct link, fresh tab) falls
 * back to fetching the entity's own default (unfiltered) first page via
 * RelationOps — the same "no explicit filter" set the list itself would show
 * on a fresh visit — so the stepper still appears rather than requiring a
 * list visit first. Renders nothing without a registered list formPath,
 * without RelationOps mounted, or for an id-less draft (a brand-new, unsaved
 * record).
 *
 * `formPath` is resolved via `moduleRegistry.formPathFor(entity)` rather than
 * read off this view's OWN descriptor — `ViewDescriptor.formPath` is declared
 * on an entity's LIST (tree) view (the route a row-click navigates FROM), not
 * on its form view, which never had a reason to name its own path before this.
 */
function FormListNav({ entity, recordId }: { entity: string; recordId?: string }) {
  const t = useT()
  const router = useRouter()
  const relationOps = useRelationOps()
  const formPath = moduleRegistry.formPathFor(entity) ?? undefined
  const nav = useListNavStore((s) => s.nav[entity])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (nav || !relationOps) return
    let cancelled = false
    // Server-paged when it can be, so the total counts every row, not one page.
    const load = relationOps.listPage
      ? relationOps.listPage(entity, { page: 1, pageSize: DEFAULT_DISPLAY_PAGE_SIZE }).then((res): ListNav => ({
          ids: res.records.map((r) => r.id), offset: 0, total: res.total, totalEstimated: res.totalEstimated, paging: { pageSize: DEFAULT_DISPLAY_PAGE_SIZE },
        }))
      : relationOps.list(entity).then((records): ListNav => ({ ids: records.map((r) => r.id), offset: 0, total: records.length }))
    load
      .then((n) => {
        if (!cancelled) useListNavStore.getState().setNav(entity, n)
      })
      .catch(() => {
        // No default order to fall back to — the stepper just stays hidden.
      })
    return () => {
      cancelled = true
    }
  }, [nav, relationOps, entity])

  if (!formPath || !recordId || !nav) return null
  const index = nav.ids.indexOf(recordId)
  if (index === -1) return null
  const position = nav.offset + index // 0-based, over the whole filtered set

  // Stepping through the list REPLACES this record's own breadcrumb entry
  // instead of piling on a new one per step — see breadcrumb-store.ts's
  // dropLast doc comment.
  const open = (id: string) => {
    useBreadcrumbStore.getState().dropLast()
    router.push(erpPath(formPath.replace(':id', id)))
  }
  // Inside the loaded page: route straight there. Past its edge (server-paged):
  // fetch the neighboring page with the list's own filter, then route.
  const goTo = async (target: number) => {
    const i = target - nav.offset
    if (i >= 0 && i < nav.ids.length) return open(nav.ids[i])
    const paging = nav.paging
    if (!paging || !relationOps?.listPage) return
    const page = Math.floor(target / paging.pageSize)
    setBusy(true)
    try {
      const res = await relationOps.listPage(entity, { ...paging.options, page: page + 1, pageSize: paging.pageSize })
      const ids = res.records.map((r) => r.id)
      const id = ids[target - page * paging.pageSize]
      // Past the real end (only reachable over an estimated total): keep the
      // loaded page, so this record — and the navigator — stay where they are.
      if (!id) return
      useListNavStore.getState().setNav(entity, { ...nav, ids, offset: page * paging.pageSize, total: res.total, totalEstimated: res.totalEstimated })
      open(id)
    } catch {
      // The page couldn't load; stay on this record.
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ml: 'auto' }}>
      <IconButton
        size="small"
        aria-label={t('Previous record')}
        disabled={busy || position <= 0}
        onClick={() => void goTo(position - 1)}
      >
        <FontAwesomeIcon icon={byPrefixAndName.fas['chevron-left']} size="xs" />
      </IconButton>
      <Typography variant="body2" sx={{ fontVariantNumeric: tabularNums, whiteSpace: 'nowrap' }}>
        {position + 1} / {formatTotal(nav.total, nav.totalEstimated)}
      </Typography>
      <IconButton
        size="small"
        aria-label={t('Next record')}
        // An estimated total (ADR-032) may undercount: never stop on it — a
        // step past the real end just finds an empty page and stays put.
        disabled={busy || (!nav.totalEstimated && position >= nav.total - 1)}
        onClick={() => void goTo(position + 1)}
      >
        <FontAwesomeIcon icon={byPrefixAndName.fas['chevron-right']} size="xs" />
      </IconButton>
    </Box>
  )
}

const WIDE_FORM_WIDGETS = new Set([
  'table',
  'html',
  'code',
  'carousel',
  'dependencies',
  'mindmap',
  'summary',
])

function hasWideLayoutNode(nodes: LayoutNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === 'field') continue
    if (node.kind === 'notebook') return true
    if (node.kind === 'group' && (node.columns ?? 1) >= 2) return true
    if (hasWideLayoutNode(node.children)) return true
  }
  return false
}

/** True when a form needs full width instead of `layout.simpleFormMaxWidth`. */
export function isWideFormDescriptor<T>(
  descriptor: ViewDescriptor<T>,
  showChatter: boolean,
): boolean {
  if (showChatter) return true
  if (
    descriptor.fields.some(
      (f) =>
        f.type === 'geo' ||
        f.relation?.kind === 'one2many' ||
        f.relation?.kind === 'many2many' ||
        (f.widget != null && WIDE_FORM_WIDGETS.has(f.widget)),
    )
  ) {
    return true
  }
  // Synthesized form layouts always emit a 2-column group and notebook, so
  // classify un-layouted forms by field count and long-text fields directly.
  if (!descriptor.layout) {
    return (
      descriptor.fields.length > 6 ||
      descriptor.fields.some((f) => f.type === 'text' && f.widget === 'long')
    )
  }
  return hasWideLayoutNode(normalizeLayout(descriptor))
}

function FormRenderer<T extends HasId>({
  descriptor,
  initialData,
  actions,
  pictureSize,
  chatterVisible = true,
  statusBarConfig,
  formContext,
}: EntityViewProps<T>) {
  const t = useT()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const formRelationOps = useRelationOps()
  const [store] = useState(() =>
    createFormStore(
      descriptor,
      actions,
      initialData[0] ?? newFormSeed(descriptor, searchParams),
      formRelationOps?.action
        ? (id, action, body) => formRelationOps.action!(descriptor.entity, id, action, body)
        : undefined,
    ),
  )
  const draft = useFormDraft(store)
  const dirty = useFormDirty(store)
  const error = useFormError(store)
  const { setField } = store.getState()
  const chatterOps = useChatterOps()
  const relationOps = useRelationOps()
  // Built-in Delete (form-actions-menu.tsx's own doc comment): gated on the
  // route-derived permission AND on a bound remove Server Action actually
  // existing (EntityActions.remove is optional). The hook runs
  // unconditionally (rules of hooks) — same '' -never-matches posture
  // CreateBar's own createPermission check already takes.
  const canDelete = usePermission(`${descriptor.entity}:${descriptor.entity}:delete`)
  const canWrite = usePermission(`${descriptor.entity}:${descriptor.entity}:write`)
  const [deleteError, setDeleteError] = useState<SerializedError | null>(null)
  // The record's field values as of the last successful load/save — the
  // BEFORE side of the chatter log's diff. Re-seeded from a fresh navigation
  // (`initialData` prop change) and after every successful commit below, so a
  // second save in the same session diffs against what was actually just
  // persisted, not the page's original snapshot.
  const lastPersistedRef = useRef<Partial<T>>(initialData[0] ?? {})
  useEffect(() => {
    lastPersistedRef.current = initialData[0] ?? {}
  }, [initialData])
  // Transient view-only state: the in-flight save, for the button's busy affordance. The
  // business logic stays in the store's commit(); this only mirrors its pendency.
  // NOTE: the durable home for this is a `submitting` flag on the form store — a store-API
  // addition deliberately deferred so this pass stays renderer/theme-only.
  const [submitting, setSubmitting] = useState(false)

  // Report this record's display name to the shell's breadcrumb (record-label-store),
  // which otherwise only has the raw id from the URL to show. Keyed off the title
  // field's OWN value (not the whole draft) so an edit to some other field doesn't
  // spuriously re-fire this.
  const recordId = (draft as { id?: string }).id
  // The status breadcrumb, when the descriptor opts in: the module's field
  // and its options, or the admin's override (resolveStatusBar). Resolved
  // here, not inside StatusBar, so an unknown/removed field name degrades to
  // "no breadcrumb" rather than a render error.
  const statusBar = resolveStatusBar(descriptor, statusBarConfig)
  // An editable breadcrumb is the field's widget: clickable for writers,
  // unless the field itself is read-only right now — and the field then
  // leaves the form body (it would be a second, redundant control).
  const statusEditable = Boolean(statusBar && descriptor.statusBar?.editable)
  const statusReadOnly =
    !statusBar ||
    statusBar.field.readOnly === true ||
    Boolean(statusBar.field.compute) ||
    Boolean(
      statusBar.field.states?.readOnly &&
        evaluateCondition(statusBar.field.states.readOnly, draft as Record<string, unknown>),
    )
  const hiddenFields = useMemo(
    () => (statusEditable && statusBar ? new Set([statusBar.field.name]) : undefined),
    [statusEditable, statusBar?.field.name],
  )
  // Stable identity per store error: field-error focus recovery keys on it.
  const serializedError = useMemo(() => (error ? serializeError(error) : null), [error])
  const layout = normalizeLayout(descriptor)
  const titleField = titleFieldName(layout) ?? layoutFieldOrder(layout)[0]
  const titleValue = titleField ? (draft as Record<string, unknown>)[titleField] : undefined
  useEffect(() => {
    if (!recordId) return
    useRecordLabelStore
      .getState()
      .setLabel(recordId, typeof titleValue === 'string' && titleValue.trim() !== '' ? titleValue : null)
  }, [recordId, titleValue])

  // The header-button-container's write path (HeaderButtonContext.setFieldAndCommit):
  // patch one or more fields on THIS record and persist via the SAME
  // commit() a Save click uses — a workflow button (e.g. Quote's Confirm) is
  // just a scripted field edit + save, not a separate write mechanism.
  const onHeaderButtonCommit = async (
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> => {
    const { setField, commit } = store.getState()
    for (const [key, value] of Object.entries(patch)) {
      setField(key as keyof T, value as T[keyof T])
    }
    const saved = await commit()
    return saved as Record<string, unknown> | null
  }

  // HeaderButtonContext.runAction: a server-side workflow step on this
  // record; Go answers with the updated record, which becomes the form's
  // state (and the chatter diff's new baseline) — the step changed it on
  // the server, not through the draft.
  const onHeaderButtonAction = actions.action
    ? async (
        action: string,
        options?: { body?: unknown; revalidate?: string[] },
      ): Promise<Record<string, unknown>> => {
        if (!recordId || !actions.action) throw new Error('no saved record')
        const res = (await actions.action(recordId, action, options?.body, options?.revalidate)) as Record<
          string,
          unknown
        >
        const record = res?.record as Partial<T> | undefined
        if (record) {
          store.getState().edit(record)
          lastPersistedRef.current = record
        }
        // A step may post to the chatter itself (sale's Send records the PDF).
        useEntityRefreshStore.getState().bump(CHATTER_REFRESH)
        return res ?? {}
      }
    : undefined

  // Delete via the DEFAULT hard-delete affordance (docs/adr/ADR-015-undo-
  // toast.md) rather than a confirm dialog — EAGER commit, not deferred:
  // actions.remove runs immediately, and only navigates/shows the toast once
  // it actually succeeds. A deferred commit (only calling remove from the
  // toast's own onExpire timer) never survives a page refresh or a
  // navigation elsewhere in the meantime — the pending setTimeout lives in
  // this tab's JS memory alone, so the record silently stayed undeleted
  // server-side while the UI had already moved on. The toast here is purely
  // a REVERSAL affordance: onRecover calls actions.restore (Go's generic
  // POST /:id/restore) to actually undo the already-committed delete, not a
  // "did you really mean it" wait. idToRemove/listPath/formPathNow are
  // captured at click time into plain consts the callbacks close over —
  // never re-read from component state later, so a re-render between the
  // click and the toast resolving can't feed either callback a stale value.
  const handleDelete = () => {
    if (!recordId || !actions.remove) return
    const idToRemove = recordId
    const formPathNow = pathname
    const listPath = formPathNow.replace(/\/[^/]+$/, '')
    setDeleteError(null)
    actions
      .remove(idToRemove)
      .then(() => {
        router.push(erpPath(listPath))
        useUndoToastStore.getState().show({
          message: t('Record deleted.'),
          onRecover: () => {
            void actions.restore?.(idToRemove).then(() => router.push(erpPath(formPathNow)))
          },
        })
      })
      .catch((e: unknown) => setDeleteError(serializeError(toApiError(e))))
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    await save()
  }

  // A breadcrumb click: the step becomes the field's value (its on_change
  // runs as for any edit), then the record saves like a Save click —
  // chatter log included. An unsaved new record only gets the draft value:
  // saving it would be a create the user didn't ask for yet.
  async function onStatusSelect(option: string) {
    if (!statusBar) return
    setField(statusBar.field.name as keyof T, option as T[keyof T])
    if (recordId) await save()
  }

  async function save() {
    setSubmitting(true)
    const before = lastPersistedRef.current
    // An id already present BEFORE this commit means an existing record is
    // being edited — a first-time create has nothing to diff against, so it
    // never posts a log entry (the chatter feed only tracks "edition").
    const wasExisting = (before as Partial<HasId>).id != null
    // Captured BEFORE commit() reseeds the draft from the server's own
    // response — a deferred many2many field's staged diff
    // (relation-widgets.tsx's PendingManyToMany) lives only in the
    // pre-commit draft; Go returns nothing for that virtual field.
    const preCommitDraft = store.getState().draft as Record<string, unknown>
    try {
      const saved = await store.getState().commit()
      if (saved) {
        if (wasExisting && chatterOps) {
          const summary = summarizeFieldChanges(
            descriptor.fields,
            before as Record<string, unknown>,
            saved as Record<string, unknown>,
            t,
          )
          if (summary) {
            chatterOps.create(descriptor.entity, saved.id, 'log', summary).catch(() => {
              // A log-post failure must never surface as a save error — the
              // record itself already saved successfully.
            })
          }
        }
        // Flush every deferred many2many field's staged diff into real
        // junction rows now that the record has a confirmed id — mirrors the
        // chatter log above: fire-and-forget, since the record itself
        // already saved and a link failure here must not surface as a save
        // error. Every non-deferred many2many field already wrote its
        // junction rows at interaction time (relation-widgets.tsx) and has
        // nothing staged here.
        if (relationOps) {
          for (const field of descriptor.fields) {
            if (field.type !== 'relation' || field.relation?.kind !== 'many2many') continue
            if (field.widgetOptions?.deferred !== true) continue
            const pending = preCommitDraft[field.name] as PendingManyToMany | undefined
            if (!pending || (pending.toLink.length === 0 && pending.toUnlinkJunctionIds.length === 0)) continue
            const rel = relationOf(field)
            const via = rel.via as string
            const cols = junctionColumns(rel, descriptor.entity)
            Promise.all([
              ...pending.toUnlinkJunctionIds.map((id) => relationOps.remove(via, id)),
              ...pending.toLink.map((related) =>
                relationOps.create(via, { [cols.own]: saved.id, [cols.related]: related.id }),
              ),
            ])
              .catch(() => {
                // Swallowed — see the comment above.
              })
              .finally(() => {
                // The reconcile above (`seed(saved)`) just wiped this field's
                // staged diff from the draft — Go's response has no column
                // for a virtual m2m field, so the widget's `value` goes back
                // to `undefined`/empty pending. Without this, RelationTagsWidget
                // would keep showing its OWN stale `links` (loaded once at
                // mount, never re-fetched since recordId hasn't changed) —
                // e.g. a just-removed tag silently reappearing. Bumping `via`
                // (the junction entity) makes any mounted tags widget for
                // this field re-fetch and show the truth, whatever the flush
                // above actually landed (even on partial failure).
                useEntityRefreshStore.getState().bump(via)
              })
          }
        }
        // `?link=<entity>:<id>:<field>` (e.g. a WBS "no milestone yet" tile): once a NEW
        // record exists, point that other record's many2one at it. Go authorizes the write.
        const link = !wasExisting ? searchParams?.get('link')?.split(':') : undefined
        if (link?.length === 3 && link.every(Boolean) && relationOps?.update) {
          const [linkEntity, linkId, linkField] = link
          relationOps
            .update(linkEntity, linkId, { [linkField]: saved.id })
            .then(() => useEntityRefreshStore.getState().bump(linkEntity))
            .catch((e: unknown) => setDeleteError(serializeError(toApiError(e))))
        }
        lastPersistedRef.current = saved
      }
    } finally {
      setSubmitting(false)
    }
  }

  const wideForm = isWideFormDescriptor(descriptor, chatterVisible && Boolean(chatterOps))

  return (
    // The form's banner scope: every error/notice raised anywhere in it — a
    // save, a delete, a header button, a widget — shows in the slot between
    // the toolbar and the form (banner.tsx). The context provider gives field
    // conditions the form's context values (form-context.tsx).
    <FormContextProvider values={formContext}>
    <BannerScope>
    <Box
      component="form"
      onSubmit={onSubmit}
      aria-busy={submitting}
      // Simple single-column forms without chatter or wide widgets center at
      // layout.simpleFormMaxWidth; multi-column, notebook, chatter and wide-
      // widget forms stay full width inside RootLayout's page inset.
      sx={
        wideForm
          ? { maxWidth: '100%', width: '100%' }
          : { maxWidth: layoutTokens.simpleFormMaxWidth, width: '100%', mx: 'auto' }
      }
    >
      {/* Top toolbar: Reset + Save sit immediately left of the form's options
          menu (docs/adr/ADR-011) — the group's left edge lands exactly where
          the menu used to sit alone (apps/shell/app/[...module]/page.tsx no
          longer renders it; the form owns its own top chrome now). Reset is
          icon-only ("undo" glyph), matching the menu's own icon-only button.
          The optional status breadcrumb (ViewDescriptor.statusBar) sits at
          the far right of this SAME row (`ml: 'auto'` on StatusBar itself).
          A full-width sibling ABOVE the form-card/chatter row below (rather
          than living inside the form-card's own column, as it used to) — so
          the chatter panel's top edge lines up with the form Card's top edge
          instead of sitting a whole toolbar-row lower than it. */}
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2 }}>
        {!descriptor.readOnly && (
          <>
        <IconButton
          aria-label={t('Reset')}
          disabled={!dirty || submitting}
          onClick={() => store.getState().reset()}
        >
          <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-rotate-left']} />
        </IconButton>
        <Button
          type="submit"
          variant="contained"
          disabled={!dirty || submitting}
          // Explicit accessible name, independent of the visible label's
          // own CSS breakpoint below — an icon-only button (< mobileBreakpoint)
          // still needs a real name for assistive tech, not just a glyph.
          aria-label={submitting ? t('Saving…') : t('Save')}
          sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
        >
          {submitting ? (
            <CircularProgress size={16} color="inherit" thickness={5} />
          ) : (
            <FontAwesomeIcon icon={byPrefixAndName.fas['floppy-disk']} size="sm" />
          )}
          {/* Below layout.mobileBreakpoint the button is icon-only (the
              floppy disk glyph alone reads as "Save" without crowding a
              narrow toolbar); at/above it the label follows the icon.
              display:none removes the span from flex layout entirely, so
              the `gap` above never leaves a stray space next to a lone icon. */}
          <Box component="span" sx={{ display: 'none', [mobileMediaQuery]: { display: 'inline' } }}>
            {submitting ? t('Saving…') : t('Save')}
          </Box>
        </Button>
          </>
        )}
        <FormActionsMenu
          entity={descriptor.entity}
          actions={descriptor.actions ?? []}
          recordId={recordId ?? 'new'}
          onDelete={canDelete && !descriptor.readOnly && actions.remove ? handleDelete : undefined}
          draft={draft as Record<string, unknown>}
          onFieldsCommit={onHeaderButtonCommit}
        />
        <HeaderButtonContainer
          entity={descriptor.entity}
          buttons={descriptor.headerButtons ?? []}
          recordId={recordId ?? 'new'}
          draft={draft as Record<string, unknown>}
          onFieldsCommit={onHeaderButtonCommit}
          onRunAction={onHeaderButtonAction}
          onNavigate={(path) => router.push(erpPath(path))}
          saveHasPriority={dirty && !descriptor.readOnly}
        />
        {statusBar && (
          <StatusBar
            field={statusBar.field}
            steps={statusBar.steps}
            value={(draft as Record<string, unknown>)[statusBar.field.name]}
            onSelect={statusEditable && canWrite && !statusReadOnly ? (o) => void onStatusSelect(o) : undefined}
            disabled={submitting}
          />
        )}
        <FormListNav entity={descriptor.entity} recordId={recordId} />
      </Box>
      <BannerSlot />
      {/* The chatter panel (docs/roadmaps — form chatter) sits to the RIGHT of
          the form at/above layout.chatterBreakpoint, stacked full-width BELOW it
          under that — a plain viewport media query, since this wrapper is
          always the whole form page, never re-embedded in a narrower container.
          Both this row's children start at the same y — the toolbar above is
          now a full-width sibling, not part of the form-card's own column —
          so the chatter Card's top border lands flush with the form Card's. */}
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 2,
          [`@media (min-width:${layoutTokens.chatterBreakpoint}px)`]: { flexDirection: 'row' },
        }}
      >
        <Card sx={{ flex: 1, minWidth: 0, width: '100%' }}>
          {/* DESIGN.md Forms and validation: 24px desktop, 16px below 1200, 12px on phones. */}
          <CardContent sx={{ p: { xs: 1.5, sm: 2, lg: 3 } }}>
            <Stack spacing={2.5}>
              <ErrorAlert error={serializedError} fields={descriptor.fields} />
              <ErrorAlert error={deleteError} />
              <PictureSizeProvider size={pictureSize}>
                <LayoutForm
                  descriptor={descriptor}
                  draft={draft as Record<string, unknown>}
                  onFieldChange={(name, value) => setField(name as keyof T, value as T[keyof T])}
                  entity={descriptor.entity}
                  recordId={(draft as { id?: string }).id ?? null}
                  hidden={hiddenFields}
                  error={serializedError}
                />
              </PictureSizeProvider>
            </Stack>
          </CardContent>
        </Card>
        {chatterVisible ? <ChatterPanel entity={descriptor.entity} recordId={recordId ?? null} /> : null}
      </Box>
    </Box>
    </BannerScope>
    </FormContextProvider>
  )
}

// --- tree (hierarchy) with a flat DataGrid fallback, plus Kanban/Calendar/Graph modes ---

// Module augmentation (MUI X's own documented mechanism for typing a slot's
// extra props): DataGrid's `slotProps.basePagination` is typed narrowly (bare
// HTML attributes) rather than as the full underlying TablePaginationProps it
// actually forwards to at runtime — `slots.select` (below, RowsPerPageInput)
// needs declaring here to type-check.
declare module '@mui/x-data-grid' {
  interface BasePaginationPropsOverrides {
    slots?: { select?: React.ElementType }
  }
}

/** How many of the already-loaded rows the grid shows per page, before the
 * user (or a persisted preference) picks a different one — purely a DISPLAY
 * default, unrelated to search-bar.tsx's own FETCH_LIMIT (how many rows get
 * loaded from the server in the first place; changing this never refetches). */
const DEFAULT_DISPLAY_PAGE_SIZE = 20

/** Not a preference — a hard ceiling: `@mui/x-data-grid`'s MIT/Community
 * edition throws ("upgrade to DataGridPro or DataGridPremium") if a
 * controlled `paginationModel.pageSize` exceeds 100. Since this same value
 * also drives the DataGrid's own `paginationModel` below, 100 is the real
 * maximum until/unless this app moves to a paid X tier. */
const MAX_PAGE_SIZE = 100

/**
 * Every valid page size, 1..MAX_PAGE_SIZE — passed to the DataGrid as a
 * STATIC `pageSizeOptions` (below), deliberately not `[pageSize, ...]`
 * derived from current state. `GridPagination` blanks its rowsPerPageOptions
 * to `[]` whenever the current pageSize isn't "included," and it checks that
 * against the grid's own INTERNAL apiRef state — which updates a render
 * ahead of this component's controlled `pageSize` React state during a
 * change. A derived two-value array misses that window and TablePagination
 * (rowsPerPageOptions.length > 1 is its own condition for rendering the
 * select slot at all) briefly unmounts/remounts RowsPerPageInput, losing
 * whatever the user was mid-typing. Enumerating the whole valid range keeps
 * the inclusion check true throughout, at every pageSize this app can ever
 * reach — RowsPerPageInput ignores the options list's actual contents
 * regardless, so there is no downside to it being wider than 2 entries.
 */
const ALL_PAGE_SIZES = Array.from({ length: MAX_PAGE_SIZE }, (_, i) => i + 1)

/**
 * Swaps ONLY the native rows-per-page dropdown for a free-typed number —
 * wired in via `slotProps.basePagination.slots.select`, i.e. TablePagination's
 * OWN `select` slot (docs.mui.com/material-ui/react-table-pagination "Custom
 * rows per page" recipe extended to accept typed input instead of just
 * preset options) — everything else in the footer (the "X–Y of Z" count and
 * the Prev/Next page chevrons, `TablePaginationActions`) stays the real,
 * untouched MUI component. Replacing the WHOLE footer (`slots.pagination`)
 * loses those chevrons entirely, which is exactly the regression this fixes.
 *
 * TablePagination passes this component `value`/`onChange` exactly like it
 * would its own Select (`onChange` ultimately reaches DataGrid's own
 * `apiRef.setPageSize(Number(event.target.value))` adapter), so a plain
 * fabricated `{ target: { value } }` on commit is all the native contract
 * needs — no DataGrid-specific typing required. Committed on blur/Enter, not
 * on every keystroke, so typing "80" doesn't re-page after every digit. This
 * only changes how many of the ALREADY-LOADED rows the grid shows per page
 * (client-side, via DataGrid's own default `paginationMode: 'client'`) — it
 * never triggers a fetch; the server-side row limit is search-bar.tsx's own
 * fixed `FETCH_LIMIT`, entirely decoupled from this control.
 */
function RowsPerPageInput({
  value,
  onChange,
  id,
  labelId,
  disabled,
}: {
  value: number
  onChange: React.ChangeEventHandler<HTMLInputElement>
  id?: string
  labelId?: string
  disabled?: boolean
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])

  function commit() {
    // A native number input already discards non-numeric keystrokes down to
    // '' — Number('') is 0, not NaN, so an explicit empty/blank check is
    // needed too, or a cleared field would clamp to the MINIMUM instead of
    // reverting to the last committed value.
    const trimmed = draft.trim()
    const parsed = Math.trunc(Number(trimmed))
    const valid = trimmed !== '' && Number.isFinite(parsed)
    const clamped = valid ? Math.min(Math.max(parsed, 1), MAX_PAGE_SIZE) : value
    setDraft(String(clamped))
    if (clamped !== value) {
      onChange({ target: { value: String(clamped) } } as React.ChangeEvent<HTMLInputElement>)
    }
  }

  return (
    <TextField
      size="small"
      type="number"
      variant="standard"
      disabled={disabled}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        commit()
        ;(e.target as HTMLInputElement).blur()
      }}
      // The native Select this replaces carries its own marginRight — a
      // custom slot component starts with none, so without this the
      // "X–Y of Z" displayed-rows text sits flush against the input.
      // flexShrink: 0 + explicit width keep 2-3 digit page sizes readable at 390/768px.
      sx={{ ml: 1, mr: { xs: 1.5, sm: 3 }, width: 56, flexShrink: 0 }}
      slotProps={{
        htmlInput: {
          id,
          'aria-labelledby': labelId,
          min: 1,
          max: MAX_PAGE_SIZE,
          style: { width: 56, textAlign: 'right' },
        },
      }}
    />
  )
}

const MODE_LABELS: Record<DisplayMode, string> = {
  list: 'List',
  kanban: 'Kanban',
  calendar: 'Calendar',
  graph: 'Graph',
  gantt: 'Gantt',
  wbs: 'WBS',
  pert: 'PERT',
  obs: 'OBS',
  risk: 'Risk',
  insights: 'Insights',
  matrix: 'Matrices',
  pbs: 'PBS',
}

/**
 * Top-right of the list content: switches between List (the DataGrid/tree
 * this renderer has always shown) and Kanban/Calendar/Graph/Gantt (docs/roadmaps/
 * list-view-modes.md). Kanban/Calendar/Graph are each OMITTED entirely — not
 * rendered disabled — until their EFFECTIVE config (a module's own
 * `viewModeDefaults`, merged with any admin override from Settings -> Views;
 * see `availability`'s caller) resolves truthy: an unconfigured mode isn't a
 * "here's a button you can't press," it's not a button at all. The choice
 * persists per entity in useUiStore, so leaving and returning to a view keeps
 * the last mode — falling back to 'list' if the persisted mode is no longer
 * available (see TreeRenderer's guard).
 */
function DisplayModeSwitcher({
  entity,
  mode,
  onChange,
  availability,
}: {
  entity: string
  mode: DisplayMode
  onChange: (mode: DisplayMode) => void
  availability: Record<DisplayMode, boolean>
}) {
  const t = useT()
  const candidates = DISPLAY_MODES.filter((candidate) => availability[candidate])
  const phone = usePhone()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  // Up to 9 modes don't fit one line on a phone: a single menu button names the current one.
  if (phone) {
    const label = `${t('Display mode')}: ${t(MODE_LABELS[mode])}`
    return (
      <Box sx={{ mt: 1.5, mb: 1.5 }}>
        <Button
          fullWidth
          variant="outlined"
          sx={{ minHeight: 40 }}
          aria-label={label}
          aria-haspopup="menu"
          onClick={(e) => setAnchor(e.currentTarget)}
          endIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['chevron-down']} />}
        >
          {t(MODE_LABELS[mode])}
        </Button>
        <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
          {candidates.map((candidate) => (
            <MenuItem
              key={candidate}
              selected={candidate === mode}
              sx={{ minHeight: 40 }}
              data-entity={entity}
              onClick={() => {
                setAnchor(null)
                onChange(candidate)
              }}
            >
              {t(MODE_LABELS[candidate])}
            </MenuItem>
          ))}
        </Menu>
      </Box>
    )
  }
  return (
    <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', mt: 1.5, mb: 1.5 }}>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={mode}
        onChange={(_event, next: DisplayMode | null) => {
          if (next) onChange(next)
        }}
        aria-label={t('Display mode')}
        sx={{ flexWrap: 'wrap', minWidth: 0 }}
      >
        {candidates.map((candidate) => (
          <ToggleButton
            key={candidate}
            value={candidate}
            data-entity={entity}
            sx={
              candidate === mode
                ? { fontWeight: 700, boxShadow: 'inset 0 -2px 0 currentColor', color: 'primary.main' }
                : undefined
            }
          >
            {t(MODE_LABELS[candidate])}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  )
}

/** The DataGrid's no-rows overlay, split by outcome: an unfiltered empty
 * collection, a removable criterion (structured filter or live search) that
 * matched nothing, and (suppressed by the caller) a failed read. Headers stay
 * visible either way; only the message differs. */
function GridNoRowsOverlay({ variant }: { variant: 'empty' | 'filtered' | 'search' }) {
  const t = useT()
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, px: 4, py: 4, textAlign: 'center' }}>
      <Typography variant="h3" component="p">
        {t(variant === 'empty' ? 'No records' : 'No matches')}
      </Typography>
      {variant === 'filtered' ? (
        <Typography variant="body2" color="text.secondary">
          {t('Remove a filter to see more records.')}
        </Typography>
      ) : null}
      {variant === 'search' ? (
        <Typography variant="body2" color="text.secondary">
          {t('Try a different search.')}
        </Typography>
      ) : null}
    </Box>
  )
}

function TreeRenderer<T extends HasId>({
  descriptor,
  initialData,
  actions,
  viewFields = EMPTY_VIEW_FIELDS,
  recordTotal,
  recordTotalEstimated,
  title,
}: EntityViewProps<T>) {
  const t = useT()
  const theme = useTheme()
  const phone = usePhone()
  const gridMetrics = useGridMetrics()
  const unitSystem = useUnitStore((s) => s.system)
  const currencyDecimals = useCompanyStore((s) => s.currencyDecimals)
  const numberFormat = useNumberFormat()
  const i18nLocale = useI18nStore((s) => s.locale)
  const router = useRouter()
  const storedMode = useUiStore((s) => s.viewMode[descriptor.entity] ?? 'list')
  const setViewMode = useUiStore((s) => s.setViewMode)
  // The module's own hardcoded baseline (if any), overridden field-by-field by
  // whatever Settings -> Views has saved — the switcher and both modes below
  // act on this merged EFFECTIVE config, never the raw pieces separately.
  const effective = effectiveViewFields(descriptor.viewModeDefaults, viewFields)

  // A single shared record set every mode reads from, instead of each mode
  // rendering its own frozen copy of `initialData`. Kanban/Calendar's drags
  // mutate records in place (optimistically, then via a real PATCH) without a
  // page navigation — without this, switching to Graph (or back to List)
  // afterward showed stale data until the next real reload, since Graph had
  // no way to see a change Kanban/Calendar only ever reported to themselves.
  // Re-synced from `initialData` on every prop change (a fresh navigation, or
  // a revalidated Server Action reflecting through this page).
  const [liveRecords, setLiveRecords] = useState(initialData)
  // The search bar's structured filters — Graph mode aggregates server-side
  // over every row matching them (ADR-023).
  const [activeFilters, setActiveFilters] = useState<EntityListOptions | undefined>(undefined)
  // A live-typed quick-find result (SearchBar calls onResults with a fresh
  // array; clearing restores `initialData` by identity). Distinct from a
  // structured filter: it is a query, not a removable chip.
  const [hasLiveSearch, setHasLiveSearch] = useState(false)
  useEffect(() => {
    setLiveRecords(initialData)
    setHasLiveSearch(false)
  }, [initialData])
  // The DataGrid's pagination state (page + rows per page). Server-paged (see
  // below) it drives the page request; otherwise it's a client-side view over
  // the records already loaded.
  const [paginationModel, setPaginationModel] = useState({
    page: 0,
    pageSize: DEFAULT_DISPLAY_PAGE_SIZE,
  })

  // Server-side paging (List mode): with RelationOps.listPage bound, each
  // page — and the total over EVERY matching row — comes from Go instead of
  // client-paging whatever was fetched. The server-seeded first page
  // (page 1, Go's default 20 rows, no search-bar filter) is reused as is.
  // A live-typed quick-find (liveResults) is a capped autocomplete merge
  // across several columns with no single total, so it stays client-paged.
  const relationOps = useRelationOps()
  const paged = relationOps?.listPage != null
  const [liveResults, setLiveResults] = useState<T[] | null>(null)
  const [total, setTotal] = useState(recordTotal ?? initialData.length)
  const [totalEstimated, setTotalEstimated] = useState(recordTotalEstimated === true)
  const [pageLoading, setPageLoading] = useState(false)
  const [pageError, setPageError] = useState<SerializedError | null>(null)
  // Header sort: sent to Go (`order=`), so it orders EVERY matching row, and
  // kept in the URL like the search bar's filters — leaving for a record and
  // coming back (Back, breadcrumb) restores it, a fresh visit starts unsorted.
  const fieldsByName = useMemo(() => new Map(descriptor.fields.map((f) => [f.name, f])), [descriptor.fields])
  const urlParams = useSearchParams()
  const [sortModel, setSortModel] = useState<GridSortModel>(() => sortModelFromOrder(urlParams?.get('order'), fieldsByName))
  const sortOrder = orderFromSortModel(sortModel, fieldsByName)
  const onSortModelChange = (model: GridSortModel) => {
    setSortModel(model)
    setPaginationModel((p) => ({ ...p, page: 0 }))
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const order = orderFromSortModel(model, fieldsByName)
    if (order) params.set('order', order)
    else params.delete('order')
    const query = params.toString()
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`)
  }
  const baseOptions = useMemo(
    () => mergeListOptions(mergeListOptions(descriptor.listFilter, activeFilters), sortOrder ? { order: sortOrder } : undefined),
    [descriptor.listFilter, activeFilters, sortOrder],
  )
  const availability = availableDisplayModes(effective, baseOptions)
  // Any persisted mode that is no longer available reads as List — including
  // OBS/Insights/Matrices, which depend on the live filters' pin (ADR-041).
  const mode = availability[storedMode] ? storedMode : 'list'
  const onFiltersChange = (options: EntityListOptions | undefined) => {
    setActiveFilters(options)
    setLiveResults(null)
    setHasLiveSearch(false)
    setPageError(null)
    setPaginationModel((p) => ({ ...p, page: 0 }))
  }
  // Non-paged filtered reads fail inside SearchBar (no listPage effect to
  // catch them): show the same alert that suppresses the no-rows overlay,
  // instead of letting an empty grid claim zero matches.
  const onFilterError = (error: unknown) => {
    setPageError(serializeError(toApiError(error)))
  }
  useEffect(() => {
    if (!paged || mode !== 'list' || liveResults) return
    const { page, pageSize } = paginationModel
    if (!activeFilters && !sortOrder && page === 0 && pageSize === DEFAULT_DISPLAY_PAGE_SIZE) {
      setLiveRecords(initialData)
      setTotal(recordTotal ?? initialData.length)
      setTotalEstimated(recordTotalEstimated === true)
      return
    }
    let cancelled = false
    setPageLoading(true)
    setPageError(null)
    relationOps
      .listPage!(descriptor.entity, { ...baseOptions, page: page + 1, pageSize })
      .then((res) => {
        if (cancelled) return
        setLiveRecords(res.records as unknown as T[])
        setTotal(res.total)
        setTotalEstimated(res.totalEstimated === true)
      })
      .catch((e: unknown) => {
        if (!cancelled) setPageError(serializeError(toApiError(e)))
      })
      .finally(() => {
        if (!cancelled) setPageLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [paged, mode, liveResults, paginationModel, baseOptions, activeFilters, sortOrder, initialData, recordTotal, recordTotalEstimated, descriptor.entity])
  const serverPaged = paged && liveResults == null
  // Quick-find results (or the cleared-query fallback, SearchBar's `fallback`
  // — initialData by identity) feed every mode exactly as before.
  const onSearchResults = (records: T[]) => {
    const isFallback = records === initialData
    setHasLiveSearch(!isFallback)
    if (!paged) return setLiveRecords(records)
    if (isFallback) {
      setLiveResults(null)
      return
    }
    setLiveResults(records)
    setLiveRecords(records)
    setPaginationModel((p) => ({ ...p, page: 0 }))
  }
  // Mirrors the current filtered/searched/grouped order into the session-only
  // list-nav store — a form navigated to from here (List/Kanban/Calendar all
  // route through the same formPath click) can then step </> through this
  // SAME order without coming back to this view (see FormListNav below).
  // Server-paged List mode also records where this page sits and Go's total over
  // the active filter, so the form reads "position / total" over every matching
  // row and steps across page boundaries; other modes hold all their rows.
  useEffect(() => {
    const ids = liveRecords.map((r) => r.id)
    useListNavStore.getState().setNav(descriptor.entity, serverPaged && mode === 'list'
      ? { ids, offset: paginationModel.page * paginationModel.pageSize, total, totalEstimated, paging: { options: baseOptions, pageSize: paginationModel.pageSize } }
      : { ids, offset: 0, total: ids.length })
  }, [liveRecords, descriptor.entity, serverPaged, mode, paginationModel, total, totalEstimated, baseOptions])

  // An estimated total (ADR-032) can undercount by a lot, so it must never
  // bound paging: the grid runs with an unknown row count (-1), shows the
  // estimate, and offers a next page while the current one is full. On the
  // first short page the grid fixes the count itself; a filter change starts
  // over from unknown (the grid only re-reads `rowCount` when the prop changes).
  // What useGridApiRef returns, without importing the grid (lazy-widgets.tsx).
  const gridApiRef = useRef<NonNullable<DataGridProps['apiRef']>['current']>(null)
  const estimatedPaging = serverPaged && totalEstimated
  const paginationMeta = useMemo(
    () => ({ hasNextPage: liveRecords.length >= paginationModel.pageSize }),
    [liveRecords.length, paginationModel.pageSize],
  )
  useEffect(() => {
    if (estimatedPaging) gridApiRef.current?.setRowCount(-1)
  }, [estimatedPaging, baseOptions, gridApiRef])

  // Flat data (no parent links) renders as a grid, with row checkboxes; hierarchical
  // data as a read-only tree (RichTreeView has no selection UI here — out of scope).
  const hierarchical = (liveRecords as TreeNode[]).some((r) => r.parent_id != null)
  // List cells show a many2one's label (relation.labelField), never its id.
  const m2oFields = descriptor.fields.filter((f) => f.type === 'relation' && f.relation?.kind === 'many2one')
  const relationLabel = useRelationLabels(
    m2oFields,
    liveRecords.flatMap((r) => m2oFields.map((f): [string, unknown] => [f.name, (r as Record<string, unknown>)[f.name]])),
  )

  // Row selection (checkboxes) — only meaningful for the flat grid. Reset on every
  // liveRecords change: ids from a previous search/filter/page-size fetch are
  // meaningless against a new result set, same as most list UIs (e.g. Gmail) drop
  // selection on a new search.
  const [selectionModel, setSelectionModel] = useState<GridRowSelectionModel>({
    type: 'include',
    ids: new Set(),
  })
  useEffect(() => {
    setSelectionModel({ type: 'include', ids: new Set() })
  }, [liveRecords])
  const selectedIds =
    selectionModel.type === 'include'
      ? [...selectionModel.ids].map(String)
      : liveRecords.map((r) => r.id).filter((id) => !selectionModel.ids.has(id))
  function toggleSelectAll() {
    setSelectionModel((prev) => {
      const count =
        prev.type === 'include' ? prev.ids.size : liveRecords.length - prev.ids.size
      if (count === liveRecords.length && liveRecords.length > 0) {
        return { type: 'include', ids: new Set() }
      }
      return { type: 'include', ids: new Set(liveRecords.map((r) => r.id)) }
    })
  }

  // Built-in bulk Delete (list-selection.tsx's own doc comment) — EAGER
  // commit, not deferred: actions.remove fires immediately per id, and the
  // toast only shows for whichever ones actually succeeded. A deferred
  // commit (only calling remove once the toast's own timer elapses) never
  // survives a refresh/navigation away in the meantime — see
  // FormRenderer's own handleDelete doc comment for the full rationale, this
  // is the same fix applied to the bulk path. The toast's onRecover calls
  // actions.restore (Go's generic POST /:id/restore) to actually undo the
  // already-committed deletes, a real reversal rather than "don't commit
  // yet." removedRecords/deletedRecords are captured at click/settle time
  // into plain consts, never re-read from component state later — every
  // setter below still uses the functional form, so this stays safe even if
  // liveRecords/selectedIds have moved on by the time a promise resolves.
  const canDelete = usePermission(`${descriptor.entity}:${descriptor.entity}:delete`)
  const canWrite = usePermission(`${descriptor.entity}:${descriptor.entity}:write`)
  const [bulkEditIds, setBulkEditIds] = useState<string[] | null>(null)
  const [inlineEditError, setInlineEditError] = useState<SerializedError | null>(null)
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null)
  const handleBulkDelete = (ids: string[]) => {
    if (!actions.remove) return
    const idSet = new Set(ids)
    const removedRecords = liveRecords.filter((r) => idSet.has(r.id))
    setBulkDeleteError(null)
    setLiveRecords((prev) => prev.filter((r) => !idSet.has(r.id)))
    setSelectionModel({ type: 'include', ids: new Set() })
    void Promise.allSettled(ids.map((id) => actions.remove!(id))).then((results) => {
      const failedIds = new Set(ids.filter((_, i) => results[i].status === 'rejected'))
      if (failedIds.size > 0) {
        // Only the ones that actually failed come back — whatever DID
        // delete stays deleted; re-adding those too would show a row the
        // backend has already dropped.
        setLiveRecords((prev) => [...prev, ...removedRecords.filter((r) => failedIds.has(r.id))])
        setBulkDeleteError(t('Some records could not be deleted.'))
      }
      const deletedRecords = removedRecords.filter((r) => !failedIds.has(r.id))
      if (deletedRecords.length === 0) return
      useUndoToastStore.getState().show({
        message: `${deletedRecords.length} ${t('record(s) deleted.')}`,
        onRecover: () => {
          setLiveRecords((prev) => [...prev, ...deletedRecords])
          void Promise.all(deletedRecords.map((r) => actions.restore?.(r.id)))
        },
      })
    })
  }

  let content: React.ReactNode
  if (mode === 'kanban' && effective.kanbanStatusField) {
    content = (
      <KanbanRenderer
        descriptor={descriptor}
        initialData={liveRecords}
        actions={actions}
        statusField={effective.kanbanStatusField}
        columnsConfig={effective.kanbanColumns ?? undefined}
        swimlanesConfig={effective.kanbanSwimlanes ?? undefined}
        badgeField={effective.kanbanBadgeField ?? undefined}
        colorTagsField={effective.colorTagsField ?? undefined}
        onRecordsChange={setLiveRecords}
        serverOptions={serverPaged ? (baseOptions ?? {}) : undefined}
      />
    )
  } else if (mode === 'calendar' && effective.calendarDateField) {
    content = (
      <CalendarRenderer
        descriptor={descriptor}
        initialData={liveRecords}
        actions={actions}
        dateField={effective.calendarDateField}
        colorField={effective.calendarColorField ?? undefined}
        colorTagsField={effective.colorTagsField ?? undefined}
        onRecordsChange={setLiveRecords}
        serverOptions={serverPaged ? (baseOptions ?? {}) : undefined}
      />
    )
  } else if (mode === 'gantt' && effective.ganttStartField && effective.ganttEndField) {
    content = (
      <GanttRenderer
        descriptor={descriptor}
        initialData={liveRecords}
        actions={actions}
        startField={effective.ganttStartField}
        endField={effective.ganttEndField}
        dependencies={effective.ganttDependencies ?? undefined}
        colorTagsField={effective.colorTagsField ?? undefined}
        // ADR-041: the pinned project's schedule overlay and baseline snapshots.
        schedule={effective.ganttSchedule ?? undefined}
        baseline={effective.ganttBaseline ?? undefined}
        milestones={effective.ganttMilestones ?? undefined}
        // ADR-042: the pinned project's plan exchange (Export / Import menus).
        exchange={effective.ganttExchange ?? undefined}
        // ADR-050: the pinned project's zones, bands behind the bars.
        zones={effective.zones ?? undefined}
        onRecordsChange={setLiveRecords}
        serverOptions={serverPaged ? (baseOptions ?? {}) : undefined}
      />
    )
  } else if (mode === 'wbs' && effective.wbsParentField) {
    content = (
      <WbsRenderer
        descriptor={descriptor as ViewDescriptor}
        initialData={liveRecords}
        actions={actions as unknown as EntityActions<HasId>}
        parentField={effective.wbsParentField}
        groupField={effective.wbsGroupField ?? undefined}
        boxFields={[effective.wbsOrderField, 'name', effective.kanbanStatusField, effective.ganttStartField, effective.ganttEndField, effective.pertHoursField]}
        hoursField={effective.pertHoursField ?? undefined}
        orderField={effective.wbsOrderField ?? undefined}
        deliverables={effective.wbsDeliverables ?? undefined}
        onRecordsChange={setLiveRecords as (r: HasId[]) => void}
        colorTagsField={effective.colorTagsField ?? undefined}
        exchange={effective.ganttExchange ?? undefined}
        schedule={effective.ganttSchedule ?? undefined}
        serverOptions={serverPaged ? (baseOptions ?? {}) : undefined}
      />
    )
  } else if (mode === 'pert' && effective.pertDependencies) {
    content = (
      <PertRenderer
        descriptor={descriptor as ViewDescriptor}
        initialData={liveRecords}
        actions={actions as unknown as EntityActions<HasId>}
        dependencies={effective.pertDependencies}
        startField={effective.ganttStartField ?? undefined}
        endField={effective.ganttEndField ?? undefined}
        hoursField={effective.pertHoursField ?? undefined}
        parentField={effective.wbsParentField ?? undefined}
        orderField={effective.wbsOrderField ?? undefined}
        boxFields={[effective.wbsOrderField, 'name', effective.kanbanStatusField, effective.ganttStartField, effective.ganttEndField, effective.pertHoursField]}
        onRecordsChange={setLiveRecords as (r: HasId[]) => void}
        colorTagsField={effective.colorTagsField ?? undefined}
        exchange={effective.ganttExchange ?? undefined}
        zones={effective.zones ?? undefined}
        schedule={effective.ganttSchedule ?? undefined}
        serverOptions={serverPaged ? (baseOptions ?? {}) : undefined}
      />
    )
  } else if (mode === 'obs' && effective.obs && availability.obs) {
    const projectId = pinnedId(baseOptions, effective.obs.projectField)!
    content = <ObsRenderer key={projectId} config={effective.obs} projectId={projectId} />
  } else if (mode === 'risk' && effective.risk && availability.risk) {
    const projectId = pinnedId(baseOptions, effective.risk.projectField)!
    content = <RiskRenderer key={projectId} config={effective.risk} projectId={projectId} />
  } else if (mode === 'insights' && effective.insights && availability.insights) {
    const projectId = pinnedId(baseOptions, effective.insights.projectField)!
    content = <InsightsRenderer key={projectId} config={effective.insights} projectId={projectId} />
  } else if (mode === 'matrix' && effective.matrix && availability.matrix) {
    const projectId = pinnedId(baseOptions, effective.matrix.projectField)!
    content = <MatrixRenderer key={projectId} config={effective.matrix} projectId={projectId} />
  } else if (mode === 'pbs' && effective.pbs && availability.pbs) {
    const projectId = pinnedId(baseOptions, effective.pbs.projectField)!
    content = <PbsRenderer key={projectId} config={effective.pbs} projectId={projectId} />
  } else if (mode === 'graph' && effective.enableGraphs) {
    content = (
      <GraphRenderer
        descriptor={descriptor}
        records={liveRecords}
        recordTotal={recordTotal ?? liveRecords.length}
        listOptions={activeFilters}
      />
    )
  } else {
    // 'list' (default), and the safe fallback if 'kanban'/'calendar'/'graph'
    // are somehow reached with no effectively-configured field/flag (the
    // switcher hides those buttons entirely, so this is defensive, not a
    // normal path — e.g. a persisted useUiStore mode from before an admin
    // turned a mode back off).
    if (!hierarchical) {
      // Column order comes from the normalized layout, not a raw fields read —
      // for the common (no explicit `layout`) descriptor this is identical to
      // fields declaration order (the "Tree columns keep using fields order"
      // contract), but an explicit layout's field order now drives it too.
      const { formPath } = descriptor
      const fieldsByName = new Map(descriptor.fields.map((f) => [f.name, f]))
      // Visible columns in layout order. A geo field is a map, not a cell:
      // it stays in a tree's fields for the search bar's near/inside/covers
      // filters but never becomes a column.
      const orderedFields = layoutFieldOrder(normalizeLayout(descriptor))
        .map((name) => fieldsByName.get(name))
        .filter((f): f is FieldDescriptor => f != null && f.type !== 'geo')
      // The identifying cell is a visual affordance for the row's route:
      // the layout's title field when one is designated, else the first
      // visible column. Activation itself lives on the whole row (onRowClick
      // below), not on this cell alone.
      const identifyingField =
        orderedFields.find((f) => f.name === titleFieldName(normalizeLayout(descriptor)))?.name ?? orderedFields[0]?.name
      const openRecord = (id: string | number) => {
        if (formPath) router.push(erpPath(formPath.replace(':id', String(id))))
      }
      const columns: GridColDef[] = orderedFields.map((f) => {
        const isIdentifying = Boolean(formPath) && f.name === identifyingField
        const isNumeric = f.type === 'number' || f.type === 'distance'
        // Phone: columns keep a 140px readable width and the grid scrolls sideways;
        // desktop/tablet keep a 110px floor so resizing from phone never crushes columns.
        const col: GridColDef = {
          field: f.name,
          headerName: t(fieldLabel(f)),
          flex: 1,
          minWidth: phone ? 140 : 110,
          // Numeric figures align to the end with tabular digits; the
          // formatters below stay untouched (no renderCell override here).
          ...(isNumeric
            ? { align: 'right', headerAlign: 'right', cellClassName: 'erp-numeric-cell', headerClassName: 'erp-numeric-header' }
            : {}),
        }
        if (serverPaged && !isServerSortable(f)) col.sortable = false
        if (descriptor.inlineEditFields?.includes(f.name) && canWrite && !descriptor.readOnly) {
          col.editable = true
          col.type = 'number'
        }
          // 'user-presence' is display-only: the row IS a user record (its
          // own id is the user id), so this renders that row's avatar + live
          // presence bubble beside the field's own value instead of the bare
          // text DataGrid renders by default (Settings -> Users' first user).
          if (f.name === descriptor.viewModeDefaults?.wbsOrderField) {
            col.valueFormatter = (_v: unknown, row: Record<string, unknown>) => orderLabel(descriptor, f.name, row)
          }
          if (f.widget === 'datetime') {
            col.valueFormatter = (v: unknown) => (typeof v === 'string' && v ? new Date(v).toLocaleString() : '')
          }
          if (f.type === 'relation' && f.relation?.kind === 'many2one') {
            col.valueFormatter = (v: unknown) => relationLabel(f.name, v)
          }
          // Money shows the currency's digits; the hover has the exact stored value.
          if (f.widget === 'monetary' && !col.editable) {
            const digits = typeof f.widgetOptions?.decimals === 'number' ? f.widgetOptions.decimals : currencyDecimals
            col.renderCell = (params) =>
              typeof params.value === 'number' ? (
                <span title={exactIfRounded(params.value, numberFormat, digits) ?? undefined}>
                  {numberFormat.format(params.value, { decimals: digits })}
                </span>
              ) : null
          }
          // text/color: a swatch beside the hex (an invalid value stays plain text).
          if (f.type === 'text' && f.widget === 'color') {
            col.renderCell = (params) => (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', height: '100%' }}>
                {isHexColor(String(params.value ?? '')) ? <ColorDot color={String(params.value)} /> : null}
                <span>{String(params.value ?? '')}</span>
              </Stack>
            )
          }
          if (f.widget === 'user-presence') {
            col.renderCell = (params) => (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', height: '100%' }}>
                <AvatarWithPresence userId={String(params.row.id)} label={String(params.value ?? '')} size={20} />
                <span>{String(params.value ?? '')}</span>
              </Stack>
            )
          }
          // Business status only: a `status` selection cell renders as a
          // semantic badge (status-badge.tsx). Other selection fields keep
          // plain text, and a missing value stays empty.
          if (f.type === 'selection' && f.name === 'status') {
            col.renderCell = (params) => {
              if (params.value == null || params.value === '') return null
              const raw = String(params.value)
              return (
                <StatusBadge
                  entity={descriptor.entity}
                  value={raw}
                  label={f.selection?.labels?.[raw] ?? raw}
                />
              )
            }
          }
          // The identifying cell marks the row's route visually: an
          // underlined primary link, tabbable through the grid's own cell
          // focus (tabIndex -1, so it adds no second tab stop). Special
          // renderCells above keep their own presentation. Row activation
          // lives in onRowClick below; this link's own onClick is the sole
          // handler when it is the click target, because the row handler
          // skips targets inside an `a`.
          if (isIdentifying && !col.renderCell) {
            col.renderCell = (params) => (
              <Typography
                component="a"
                href={formPath ? erpPath(formPath.replace(':id', String(params.id))) : undefined}
                tabIndex={-1}
                onClick={(event) => {
                  event.preventDefault()
                  openRecord(params.id)
                }}
                sx={{ color: 'primary.main', textDecoration: 'underline', fontWeight: 600, cursor: 'pointer' }}
              >
                {params.formattedValue ?? params.value ?? ''}
              </Typography>
            )
          }
          return col
        })
      // Rows from a `near` search carry `_distance_m` (meters from the center).
      if (liveRecords.length > 0 && '_distance_m' in liveRecords[0]) {
        columns.push({
          field: '_distance_m',
          headerName: t('Distance'),
          sortable: false,
          align: 'right',
          headerAlign: 'right',
          cellClassName: 'erp-numeric-cell',
          headerClassName: 'erp-numeric-header',
          valueFormatter: (v: unknown) => formatDistance(v as number | null, unitSystem, i18nLocale),
        })
      }
      // Empty advice only for a completed read: a failed page keeps the
      // ErrorAlert above and suppresses the overlay, and an empty result
      // under a removable criterion (structured filter or live search) is
      // "no matches", not an empty collection. descriptor.listFilter is an
      // immutable route constraint, not a removable criterion, so it never
      // turns an empty page into "no matches".
      const noRowsVariant: 'empty' | 'filtered' | 'search' | null = pageError
        ? null
        : activeFilters
          ? 'filtered'
          : hasLiveSearch || liveResults != null
            ? 'search'
            : 'empty'
      const focusColor = theme.erp?.focus ?? theme.palette.primary.main
      // Inline edit (descriptor.inlineEditFields): commit through
      // actions.update wrapped in trackSave, keep the edited value in the
      // shared liveRecords until the next load, and throw on failure so
      // onProcessRowUpdateError surfaces it (the grid restores the old cell).
      const processRowUpdate = async (newRow: Record<string, unknown>, oldRow: Record<string, unknown>) => {
        const field = (descriptor.inlineEditFields ?? []).find((name) => newRow[name] !== oldRow[name])
        if (!field) return oldRow
        const raw = newRow[field]
        if (raw === '' || raw == null || (typeof raw === 'string' && raw.trim() === '')) return oldRow
        const value = typeof raw === 'number' ? raw : Number(raw)
        if (Number.isNaN(value) || value === oldRow[field]) return oldRow
        setInlineEditError(null)
        await trackSave(() => actions.update(String(newRow.id), { [field]: value } as Partial<T>))
        setLiveRecords((prev) => prev.map((r) => (r.id === newRow.id ? ({ ...r, [field]: value } as T) : r)))
        return { ...newRow, [field]: value }
      }
      content = (
        <Box data-testid="list-grid" sx={{ width: '100%', ...(phone && { overflowX: 'auto' }) }}>
          <DataGrid
            rows={liveRecords}
            columns={columns}
            autoHeight
            rowHeight={gridMetrics.rowHeight}
            columnHeaderHeight={gridMetrics.columnHeaderHeight}
            checkboxSelection
            checkboxColDef={{ width: 48, minWidth: 48 }}
            disableRowSelectionOnClick
            rowSelectionModel={selectionModel}
            onRowSelectionModelChange={setSelectionModel}
            // Activation lives on the whole row: checkbox clicks and Space
            // keep selecting (the selection model is untouched, via
            // disableRowSelectionOnClick above), and nested controls inside
            // a cell are never treated as row navigation, so a link click
            // cannot double-fire through the row handler.
            onRowClick={(params, event) => {
              if (!formPath) return
              if (
                (event.target as HTMLElement).closest(
                  'a, button, input, select, textarea, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"]',
                )
              )
                return
              openRecord(params.id)
            }}
            onCellKeyDown={
              formPath
                ? (params, event) => {
                    if (event.key !== 'Enter') return
                    // Same guard as onRowClick: Enter on a focused link or
                    // other interactive element inside the cell activates
                    // that element itself, so opening here would double-fire.
                    if (
                      (event.target as HTMLElement).closest(
                        'a, button, input, select, textarea, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"]',
                      )
                    )
                      return
                    event.preventDefault()
                    event.stopPropagation()
                    openRecord(params.id)
                    // Space is deliberately not handled here: the grid's own
                    // selection behavior owns it.
                  }
                : undefined
            }
            sx={{
              // DESIGN.md Data tables: subtle header band, centered selection
              // checkbox aligned with row checkboxes, literal 12px cell inset.
              '& .MuiDataGrid-columnHeaders, & .MuiDataGrid-columnHeader': {
                backgroundColor: theme.erp?.subtle ?? theme.palette.action.hover,
              },
              '& .MuiDataGrid-cell': { px: '12px' },
              '& .MuiDataGrid-columnHeader': { px: '12px', overflow: 'hidden' },
              '& .MuiDataGrid-columnHeaderCheckbox .MuiDataGrid-columnHeaderDraggableContainer, & .MuiDataGrid-columnHeaderCheckbox .MuiDataGrid-columnHeaderTitleContainer, & .MuiDataGrid-columnHeaderCheckbox .MuiDataGrid-columnHeaderTitleContainerContent': {
                display: 'flex',
                justifyContent: 'center',
                overflow: 'visible',
                padding: 0,
              },
              '& .MuiDataGrid-cellCheckbox': {
                justifyContent: 'center',
              },
              '& .erp-numeric-cell, & .erp-numeric-header': {
                justifyContent: 'flex-end',
                textAlign: 'right',
                fontVariantNumeric: tabularNums,
              },
              '& .erp-numeric-header .MuiDataGrid-columnHeaderTitle': {
                textAlign: 'right',
                fontVariantNumeric: tabularNums,
              },
              // Selected tint and keyboard focus are independent: the row
              // keeps its selected fill on hover, and only the focused
              // cell draws the 2 px inset focus outline.
              '& .MuiDataGrid-row.Mui-selected, & .MuiDataGrid-row.Mui-selected:hover': {
                backgroundColor: theme.palette.action.selected,
                color: theme.erp?.['on-selected'] ?? theme.palette.text.primary,
              },
              '& .MuiDataGrid-cell:focus, & .MuiDataGrid-cell:focus-within': {
                outline: 'none',
                boxShadow: `inset 0 0 0 2px ${focusColor}`,
                zIndex: 1,
              },
              '& .MuiDataGrid-row.Mui-selected .MuiDataGrid-cell:focus, & .MuiDataGrid-row.Mui-selected .MuiDataGrid-cell:focus-within': {
                boxShadow: `inset 0 0 0 2px ${focusColor}`,
              },
            }}
            // Server-paged: rowCount is Go's total over every matching row and
            // each page change fetches that page (the effect above). An
            // estimated total is shown, never trusted (gridApiRef's effect).
            apiRef={gridApiRef}
            paginationMode={serverPaged ? 'server' : 'client'}
            sortingMode={serverPaged ? 'server' : 'client'}
            sortModel={sortModel}
            onSortModelChange={onSortModelChange}
            rowCount={serverPaged ? (estimatedPaging ? -1 : total) : undefined}
            estimatedRowCount={estimatedPaging ? total : undefined}
            paginationMeta={estimatedPaging ? paginationMeta : undefined}
            localeText={
              estimatedPaging
                ? {
                    paginationDisplayedRows: ({ from, to, count, estimated }) =>
                      `${from}–${to} ${t('of')} ${
                        count !== -1
                          ? count
                          : estimated != null && estimated > to
                            ? formatTotal(estimated, true)
                            : `${t('more than')} ${to}`
                      }`,
                  }
                : undefined
            }
            processRowUpdate={descriptor.inlineEditFields?.length ? processRowUpdate : undefined}
            onProcessRowUpdateError={(error) => setInlineEditError(serializeError(toApiError(error)))}
            loading={pageLoading}
            slots={{ noRowsOverlay: () => (noRowsVariant ? <GridNoRowsOverlay variant={noRowsVariant} /> : null) }}
            paginationModel={paginationModel}
            onPaginationModelChange={setPaginationModel}
            pageSizeOptions={ALL_PAGE_SIZES}
            slotProps={{ basePagination: { slots: { select: RowsPerPageInput } } }}
          />
        </Box>
      )
    } else {
      content = <HierarchyTree descriptor={descriptor} initialData={initialData as (T & TreeNode)[]} />
    }
  }
  // `title` set (the catch-all route only): the host page skipped its own
  // title row and CreateBar, so this renderer places all three — title,
  // search bar, Create — on ONE row instead, since the search bar's
  // liveRecords state (and therefore the search bar itself) has to live
  // here. `title` unset (every other host page still rendering its own
  // title+CreateBar row, e.g. Settings -> Users): fall back to the search
  // bar alone, exactly as before — rendering CreateBar here too would
  // duplicate the one that page already renders.
  // Width/overflow containment is RootLayout's job now (one page-wide inset around
  // everything but the top bar — see the `pageInsetX`/`pageInsetY` tokens), not this
  // renderer's — a view-specific fix here would just be a second, competing mechanism.
  const searchBar = (
    <SearchBar
      descriptor={descriptor}
      onResults={onSearchResults}
      fallback={initialData}
      onFiltersChange={onFiltersChange}
      onFilterError={onFilterError}
      pagedByParent={paged}
    />
  )
  // The selection toolbar (right of the search bar) only applies where
  // checkboxes actually exist — the flat grid in List mode.
  const selectionBar =
    mode === 'list' && !hierarchical ? (
      <SelectionBar
        entity={descriptor.entity}
        actions={descriptor.actions ?? []}
        selectedIds={selectedIds}
        totalLoaded={liveRecords.length}
        onSelectAll={toggleSelectAll}
        onDelete={canDelete && !descriptor.readOnly && actions.remove ? handleBulkDelete : undefined}
        onEdit={canWrite && !descriptor.readOnly ? setBulkEditIds : undefined}
      />
    ) : null
  const bulkEditRows = bulkEditIds
    ? liveRecords.filter((r) => bulkEditIds.includes(String(r.id)))
    : []
  const bulkEdit = bulkEditIds ? (
    <BulkEditDialog
      descriptor={descriptor as unknown as ViewDescriptor}
      rows={bulkEditRows as unknown as (Record<string, unknown> & { id: string })[]}
      update={(id, patch) => actions.update(id, patch as Partial<T>) as unknown as Promise<Record<string, unknown> & { id: string }>}
      onClose={() => setBulkEditIds(null)}
      onSaved={(saved) => {
        const byId = new Map(saved.map((r) => [r.id, r]))
        setLiveRecords((prev) => prev.map((r) => (byId.has(String(r.id)) ? (byId.get(String(r.id)) as unknown as T) : r)))
      }}
    />
  ) : null
  const searchRow = (
    <Stack
      data-testid="list-search-row"
      direction="row"
      spacing={2}
      useFlexGap
      sx={{ alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', minWidth: 0, ...(phone && { width: '100%' }) }}
    >
      {searchBar}
      {selectionBar}
    </Stack>
  )
  return (
    // The list's banner scope: errors from the list itself, a bulk delete,
    // Kanban/Calendar moves or Graph show between the search row and the list.
    <BannerScope>
    <Box>
      {bulkEdit}
      {title != null ? (
        // Wrap before controls collide at intermediate/phone widths; phone puts
        // title and Create on line 1 and search on line 2.
        <Box
          data-testid="list-title-row"
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            ...(phone ? { flexWrap: 'wrap' } : { '@media (max-width: 899.95px)': { flexWrap: 'wrap' } }),
          }}
        >
          <Typography
            variant="h4"
            component="h1"
            sx={{ flexShrink: 0, ...(phone && { flex: 1, minWidth: 0, overflowWrap: 'break-word' }) }}
          >
            {t(title)}
          </Typography>
          {/* Built-in search/filter bar (docs/adr/ADR-014-search-filter-bar.md) —
              every tree view gets it automatically, same "no opt-in" posture the
              mode switcher below takes. Writes into the SAME liveRecords state
              Kanban/Calendar drags already share, so a filter/search/group-by
              result shows up identically across List/Kanban/Calendar/Graph. The
              selection toolbar (SelectionBar) rides along on the SAME row, right
              of the search bar. */}
          <Box data-testid="list-search-slot" sx={{ flex: 1, minWidth: 0, display: 'flex', justifyContent: 'center', ...(phone && { order: 1, flexBasis: '100%' }) }}>
            {searchRow}
          </Box>
          <Box sx={{ flexShrink: 0 }}>
            <CreateBar descriptor={descriptor} />
          </Box>
        </Box>
      ) : (
        searchRow
      )}
      <BannerSlot sx={{ mt: 2 }} />
      <ViewBanner status="error" open={Boolean(bulkDeleteError)}>
        {bulkDeleteError}
      </ViewBanner>
      <ErrorAlert error={inlineEditError ?? pageError} />
      <DisplayModeSwitcher
        entity={descriptor.entity}
        mode={mode}
        onChange={(next) => setViewMode(descriptor.entity, next)}
        availability={availability}
      />
      {content}
    </Box>
    </BannerScope>
  )
}

function HierarchyTree<T extends HasId & TreeNode>({
  descriptor,
  initialData,
}: {
  descriptor: ViewDescriptor<T>
  initialData: T[]
}) {
  const [store] = useState(() => createTreeStore(descriptor, initialData))
  const expanded = useStore(store, (s) => s.expanded)
  const theme = useTheme()
  const gridMetrics = useGridMetrics()
  const labelField = layoutFieldOrder(normalizeLayout(descriptor))[0]

  const toItem = (node: T): TreeViewDefaultItemModelProperties => ({
    id: node.id,
    label: String(
      labelField
        ? (orderLabel(descriptor, labelField, node as Record<string, unknown>) ?? (node as Record<string, unknown>)[labelField] ?? node.id)
        : node.id,
    ),
    children: store.getState().children(node.id).map(toItem),
  })
  const items = store.getState().roots().map(toItem)

  return (
    <RichTreeView
      items={items}
      // DESIGN.md Data tables and trees: 16px per hierarchy level, rows at
      // the list's density, and the focused row's 2px inset outline (the
      // list's cell focus treatment, not the default fill alone).
      itemChildrenIndentation={16}
      itemHeight={gridMetrics.rowHeight}
      expandedItems={Array.from(expanded)}
      onItemExpansionToggle={(_event, itemId) => store.getState().toggle(itemId)}
      sx={{
        '& .MuiTreeItem-content[data-focused]': {
          boxShadow: `inset 0 0 0 2px ${theme.erp?.focus ?? theme.palette.primary.main}`,
        },
      }}
    />
  )
}

// --- dashboard (one block per module list view: name + entry count) ---

function DashboardRenderer<T extends HasId>({
  descriptor,
  widgets,
  onRefresh,
}: EntityViewProps<T>) {
  const t = useT()
  const [store] = useState(() =>
    createDashboardStore(descriptor, onRefresh ?? (async () => widgets ?? []), widgets ?? []),
  )
  const items = useStore(store, (s) => s.widgets)
  const refreshError = useStore(store, (s) => s.error)
  // A tile whose list view failed to load shows "—"; the banner says why.
  const unavailable = items.filter((w) => typeof w.count !== 'number').map((w) => t(w.title))

  return (
    <Box sx={{ maxWidth: layoutTokens.hubMaxWidth, width: '100%', mx: 'auto' }}>
    {/* The dashboard's banner scope: its banners show above the tiles. */}
    <BannerScope>
    <BannerSlot />
    <ErrorAlert error={refreshError ? serializeError(refreshError) : null} />
    <ViewBanner status="warning" open={unavailable.length > 0}>
      {t('Some counts could not be loaded')}: {unavailable.join(', ')}
    </ViewBanner>
    {/* Same filling grid as the settings hub (SettingsHub): two columns on
        small screens, then auto-fit tracks that collapse when empty, so a
        dashboard with e.g. three blocks (Settings -> Users) stretches them
        across the full width instead of leaving a fixed 4-column grid's
        last cell empty. */}
    <Box
      sx={{
        display: 'grid',
        gap: 2,
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        [mobileMediaQuery]: {
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
        },
      }}
    >
      {items.map((widget) => {
        // The server seeds count (number) or null when that list view failed to load.
        // A null count is unavailable, never zero: it renders a dash and the
        // warning banner above names the failed widget.
        const count = widget.count
        const href = typeof widget.href === 'string' ? widget.href : undefined
        const block = (
          <>
            <Typography sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
              {t(widget.title)}
            </Typography>
            <Typography
              component="span"
              sx={{
                ml: 'auto',
                fontWeight: 700,
                fontVariantNumeric: tabularNums,
                whiteSpace: 'nowrap',
              }}
            >
              {typeof count === 'number' ? formatTotal(count, widget.countEstimated === true) : '—'}
            </Typography>
          </>
        )
        const linkProps = {
          sx: {
            display: 'flex',
            alignItems: 'center',
            gap: 1.5,
            minHeight: 56,
            boxSizing: 'border-box',
            px: 1.5,
            width: '100%',
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: '6px',
            backgroundColor: 'background.paper',
            color: 'text.primary',
            textDecoration: 'none',
            '&:hover': { backgroundColor: 'action.hover' },
          },
        } as const
        return (
          <Box key={widget.id} sx={{ minWidth: 0 }}>
            {href ? (
              // A client-side navigation, not a full page load (IntentLink).
              <Link component={IntentLink} href={erpPath(href)} underline="none" {...linkProps}>
                {block}
              </Link>
            ) : (
              <Box {...linkProps}>{block}</Box>
            )}
          </Box>
        )
      })}
      {/* Module pages the dashboard links to (descriptor.dashboardLinks), after the counts. */}
      {(descriptor.dashboardLinks ?? []).map((link) => {
        const icon = link.icon ? byPrefixAndName.fas[link.icon] : undefined
        return (
          <Box key={`link:${link.path}`} sx={{ minWidth: 0 }}>
            <Link
              component={IntentLink}
              href={erpPath(link.path)}
              underline="none"
              sx={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: 1.5,
                minHeight: 56,
                boxSizing: 'border-box',
                px: 1.5,
                py: 1,
                width: '100%',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: '6px',
                backgroundColor: 'background.paper',
                color: 'text.primary',
                textDecoration: 'none',
                '&:hover': { backgroundColor: 'action.hover' },
              }}
            >
              <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0 }}>
                {icon && (
                  <Box
                    component="span"
                    aria-hidden
                    sx={{ fontSize: 20, lineHeight: 1, display: 'flex', flexShrink: 0 }}
                  >
                    <FontAwesomeIcon icon={icon} />
                  </Box>
                )}
                <Typography sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
                  {t(link.title)}
                </Typography>
              </Stack>
              {link.description && (
                <Typography variant="body2" color="text.secondary">
                  {t(link.description)}
                </Typography>
              )}
            </Link>
          </Box>
        )
      })}
    </Box>
    </BannerScope>
    </Box>
  )
}
