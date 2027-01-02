'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import Chip from '@mui/material/Chip'
import Divider from '@mui/material/Divider'
import FormControlLabel from '@mui/material/FormControlLabel'
import IconButton from '@mui/material/IconButton'
import InputAdornment from '@mui/material/InputAdornment'
import ListSubheader from '@mui/material/ListSubheader'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import type { EntityListOptions } from '../api/list-options'
import { useT } from '../i18n/translate'
import {
  fieldLabel,
  isFieldVisible,
  type FieldDescriptor,
  type FilterCondition,
  type FilterOperator,
  type ViewDescriptor,
} from './descriptor'
import { GeoCenterInput, ZoneRecordInput } from './geo-filter-inputs'
import { RelationFilterInput } from './relation-filter-input'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { useRelationLabels } from './use-relation-labels'
import { useRelationOps } from './relation-ops'
import { usePhone } from './use-phone'
import { useSavedFilterOps, type SavedFilterRecord } from './saved-filter-ops'
import { useSessionStore } from './session-store'
import type { HasId } from './stores'
import { layout } from './tokens'
import { useUndoToastStore } from './undo-toast'

// The built-in search bar (docs/adr/ADR-014-search-filter-bar.md): every
// `viewType: 'tree'` route renders one automatically — same "structural
// chrome the engine always provides, no opt-in" posture CreateBar/the
// display-mode switcher take. All filtering happens server-side, through the
// SAME generic list endpoint every other read uses (RelationOps.list —
// already accepts any entity, not just relation targets); this component
// never filters/computes results client-side, only sequences and merges
// already-server-filtered pages for the live-typing leg.
//
// Two independent filtering paths, both writing into the same `onResults` —
// whichever the user touched last wins, visible in the grid. This is a
// deliberate v1 scope cut, not an oversight:
//   - Typing the bar: up to 3 sequential debounced single-column `search[]`
//     calls (priority fields), merged + de-duped client-side by id — "1st
//     name, 2nd id, 3rd module-specified fields".
//   - The dropdown's Filters/Group-by sections: a single call with the
//     structured AND-composed filter set (filter/search/in/gt/gte/lt/lte).
// Composing "typed quick search" AND "structured filters" in one request is
// left for a follow-up once a real use case asks for it.
//
// Applied filters render as chips in the BAR itself (always visible), never
// only inside the dropdown — the dropdown's own "Filters" section holds just
// the add-a-new-filter builder. When the current filters came from applying
// a saved filter, the bar shows ONE consolidated chip (the saved filter's
// name) instead of exploding it into per-condition chips — editing/deleting
// that chip is only offered when the caller owns it (`mine`); a shared
// filter someone else made shows a plain unapply-only close instead, since
// deleting it would 403 server-side (internal/savedfilter's owner check).

const LIVE_SEARCH_DEBOUNCE_MS = 250
const LIVE_SEARCH_PAGE_SIZE = 50
/** How many rows a filtered/unfiltered fetch loads from the server — fixed,
 * NOT the DataGrid's own rows-per-page control (TreeRenderer's
 * `paginationModel.pageSize`, purely a client-side "how many of the already-
 * loaded rows to show per page" concern, renderers.tsx's RowsPerPageInput).
 * Changing how many rows are DISPLAYED per page should never itself trigger
 * a new request — this is what makes that true. */
const FETCH_LIMIT = 200

const NO_GROUPS: string[] = []

/** Every field name searchable when the user just types, in priority order:
 * declared `search.liveFields` (by ascending `priority`), or the engine
 * default — a field literally named "name" (tree views have no synthesized
 * title field the way forms do — FORM_HEADER_ID is a form-anatomy concept,
 * see ADR-007 — so this checks the declared field name directly, not
 * titleFieldName/normalizeLayout), then "id" (every entity has one, not a
 * declared FieldDescriptor), then every other text/relation field in
 * declaration order. */
function defaultLiveFields<T>(descriptor: ViewDescriptor<T>): string[] {
  const configured = descriptor.search?.liveFields
  if (configured && configured.length > 0) {
    return [...configured].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)).map((c) => c.field)
  }
  const nameField = descriptor.fields.find((f) => f.name === 'name')?.name
  const rest = descriptor.fields
    .map((f) => f.name)
    .filter(
      (name) =>
        name !== nameField &&
        (descriptor.fields.find((f) => f.name === name)?.type === 'text' ||
          descriptor.fields.find((f) => f.name === name)?.type === 'relation'),
    )
  return [nameField, 'id', ...rest].filter((n): n is string => Boolean(n))
}

/** Fields offered in the Filters section: declared `search.filterableFields`
 * or every field, either way gated through the SAME isFieldVisible check
 * forms already use — a field a caller's groups don't grant never appears
 * as a filter option. This is UX/discoverability only; the real boundary is
 * server-side (core/orm/internal/crud.checkColumn). */
function filterableFields<T>(descriptor: ViewDescriptor<T>, callerGroups: string[]): FieldDescriptor[] {
  const names = descriptor.search?.filterableFields
  const all = allFields(descriptor)
  const candidates = names ? all.filter((f) => names.includes(f.name)) : all
  return candidates.filter((f) => isFieldVisible(f, {}, callerGroups))
}

/** The view's fields plus its filter-only ones (search.filterOnlyFields). */
function allFields<T>(descriptor: ViewDescriptor<T>): FieldDescriptor[] {
  const extra = descriptor.search?.filterOnlyFields
  return extra?.length ? [...descriptor.fields, ...extra] : descriptor.fields
}

/** Fields offered in the Group-by section: declared `search.groupableFields`
 * or every selection/relation/boolean field — the field types with a real,
 * closed-ish set of distinct values worth grouping by. Same group gating. */
function groupableFields<T>(descriptor: ViewDescriptor<T>, callerGroups: string[]): FieldDescriptor[] {
  const names = descriptor.search?.groupableFields
  const candidates = names
    ? descriptor.fields.filter((f) => names.includes(f.name))
    : descriptor.fields.filter((f) => f.type === 'selection' || f.type === 'relation' || f.type === 'boolean')
  return candidates.filter((f) => isFieldVisible(f, {}, callerGroups))
}

type Zone = { entity: string; field: string; label: string }

/** The zone entities a point field declares via widgetOptions.zones. */
function zonesOf(field: FieldDescriptor): Zone[] {
  const z = field.widgetOptions?.zones
  return Array.isArray(z) ? (z as unknown as Zone[]) : []
}

/** Chip text for a geo filter ("Near (≤ 10 km)"), or null for the other operators. */
function geoChipLabel(f: FilterCondition, t: (s: string) => string): string | null {
  if (f.op === 'near') {
    const meters = Number((f.value ?? '').split(',')[2])
    return meters > 0 ? `${t('Near')} (≤ ${meters / 1000} km)` : t('Near')
  }
  if (f.op === 'inside') return t('Inside zone')
  if (f.op === 'covers') return t('Covers point')
  return null
}

/** Operators offered for a field, by type — text gets contains (+ eq for an
 * exact match); number/date get eq plus the four range comparisons ("between"
 * is just a gte row and an lte row on the same field); selection/relation/
 * boolean get eq/in (a closed-ish value set, not a free-text range). */
function operatorsFor(field: FieldDescriptor): FilterOperator[] {
  switch (field.type) {
    case 'text':
      return ['contains', 'eq']
    case 'number':
    case 'date':
      return ['eq', 'gt', 'gte', 'lt', 'lte']
    case 'relation':
      // A many2many filter is resolved by the entity's handler, one id at a time.
      return field.relation?.kind === 'many2many' ? ['eq'] : ['eq', 'in']
    case 'selection':
    case 'boolean':
      return ['eq', 'in']
    case 'geo':
      if (field.widget === 'shape') return ['covers']
      // 'inside' needs zone entities to pick from; without them it can't be built.
      return zonesOf(field).length ? ['near', 'inside'] : ['near']
    case 'totals':
    case 'address':
    case 'distance':
      // Never filterable/groupable in practice through THIS field — a
      // computed recap or composite field only ever appears on a form, never
      // a tree view's fields, and address's real filterable data lives on
      // its sibling columns (<name>_city etc.), not a field named 'address'
      // itself — but the switch must stay exhaustive over FieldType.
      return []
  }
}

/** What the UI shows for each operator: math symbols for the comparisons,
 * translatable words for the two non-comparisons. The stored/serialized
 * operator stays the short code (it's what saved filters and the list
 * endpoint's gt[]/lte[]… params speak). */
const OPERATOR_LABEL: Record<FilterOperator, string> = {
  eq: '=',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: 'contains',
  in: 'in',
  near: 'near',
  inside: 'inside zone of',
  covers: 'covers',
}

const isLonLat = (p: string[]) =>
  p.length >= 2 && p[0] !== '' && p[1] !== '' && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))

export function toListOptions(filters: FilterCondition[], pageSize: number): EntityListOptions {
  const options: EntityListOptions = { pageSize }
  for (const f of filters) {
    switch (f.op) {
      case 'eq':
        ;(options.filter ??= {})[f.field] = f.value ?? ''
        break
      case 'contains':
        ;(options.search ??= {})[f.field] = f.value ?? ''
        break
      case 'in':
        ;(options.in ??= {})[f.field] = f.values ?? []
        break
      case 'gt':
        ;(options.gt ??= {})[f.field] = f.value ?? ''
        break
      case 'gte':
        ;(options.gte ??= {})[f.field] = f.value ?? ''
        break
      case 'lt':
        ;(options.lt ??= {})[f.field] = f.value ?? ''
        break
      case 'lte':
        ;(options.lte ??= {})[f.field] = f.value ?? ''
        break
      case 'near': {
        const parts = (f.value ?? '').split(',')
        if (!isLonLat(parts)) break
        ;(options.near ??= {})[f.field] = `${parts[0]},${parts[1]}`
        if (parts.length === 3 && Number.isFinite(Number(parts[2])) && parts[2] !== '' && Number(parts[2]) > 0)
          (options.within ??= {})[f.field] = f.value as string
        break
      }
      case 'inside':
        if (f.value) (options.inside ??= {})[f.field] = f.value
        break
      case 'covers': {
        const parts = (f.value ?? '').split(',')
        if (!isLonLat(parts)) break
        ;(options.covers ??= {})[f.field] = `${parts[0]},${parts[1]}`
        break
      }
    }
  }
  return options
}

/** The close affordance of an applied-filter chip. MUI renders `deleteIcon`
 * as a bare icon (no button semantics), so the icon is wrapped in a real
 * focusable control carrying a distinct accessible name: deleting one's own
 * saved filter and unapplying another user's must never share a name. MUI
 * clones this element and replaces its `onClick` with the chip's own delete
 * handler; keyboard activation goes through `onActivate` here. */
function ChipDeleteIcon({
  label,
  onActivate,
  className,
  onClick,
}: {
  label: string
  onActivate: () => void
  className?: string
  onClick?: React.MouseEventHandler<HTMLSpanElement>
}) {
  return (
    <span
      className={className}
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          onActivate()
        }
      }}
    >
      <FontAwesomeIcon icon={byPrefixAndName.fas['xmark']} size="xs" />
    </span>
  )
}

/** Shared sizing for applied-filter chips: a visible 32px chip whose label
 * can wrap (breaking only as far as needed) instead of overflowing a narrow
 * row, so a long value stays whole on a 320px viewport. */
const appliedChipSx = {
  height: 32,
  minHeight: 32,
  maxWidth: '100%',
  '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere' },
}

/** A single consolidated chip standing in for an applied saved filter's
 * whole condition set (sub-filters are deliberately not shown while this is
 * on). `onEdit` omitted (a filter the caller doesn't own) drops the pencil
 * entirely and the chip is click-inert — only its delete affordance works,
 * and the caller wires that to a plain unapply rather than a hard delete.
 * The close icon stays visible (touch has no hover to reveal it). */
function CustomFilterChip({
  label,
  deleteLabel,
  onEdit,
  onDelete,
}: {
  label: string
  deleteLabel: string
  onEdit?: (anchor: HTMLElement) => void
  onDelete: () => void
}) {
  return (
    <Chip
      label={label}
      size="small"
      color="primary"
      onClick={onEdit ? (e) => onEdit(e.currentTarget) : undefined}
      icon={onEdit ? <FontAwesomeIcon icon={byPrefixAndName.fas['pen']} size="xs" /> : undefined}
      onDelete={onDelete}
      deleteIcon={<ChipDeleteIcon label={deleteLabel} onActivate={onDelete} />}
      sx={appliedChipSx}
    />
  )
}

export interface SearchBarProps<T extends HasId> {
  descriptor: ViewDescriptor<T>
  /** Replaces the list's currently-shown records — TreeRenderer wires this
   * straight into the same `setLiveRecords` Kanban/Calendar drags already use. */
  onResults: (records: T[]) => void
  /** The records to fall back to when the query/filters are cleared —
   * TreeRenderer's own `initialData`. */
  fallback: T[]
  /** Told the structured filters (as list options, no paging) every time they
   * change — Graph mode aggregates server-side over the same rows (ADR-023).
   * The free-text live search isn't included: it's autocomplete over a few
   * fields, not a row filter. */
  onFiltersChange?: (options: EntityListOptions | undefined) => void
  /** A non-paged structured-filter read failed: the caller surfaces the
   * error instead of letting the (still empty) grid claim zero matches.
   * Not called for pagedByParent reads, which the parent fetches itself. */
  onFilterError?: (error: unknown) => void
  /** The parent pages the filtered rows server-side itself (TreeRenderer with
   * `RelationOps.listPage`): structured filters then only go through
   * onFiltersChange, with no FETCH_LIMIT-capped fetch of their own. */
  pagedByParent?: boolean
}

export function SearchBar<T extends HasId>({
  descriptor,
  onResults,
  fallback,
  onFiltersChange,
  onFilterError,
  pagedByParent = false,
}: SearchBarProps<T>) {
  const t = useT()
  const relationOps = useRelationOps()
  const savedFilterOps = useSavedFilterOps()
  const callerGroups = useSessionStore((s) => s.identity?.groups ?? NO_GROUPS)

  const [query, setQuery] = useState('')
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [filters, setFilters] = useState<FilterCondition[]>([])
  // Which saved filter (if any) the current `filters`/`groupField` came from
  // — purely a DISPLAY flag: `filters` stays the single source of truth for
  // what's actually applied, this just decides "one consolidated chip" vs
  // "one chip per condition" and carries the record for edit/delete. Cleared
  // by applyFilters on every call, re-set by applySavedFilter right after —
  // so any OTHER path that changes filters (addFilter, removeFilter,
  // applyGroupValue) naturally reverts the display to per-condition chips.
  const [appliedSavedFilter, setAppliedSavedFilter] = useState<SavedFilterRecord | null>(null)
  const [draftField, setDraftField] = useState('')
  const [draftOp, setDraftOp] = useState<FilterOperator | ''>('')
  const [draftValue, setDraftValue] = useState('')
  const [groupField, setGroupField] = useState<string | null>(null)
  const [groupValues, setGroupValues] = useState<{ value: string; total: number }[] | null>(null)
  const [groupLoading, setGroupLoading] = useState(false)
  const [savedFilters, setSavedFilters] = useState<SavedFilterRecord[]>([])
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveShared, setSaveShared] = useState(false)

  const liveFields = useMemo(() => defaultLiveFields(descriptor), [descriptor])
  const filterFields = useMemo(
    () => filterableFields(descriptor, callerGroups),
    [descriptor, callerGroups],
  )
  const groupFields = useMemo(
    () => groupableFields(descriptor, callerGroups),
    [descriptor, callerGroups],
  )

  // Relation filters and group-by values carry ids: show their records' labels.
  const labelOf = useRelationLabels(allFields(descriptor), [
    ...filters.flatMap((f): [string, unknown][] =>
      (f.op === 'in' ? (f.values ?? []) : [f.value]).map((v) => [f.field, v]),
    ),
    ...(groupField ? (groupValues ?? []).map((v): [string, unknown] => [groupField, v.value]) : []),
  ])

  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Only the latest applyFilters may publish results/filters/errors: a slow
  // earlier read must not overwrite (or error over) a newer one.
  const filterRequest = useRef(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  // Removing an applied criterion deletes the control that had focus; hand
  // focus back to the search field instead of dropping it on <body>.
  const returnFocusToSearch = () => searchInputRef.current?.focus()
  useEffect(() => () => { if (liveTimer.current) clearTimeout(liveTimer.current) }, [])

  // The URL's filter[<field>]=<value> on a filterable field starts the bar
  // with that exact-match filter (e.g. a project form's link to its tasks).
  const searchParams = useSearchParams()
  // The query this bar last wrote itself (syncUrl): seeding from it again would drop
  // the filters a URL can't carry (contains, ranges, in).
  const written = useRef<string | null>(null)
  useEffect(() => {
    if (!searchParams) return
    if (searchParams.toString() === written.current) return
    const seeded: FilterCondition[] = filterFields.flatMap((f) => {
      const value = searchParams.get(`filter[${f.name}]`)
      return value ? [{ field: f.name, op: 'eq' as const, value }] : []
    })
    if (seeded.length > 0) void applyFilters(seeded)
    // Seeds on navigation only (applyFilters is deliberately not a dependency).
  }, [searchParams, filterFields])

  function onQueryChange(text: string) {
    setQuery(text)
    if (liveTimer.current) clearTimeout(liveTimer.current)
    liveTimer.current = setTimeout(() => {
      liveTimer.current = null
      if (!text) {
        onResults(fallback)
        return
      }
      if (!relationOps) return
      void (async () => {
        const seen = new Set<string>()
        const merged: T[] = []
        let anyFieldSucceeded = false
        for (const field of liveFields) {
          try {
            const page = await relationOps.list(descriptor.entity, {
              search: { [field]: text },
              pageSize: LIVE_SEARCH_PAGE_SIZE,
            })
            anyFieldSucceeded = true
            for (const record of page) {
              if (!seen.has(record.id)) {
                seen.add(record.id)
                merged.push(record as unknown as T)
              }
            }
          } catch {
            // One field's search failing (e.g. a transient network error)
            // shouldn't blank out matches the other fields already found.
          }
        }
        // Every field failing is a failed read, not zero matches: keep the
        // previous results instead of reporting an empty set.
        if (anyFieldSucceeded) onResults(merged)
      })()
    }, LIVE_SEARCH_DEBOUNCE_MS)
  }

  // Mirrors the bar's exact-match filters on filterable fields into the URL — the same
  // filter[<field>]=<value> the seeding above reads — so leaving for a record and coming
  // back (breadcrumb, browser Back) restores them, e.g. a task list pinned to a project.
  // history.replaceState: Next syncs useSearchParams from it with no server round trip.
  function syncUrl(next: FilterCondition[]) {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    for (const f of filterFields) params.delete(`filter[${f.name}]`)
    const names = new Set(filterFields.map((f) => f.name))
    for (const f of next) {
      if (f.op === 'eq' && names.has(f.field) && f.value !== '' && f.value != null) params.set(`filter[${f.field}]`, String(f.value))
    }
    const query = params.toString()
    written.current = query
    if (query === window.location.search.replace(/^\?/, '')) return
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`)
  }

  function notifyFiltersChange(next: FilterCondition[]) {
    if (!onFiltersChange) return
    const options = toListOptions(next, FETCH_LIMIT)
    delete options.pageSize
    onFiltersChange(next.length > 0 ? options : undefined)
  }

  async function applyFilters(next: FilterCondition[]) {
    const requestId = ++filterRequest.current
    setFilters(next)
    syncUrl(next)
    setAppliedSavedFilter(null)
    if (pagedByParent) {
      // Filters replace any live-typed quick-find result. The parent owns
      // the read (listPage) and surfaces its failures, so notify at once.
      notifyFiltersChange(next)
      if (liveTimer.current) clearTimeout(liveTimer.current)
      setQuery('')
      return
    }
    if (!relationOps) {
      notifyFiltersChange(next)
      if (next.length === 0) onResults(fallback)
      return
    }
    let records: unknown[]
    try {
      records = await relationOps.list(descriptor.entity, toListOptions(next, FETCH_LIMIT))
    } catch (error) {
      // A failed filtered read is not zero matches: keep the previous
      // results (and the chips, already set above) instead of blanking them,
      // and do not publish the new filters — the parent's activeFilters
      // would otherwise turn an empty grid into "No matches" with no
      // visible error. Surface the failure instead.
      if (filterRequest.current === requestId) onFilterError?.(error)
      return
    }
    if (filterRequest.current !== requestId) return
    notifyFiltersChange(next)
    onResults(records as unknown as T[])
  }

  function addFilter() {
    if (!draftField || !draftOp) return
    const next: FilterCondition =
      draftOp === 'in'
        ? { field: draftField, op: draftOp, values: draftValue.split(',').map((v) => v.trim()).filter(Boolean) }
        : { field: draftField, op: draftOp, value: draftValue }
    void applyFilters([...filters.filter((f) => !(f.field === draftField && f.op === draftOp)), next])
    setDraftField('')
    setDraftOp('')
    setDraftValue('')
  }

  function removeFilter(index: number) {
    void applyFilters(filters.filter((_, i) => i !== index))
    returnFocusToSearch()
  }

  async function openGroupField(name: string) {
    setGroupField(name)
    setGroupValues(null)
    if (!relationOps?.distinctValues) return
    setGroupLoading(true)
    try {
      const values = await relationOps.distinctValues(
        descriptor.entity,
        name,
        toListOptions(filters, 0),
      )
      setGroupValues(values)
    } finally {
      setGroupLoading(false)
    }
  }

  function applyGroupValue(field: string, value: string) {
    void applyFilters([...filters.filter((f) => f.field !== field), { field, op: 'eq', value }])
    setAnchorEl(null)
  }

  async function openMenu(el: HTMLElement) {
    setAnchorEl(el)
    if (savedFilterOps) {
      try {
        setSavedFilters(await savedFilterOps.list(descriptor.entity))
      } catch {
        setSavedFilters([])
      }
    }
  }

  function applySavedFilter(saved: SavedFilterRecord) {
    void applyFilters(saved.config.filters)
    setAppliedSavedFilter(saved)
    if (saved.config.groupBy) void openGroupField(saved.config.groupBy)
    setAnchorEl(null)
  }

  /** Unapply without touching the backend — the caller-doesn't-own-it path
   * for the bar's consolidated chip, and never destructive. */
  function unapplySavedFilter() {
    setAppliedSavedFilter(null)
    void applyFilters([])
    returnFocusToSearch()
  }

  async function saveCurrentFilters() {
    if (!savedFilterOps || !saveName) return
    const created = await savedFilterOps.create(descriptor.entity, saveName, saveShared, {
      filters,
      groupBy: groupField ?? undefined,
    })
    setSavedFilters((prev) => [...prev, created])
    setSaveOpen(false)
    setSaveName('')
    setSaveShared(false)
  }

  /** Hard-deletes a saved filter the caller owns, through the generic undo
   * toast (docs — see undo-toast.tsx): the row disappears from view/list
   * immediately, the actual DELETE only fires if the undo window elapses
   * un-recovered, and recovering restores both the list entry and — when it
   * was the currently-applied one — re-applies it exactly as it was. */
  function deleteSavedFilter(saved: SavedFilterRecord) {
    if (!savedFilterOps) return
    const wasApplied = appliedSavedFilter?.id === saved.id
    const priorFilters = filters
    const priorGroupField = groupField

    setSavedFilters((prev) => prev.filter((sf) => sf.id !== saved.id))
    if (wasApplied) {
      setAppliedSavedFilter(null)
      void applyFilters([])
      setGroupField(null)
      setGroupValues(null)
      returnFocusToSearch()
    }

    useUndoToastStore.getState().show({
      message: `${t('Deleted')} "${saved.name}"`,
      onRecover: () => {
        setSavedFilters((prev) => [...prev, saved])
        if (wasApplied) {
          void applyFilters(priorFilters)
          setAppliedSavedFilter(saved)
          if (priorGroupField) void openGroupField(priorGroupField)
        }
      },
      onExpire: () => {
        void savedFilterOps.remove(saved.id)
      },
    })
  }

  const phone = usePhone()
  const menuOpen = Boolean(anchorEl)
  const stopKeyPropagation = (e: React.KeyboardEvent) => e.stopPropagation()
  const draftRelation = filterFields.find((f) => f.name === draftField && f.type === 'relation' && f.relation)

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, minWidth: 0, ...(phone && { flex: 1 }) }}>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: 'center', minWidth: 0, flexShrink: 1, ...(phone && { width: '100%' }) }}
      >
        <TextField
          size="small"
          placeholder={t('Search…')}
          value={query}
          inputRef={searchInputRef}
          onChange={(e) => onQueryChange(e.target.value)}
          onClick={(e) => void openMenu(e.currentTarget)}
          sx={
            phone
              ? { width: '100%', minWidth: 0, flexShrink: 1 }
              : {
                  width: `${layout.searchBarMaxWidth}px`,
                  maxWidth: '100%',
                  minWidth: 0,
                  flexShrink: 1,
                  [`@media (max-width: ${layout.searchBarNarrowBreakpoint}px)`]: {
                    width: layout.searchBarNarrowWidth,
                  },
                }
          }
          slotProps={{
            input: {
              // Persistent accessible name: the placeholder disappears once typing starts.
              'aria-label': t('Search…'),
              startAdornment: (
                <InputAdornment position="start">
                  <FontAwesomeIcon icon={byPrefixAndName.fas['magnifying-glass']} size="sm" />
                </InputAdornment>
              ),
            },
          }}
        />
      </Stack>
      {(appliedSavedFilter || filters.length > 0) && (
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', justifyContent: 'center', gap: 1, maxWidth: '100%' }}>
          {appliedSavedFilter ? (
            <CustomFilterChip
              label={appliedSavedFilter.name}
              deleteLabel={`${t(appliedSavedFilter.mine ? 'Delete saved filter' : 'Unapply saved filter')}: ${appliedSavedFilter.name}`}
              onEdit={appliedSavedFilter.mine ? (el) => setAnchorEl(el) : undefined}
              onDelete={
                appliedSavedFilter.mine
                  ? () => deleteSavedFilter(appliedSavedFilter)
                  : unapplySavedFilter
              }
            />
          ) : (
            filters.map((f, i) => {
              const chipLabel = geoChipLabel(f, t)
                ? `${fieldLabelOf(descriptor, f.field)}: ${geoChipLabel(f, t)}`
                : `${fieldLabelOf(descriptor, f.field)} ${t(OPERATOR_LABEL[f.op])} ${f.op === 'in' ? (f.values ?? []).map((v) => labelOf(f.field, v)).join(', ') : labelOf(f.field, f.value)}`
              return (
                <Chip
                  key={`${f.field}-${f.op}-${i}`}
                  size="small"
                  label={chipLabel}
                  onDelete={() => removeFilter(i)}
                  deleteIcon={
                    <ChipDeleteIcon label={`${t('Remove filter')}: ${chipLabel}`} onActivate={() => removeFilter(i)} />
                  }
                  sx={appliedChipSx}
                />
              )
            })
          )}
        </Stack>
      )}
      <Menu
        anchorEl={anchorEl}
        open={menuOpen}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        transformOrigin={{ vertical: 'top', horizontal: 'center' }}
        slotProps={{
          paper: {
            // 10px narrower than the bar on each side, centered on it
            // (anchorOrigin/transformOrigin above) — the bar's own live
            // width, not a fixed guess, so it tracks the narrow-viewport
            // breakpoint automatically.
            // On phone the bar is too narrow for the Filters row: full screen width, inside the Popover's 16px edge margin.
            sx: phone
              ? { width: 'calc(100vw - 32px)', maxWidth: 'none' }
              : { width: anchorEl ? anchorEl.offsetWidth - 20 : 360, maxWidth: '90vw' },
          },
        }}
      >
        <ListSubheader>{t('Filters')}</ListSubheader>
        <MenuItem disableRipple sx={{ cursor: 'default', whiteSpace: 'normal' }}>
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            sx={{ width: '100%', flexWrap: 'wrap', alignItems: 'center' }}
            onClick={(e) => e.stopPropagation()}
          >
            <Select
              size="small"
              displayEmpty
              value={draftField}
              onKeyDown={stopKeyPropagation}
              onChange={(e) => {
                setDraftField(e.target.value)
                setDraftOp('')
                setDraftValue('')
              }}
              sx={{ minWidth: 90 }}
            >
              <MenuItem value="">
                <em>{t('Field')}</em>
              </MenuItem>
              {filterFields.map((f) => (
                <MenuItem key={f.name} value={f.name}>
                  {t(fieldLabel(f))}
                </MenuItem>
              ))}
            </Select>
            <Select
              size="small"
              displayEmpty
              value={draftOp}
              disabled={!draftField}
              onKeyDown={stopKeyPropagation}
              onChange={(e) => {
                setDraftOp(e.target.value as FilterOperator)
                setDraftValue('')
              }}
              sx={{ minWidth: 80 }}
            >
              <MenuItem value="">
                <em>{t('Op')}</em>
              </MenuItem>
              {(draftField ? operatorsFor(filterFields.find((f) => f.name === draftField)!) : []).map((op) => (
                <MenuItem key={op} value={op}>
                  {t(OPERATOR_LABEL[op])}
                </MenuItem>
              ))}
            </Select>
            {draftOp === 'near' || draftOp === 'covers' ? (
              <GeoCenterInput value={draftValue} onChange={setDraftValue} radius={draftOp === 'near'} />
            ) : draftOp === 'inside' ? (
              <ZoneRecordInput
                zones={zonesOf(filterFields.find((f) => f.name === draftField)!)}
                value={draftValue}
                onChange={setDraftValue}
              />
            ) : draftRelation && (draftOp === 'eq' || draftOp === 'in') ? (
              <RelationFilterInput
                key={`${draftField}:${draftOp}`}
                field={draftRelation}
                multiple={draftOp === 'in'}
                onChange={setDraftValue}
              />
            ) : (
              <TextField
                size="small"
                placeholder={draftOp === 'in' ? t('a, b, c') : t('Value')}
                value={draftValue}
                onKeyDown={stopKeyPropagation}
                onChange={(e) => setDraftValue(e.target.value)}
                sx={{ minWidth: 0, flex: '1 1 auto' }}
              />
            )}
            <IconButton
              size="small"
              aria-label={t('Add filter')}
              sx={phone ? { minWidth: 40, minHeight: 40 } : undefined}
              disabled={!draftField || !draftOp}
              onClick={addFilter}
            >
              <FontAwesomeIcon icon={byPrefixAndName.fas['plus']} size="sm" />
            </IconButton>
          </Stack>
        </MenuItem>

        <Divider />
        <ListSubheader>{t('Group by')}</ListSubheader>
        {groupFields.map((f) => (
          <MenuItem key={f.name} onClick={(e) => { e.stopPropagation(); void openGroupField(f.name) }}>
            {t(fieldLabel(f))}
          </MenuItem>
        ))}
        {groupField && (
          <Box sx={{ px: 2, py: 1 }}>
            {groupLoading ? (
              <Typography variant="caption">{t('Loading…')}</Typography>
            ) : (
              <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                {(groupValues ?? []).map((v) => (
                  <Chip
                    key={v.value}
                    size="small"
                    label={`${(v.value && labelOf(groupField, v.value)) || t('(none)')} (${v.total})`}
                    onClick={() => applyGroupValue(groupField, v.value)}
                  />
                ))}
              </Stack>
            )}
          </Box>
        )}

        <Divider />
        <ListSubheader>{t('Saved filters')}</ListSubheader>
        {savedFilters.map((sf) => (
          <MenuItem key={sf.id} onClick={() => applySavedFilter(sf)}>
            <Box sx={{ flexGrow: 1 }}>
              {sf.name} {sf.shared ? t('(shared)') : ''}
            </Box>
            {sf.mine && (
              <IconButton
                size="small"
                aria-label={`${t('Delete saved filter')}: ${sf.name}`}
                onClick={(e) => {
                  e.stopPropagation()
                  deleteSavedFilter(sf)
                }}
              >
                <FontAwesomeIcon icon={byPrefixAndName.fas['xmark']} size="sm" />
              </IconButton>
            )}
          </MenuItem>
        ))}
        <MenuItem disableRipple sx={{ cursor: 'default' }}>
          {saveOpen ? (
            <Stack direction="row" spacing={1} sx={{ width: '100%' }} onClick={(e) => e.stopPropagation()}>
              <TextField
                size="small"
                placeholder={t('Name')}
                value={saveName}
                onKeyDown={stopKeyPropagation}
                onChange={(e) => setSaveName(e.target.value)}
              />
              <FormControlLabel
                control={<Checkbox size="small" checked={saveShared} onChange={(e) => setSaveShared(e.target.checked)} />}
                label={t('Shared')}
              />
              <Button size="small" disabled={!saveName} onClick={() => void saveCurrentFilters()}>
                {t('Save')}
              </Button>
            </Stack>
          ) : (
            <Button
              size="small"
              disabled={filters.length === 0 || !savedFilterOps}
              onClick={(e) => {
                e.stopPropagation()
                setSaveOpen(true)
              }}
            >
              {t('Save current as…')}
            </Button>
          )}
        </MenuItem>
      </Menu>
    </Box>
  )
}

function fieldLabelOf<T>(descriptor: ViewDescriptor<T>, name: string): string {
  const field = allFields(descriptor).find((f) => f.name === name)
  return field ? fieldLabel(field) : name
}
