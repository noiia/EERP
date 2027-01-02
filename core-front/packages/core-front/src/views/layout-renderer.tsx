'use client'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import TextField from '@mui/material/TextField'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { serializeError, toApiError, type SerializedError } from '../api/errors'
import { usePermission } from '../auth/Can'
import { useT } from '../i18n/translate'
import {
  evaluateCondition,
  fieldLabel,
  isFieldVisible,
  normalizeLayout,
  FORM_HEADER_ID,
  type FieldDescriptor,
  type LayoutContainerNode,
  type LayoutFieldNode,
  type LayoutNode,
  type ViewDescriptor,
} from './descriptor'
import {
  FieldErrorProvider,
  useConditionRecord,
  useFieldError,
  useFieldErrorFeedback,
} from './form-context'
import { ErrorAlert } from './error-alert'
import { useNotebookOps, type NotebookPageRecord } from './notebook-ops'
import { useSessionStore } from './session-store'
import { layout as layoutTokens, typeScale } from './tokens'
import { fieldWidget } from './widgets'

// Stable reference — a fresh [] from the selector would make zustand see a
// new snapshot every render and loop forever (same reasoning as Can.tsx's
// NO_PERMISSIONS).
const NO_GROUPS: string[] = []

// The single entry point for descriptor-driven field rendering
// (docs/roadmaps/view-customization.md, Phase 1): walks a descriptor's
// NORMALIZED layout tree (normalizeLayout — the implicit-group fallback when
// no explicit `layout` is declared, or the header/two-column default for an
// un-layouted form — docs/roadmaps/responsive-displays.md, Phase 3),
// dispatching each field leaf through the widget layer and each group/row/
// section to its structural container. Both the main FormRenderer and the
// relation widgets' create-from-search wizard go through this — one code
// path to keep consistent as later phases add `move`/`addNode` view-extension
// operations. No renderer reads `descriptor.fields` directly for display
// order/grouping.

export interface LayoutFormProps<T> {
  descriptor: ViewDescriptor<T>
  draft: Record<string, unknown>
  onFieldChange: (name: string, value: unknown) => void
  entity: string
  recordId: string | null
  /** Field names to skip entirely — the o2m create wizard hides its preset inverse FK. */
  hidden?: ReadonlySet<string>
  /** Current validation error, if any: scoped field-error feedback (see
   * form-context.tsx) is built from it for this form only. */
  error?: SerializedError | null
}

export function LayoutForm<T>(props: LayoutFormProps<T>) {
  // Always wrap: an embedded form (relation wizard) gets its own scope and
  // never inherits a parent form's field errors, even with no error of its own.
  return (
    <FieldErrorProvider error={props.error ?? null} fields={props.descriptor.fields}>
      <LayoutFormInner {...props} />
    </FieldErrorProvider>
  )
}

// ── Field-error focus recovery ───────────────────────────────────────────────
// Once per distinct validation error, move focus to the first fixable
// reported field in normalized layout order (revealing its notebook tab
// first), or to the nearest error summary when no reported field is
// reachable. Hidden, unauthorized (unrendered) and disabled controls are
// never focused: the DOM lookup below only finds rendered, enabled,
// non-hidden controls.

function fieldLeafEntries(
  nodes: LayoutNode[],
): { leaf: LayoutFieldNode; notebook: LayoutContainerNode | null }[] {
  const out: { leaf: LayoutFieldNode; notebook: LayoutContainerNode | null }[] = []
  const walk = (ns: LayoutNode[], notebook: LayoutContainerNode | null) => {
    for (const node of ns) {
      if (node.kind === 'field') out.push({ leaf: node, notebook })
      else walk(node.children, node.kind === 'notebook' ? node : notebook)
    }
  }
  walk(nodes, null)
  return out
}

function isFocusableCandidate(el: HTMLElement): boolean {
  if ((el as HTMLInputElement).disabled) return false
  if (el.getAttribute('tabindex') === '-1') return false
  return true
}

function focusableIn(root: HTMLElement): HTMLElement | null {
  const candidates = [...root.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]), textarea, select, button, [tabindex]',
  )].filter((el) => isFocusableCandidate(el) && !el.closest('[hidden]'))
  // Prefer the control carrying the error over auxiliary controls that
  // precede it in the DOM (e.g. the phone country selector before the
  // number field, the color swatch before the hex field).
  return candidates.find((el) => el.getAttribute('aria-invalid') === 'true') ?? candidates[0] ?? null
}

/** Like focusableIn, but a `[hidden]` ancestor ABOVE the wrapper (the
 * inactive notebook page's own box) does not disqualify a control: this is
 * the probe a notebook uses to decide whether a page WOULD be fixable once
 * revealed. A `[hidden]` ancestor inside the wrapper still disqualifies it. */
function probeFocusableIn(wrapper: HTMLElement): HTMLElement | null {
  const candidates = [...wrapper.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]), textarea, select, button, [tabindex]',
  )].filter((el) => {
    if (!isFocusableCandidate(el)) return false
    for (let anc: HTMLElement | null = el.parentElement; anc && anc !== wrapper; anc = anc.parentElement) {
      if (anc.hasAttribute('hidden')) return false
    }
    return true
  })
  return candidates.find((el) => el.getAttribute('aria-invalid') === 'true') ?? candidates[0] ?? null
}

/** A notebook's error-focus attempt: returns true when it has scheduled a
 * focus (revealing a shown page with a fixable targeted control), false
 * when no shown page has one, so the caller can move to the next targeted
 * field instead of giving up. */
type NotebookAttempt = (wanted: ReadonlySet<string>) => boolean

const NotebookAttemptContext = createContext<{
  register: (node: LayoutContainerNode, attempt: NotebookAttempt) => void
  unregister: (node: LayoutContainerNode) => void
} | null>(null)

function focusField(root: HTMLElement | null, name: string): boolean {
  if (!root) return false
  const escaped = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const wrapper = root.querySelector<HTMLElement>(`[data-field-name="${escaped}"]`)
  const target = wrapper ? focusableIn(wrapper) : null
  if (!target) return false
  target.focus()
  return true
}

function focusNearestAlert(root: HTMLElement | null): void {
  let el: HTMLElement | null = root
  while (el) {
    const alert = el.querySelector<HTMLElement>('[role="alert"]')
    if (alert) {
      alert.focus()
      return
    }
    el = el.parentElement
  }
}

function LayoutFormInner<T>({
  descriptor,
  draft,
  onFieldChange,
  entity,
  recordId,
  hidden,
}: LayoutFormProps<T>) {
  const fieldsByName = new Map(descriptor.fields.map((f) => [f.name, f]))
  const nodes = normalizeLayout(descriptor)
  const rootRef = useRef<HTMLDivElement>(null)
  const feedback = useFieldErrorFeedback()
  const handledRef = useRef<unknown>(null)
  const notebookAttempts = useRef(new Map<LayoutContainerNode, NotebookAttempt>())
  const registerNotebookAttempt = useCallback((node: LayoutContainerNode, attempt: NotebookAttempt) => {
    notebookAttempts.current.set(node, attempt)
  }, [])
  const unregisterNotebookAttempt = useCallback((node: LayoutContainerNode) => {
    notebookAttempts.current.delete(node)
  }, [])
  const notebookAttemptRegistry = useMemo(
    () => ({ register: registerNotebookAttempt, unregister: unregisterNotebookAttempt }),
    [registerNotebookAttempt, unregisterNotebookAttempt],
  )

  useEffect(() => {
    const { error, fieldNames } = feedback
    if (!error) {
      // Error cleared (commit, reset, edit): the next distinct error must
      // be handled again, so drop the once-per-error guard.
      handledRef.current = null
      return
    }
    if (handledRef.current === error) return
    handledRef.current = error
    const wanted = new Set(fieldNames)
    const attempted = new Set<LayoutContainerNode>()
    for (const { leaf, notebook } of fieldLeafEntries(nodes)) {
      if (!wanted.has(leaf.name)) continue
      if (!notebook) {
        if (focusField(rootRef.current, leaf.name)) return
        continue
      }
      // Delegate to a notebook only once, and only stop when it actually
      // claims a fixable control on a shown page: a hidden page or a
      // disabled control must not skip a later fixable field.
      if (attempted.has(notebook)) continue
      attempted.add(notebook)
      if (notebookAttempts.current.get(notebook)?.(wanted)) return
    }
    // No targeted field was fixable anywhere: land on the summary once.
    focusNearestAlert(rootRef.current)
    // `nodes` is recomputed per render from the descriptor; the error
    // identity is the only trigger.
  }, [feedback.error])

  return (
    <NotebookAttemptContext.Provider value={notebookAttemptRegistry}>
      {/* Stack spacing preserves the 20 px vertical rhythm between top-level
          header, groups and notebook sections (and keeps offsetTop working). */}
      <Stack ref={rootRef} spacing={2.5}>
        {nodes.map((node, i) => (
          <LayoutNodeView
            key={node.kind === 'field' ? node.name : (node.id ?? i)}
            node={node}
            fieldsByName={fieldsByName}
            draft={draft}
            onFieldChange={onFieldChange}
            entity={entity}
            recordId={recordId}
            hidden={hidden}
          />
        ))}
      </Stack>
    </NotebookAttemptContext.Provider>
  )
}

/**
 * The `variant: 'title'` rendering for a field leaf (docs/roadmaps/
 * responsive-displays.md, Phase 3) — a large, borderless-until-focus input
 * with the label as a placeholder instead of the normal boxed TextField.
 * Deliberately a thin wrapper around the SAME `TextField`, not a different
 * widget dispatch: the field stays a real text field — required/disabled
 * still apply, so the built-in asterisk/error affordances survive the
 * restyle. Only ever used for `type: 'text'` fields in practice (the
 * synthesized form header's title field, or an explicit layout opting in).
 */
function TitleField({
  field,
  value,
  onChange,
  disabled,
}: {
  field: FieldDescriptor
  value: unknown
  onChange: (value: unknown) => void
  disabled: boolean
}) {
  const t = useT()
  const fieldError = useFieldError(field.name)
  return (
    <TextField
      variant="standard"
      placeholder={field.hideLabel ? undefined : t(fieldLabel(field))}
      required={field.required}
      disabled={disabled}
      fullWidth
      value={(value as string) ?? ''}
      onChange={(e) => onChange(e.target.value)}
      error={Boolean(fieldError)}
      helperText={fieldError}
      slotProps={{ input: { disableUnderline: true } }}
      sx={{
        '& .MuiInputBase-root.Mui-disabled': {
          px: 1,
          py: 0.25,
          borderRadius: '6px',
        },
        '& .MuiInputBase-input': {
          fontSize: typeScale.h3.fontSize,
          fontWeight: typeScale.h3.fontWeight,
          lineHeight: typeScale.h3.lineHeight,
          padding: 0,
        },
      }}
    />
  )
}

/**
 * One RUNTIME (stored) page's editor — a user-created tab, as opposed to a
 * declared `page` layout node (docs/roadmaps/responsive-displays.md, Phase
 * 5). Mirrors the declared pages' "stay mounted, toggle `hidden`" posture
 * (Architecture decision 6) via its OWN local title/content state, which is
 * how a dirty edit here survives switching to another tab and back WITHOUT
 * touching the record's form draft at all — `NotebookOps.update` is the only
 * write path, so saving a page can never dirty the form store.
 */
function StoredPageEditor({
  page,
  hidden,
  ops,
  onSaved,
  onDeleted,
}: {
  page: NotebookPageRecord
  hidden: boolean
  ops: NonNullable<ReturnType<typeof useNotebookOps>>
  onSaved: (updated: NotebookPageRecord) => void
  onDeleted: (id: string) => void
}) {
  const t = useT()
  const titleId = useId()
  const contentId = useId()
  const [title, setTitle] = useState(page.title)
  const [content, setContent] = useState(page.content)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<SerializedError | null>(null)
  const dirty = title !== page.title || content !== page.content

  const onSave = () => {
    setBusy(true)
    setError(null)
    void ops
      .update(page.id, { title, content })
      .then(onSaved)
      .catch((e: unknown) => {
        setError(serializeError(toApiError(e)))
        // Revert to the last known-good values — the same
        // revert-and-ErrorAlert posture Kanban/Calendar's optimistic field
        // move takes on a rejected write.
        setTitle(page.title)
        setContent(page.content)
      })
      .finally(() => setBusy(false))
  }

  const onDelete = () => {
    setBusy(true)
    setError(null)
    void ops
      .remove(page.id)
      .then(() => onDeleted(page.id))
      .catch((e: unknown) => {
        setError(serializeError(toApiError(e)))
        setBusy(false)
      })
  }

  return (
    <Box hidden={hidden}>
      <Stack spacing={2}>
        <ErrorAlert error={error} />
        <Box>
          <Box
            component="label"
            htmlFor={titleId}
            sx={{
              display: 'block',
              marginBottom: 0.5,
              fontSize: '0.8125rem',
              lineHeight: '1.125rem',
              fontWeight: 600,
            }}
          >
            {t('Title')}
          </Box>
          <TextField
            id={titleId}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={busy}
            fullWidth
          />
        </Box>
        <Box>
          <Box
            component="label"
            htmlFor={contentId}
            sx={{
              display: 'block',
              marginBottom: 0.5,
              fontSize: '0.8125rem',
              lineHeight: '1.125rem',
              fontWeight: 600,
            }}
          >
            {t('Content')}
          </Box>
          <TextField
            id={contentId}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            disabled={busy}
            fullWidth
            multiline
            minRows={4}
          />
        </Box>
        <Stack direction="row" spacing={1}>
          <Button variant="contained" size="small" disabled={busy || !dirty} onClick={onSave}>
            {t('Save')}
          </Button>
          <Button color="error" size="small" disabled={busy} onClick={onDelete}>
            {t('Delete')}
          </Button>
        </Stack>
      </Stack>
    </Box>
  )
}

/**
 * A `notebook` node (docs/roadmaps/responsive-displays.md, Phase 4): MUI
 * `Tabs` (scrollable, so an overflowing tab strip never breaks layout) over
 * `normalizeLayout`'s validated `page` children — each page's title doubles
 * as its tab label. The active tab is local, ephemeral state: switching
 * pages never touches the form draft, and every page's content stays
 * MOUNTED at all times (`hidden`, never a conditional `{active === i && …}`)
 * — an inactive page's fields keep their mount effects (pictures, relation
 * widgets) alive and never lose in-progress state, and a dirty draft on one
 * page survives switching to another and back (Architecture decision 6).
 *
 * Phase 5 appends RUNTIME pages after the declared ones, in the SAME tab
 * strip, when a `NotebookOpsProvider` is mounted and the record has an id —
 * absent either, the notebook renders its declared pages alone, inert, the
 * same posture RelationOps/GraphOps take for a host with no wiring. Stored
 * tab keys are namespaced (`s:` / `d:`) so a declared id can never collide
 * with a stored row's UUID.
 */
function NotebookNode({
  node,
  fieldsByName,
  draft,
  onFieldChange,
  entity,
  recordId,
  hidden,
}: {
  /** Validated by `normalizeLayout`: every child is a `page` (a titled
   * container) — never anything else. */
  node: LayoutContainerNode
  fieldsByName: Map<string, FieldDescriptor>
  draft: Record<string, unknown>
  onFieldChange: (name: string, value: unknown) => void
  entity: string
  recordId: string | null
  hidden?: ReadonlySet<string>
}) {
  const t = useT()
  const [selected, setSelected] = useState(0)
  const pages = node.children as LayoutContainerNode[]
  const callerGroups = useSessionStore((s) => s.identity?.groups ?? NO_GROUPS)
  const conditionRecord = useConditionRecord(draft)
  // A page whose every field is hidden right now (invisible, states.visible,
  // groups) has nothing to show: its tab goes too — e.g. a contact's
  // "Companies" page vs a company's "Contacts" page, by its kind.
  const pageShown = pages.map((page) =>
    hasVisibleField(page, fieldsByName, conditionRecord, callerGroups, hidden),
  )
  const firstShown = Math.max(pageShown.indexOf(true), 0)
  // The selected tab may just have hidden itself: fall back to the first one shown.
  const active = selected < pages.length && !pageShown[selected] ? firstShown : selected
  const setActive = setSelected

  // Failed-save recovery (see LayoutFormInner): the parent walks targeted
  // fields in normalized order and delegates to this notebook only when no
  // earlier field was fixable. The attempt probes shown pages in order and
  // claims the notebook only when a page has a focusable targeted control;
  // otherwise it returns false so the parent moves to the next field. A
  // page whose tab is hidden (pageShown false) is never revealed, and
  // neither is a disabled control.
  const rootRef = useRef<HTMLElement>(null)
  const feedback = useFieldErrorFeedback()
  const notebookAttempts = useContext(NotebookAttemptContext)
  const [pendingPages, setPendingPages] = useState<number[]>([])

  const attemptFocus = useCallback((wanted: ReadonlySet<string>): boolean => {
    const candidates: number[] = []
    pages.forEach((page, i) => {
      if (!pageShown[i]) return
      for (const { leaf } of fieldLeafEntries([page])) {
        if (!wanted.has(leaf.name)) continue
        const wrapper = rootRef.current?.querySelector<HTMLElement>(
          `[data-field-name="${leaf.name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`,
        )
        if (wrapper && probeFocusableIn(wrapper)) {
          candidates.push(i)
          return // One candidate per page; keep scanning later pages.
        }
      }
    })
    if (candidates.length === 0) return false
    setPendingPages(candidates)
    if (active !== candidates[0]) setActive(candidates[0])
    return true
    // `pages`/`pageShown`/`active` are re-derived each render; the
    // registration effect below re-registers whenever this changes.
  }, [pages, pageShown, active])

  useEffect(() => {
    if (!notebookAttempts) return
    notebookAttempts.register(node, attemptFocus)
    return () => notebookAttempts.unregister(node)
  }, [notebookAttempts, node, attemptFocus])

  useEffect(() => {
    if (!feedback.error) {
      if (pendingPages.length > 0) setPendingPages([])
      return
    }
    if (pendingPages.length === 0 || pendingPages[0] !== active) return
    const page = pages[pendingPages[0]]
    for (const { leaf } of fieldLeafEntries([page])) {
      if (feedback.fieldNames.includes(leaf.name) && focusField(rootRef.current, leaf.name)) {
        setPendingPages([])
        return
      }
    }
    // This page yielded no focusable control after all: try the next
    // candidate page in order; only when none remain, land on the summary.
    const rest = pendingPages.slice(1)
    setPendingPages(rest)
    if (rest.length > 0) setActive(rest[0])
    else focusNearestAlert(rootRef.current)
  }, [pendingPages, active, feedback.error])

  const ops = useNotebookOps()
  const canWrite = usePermission('notebook_pages:notebook_pages:write')
  const [storedPages, setStoredPages] = useState<NotebookPageRecord[]>([])
  const [addBusy, setAddBusy] = useState(false)
  const [opsError, setOpsError] = useState<SerializedError | null>(null)

  // Re-fetch whenever the anchor changes (a different record, or the ops
  // wiring itself). No recordId yet (a brand-new record) means no pages can
  // exist for it — skip the call entirely rather than querying a null anchor.
  // A failed LIST degrades silently to "no stored pages" — same inert
  // posture as no NotebookOpsProvider mounted at all — rather than an
  // ErrorAlert: this is a background, supplementary fetch nobody asked for
  // (unlike Add/Save/Delete below, which DO surface failures, because a
  // user just took an action and needs to know it didn't work). A form over
  // a virtual entity whose id isn't a UUID (e.g. the App Store's `modules`)
  // is the concrete case this matters for — Go's anchor validation legitimately
  // rejects it, and that must never look like the whole form is broken.
  useEffect(() => {
    if (!ops || !recordId) {
      setStoredPages([])
      return
    }
    let cancelled = false
    ops
      .list(entity, recordId)
      .then((found) => {
        if (!cancelled) setStoredPages(found)
      })
      .catch(() => {
        if (!cancelled) setStoredPages([])
      })
    return () => {
      cancelled = true
    }
  }, [ops, entity, recordId])

  const onAdd = () => {
    if (!ops || !recordId) return
    setAddBusy(true)
    setOpsError(null)
    const newIndex = pages.length + storedPages.length
    ops
      .create(entity, recordId, t('New page'))
      .then((created) => {
        setStoredPages((prev) => [...prev, created])
        setActive(newIndex)
      })
      .catch((e: unknown) => setOpsError(serializeError(toApiError(e))))
      .finally(() => setAddBusy(false))
  }

  const onPageSaved = (updated: NotebookPageRecord) => {
    setStoredPages((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
  }

  // Simplest safe behavior on delete: fall back to the first tab (declared
  // Settings) rather than trying to keep some other stored page active
  // through an index shift.
  const onPageDeleted = (id: string) => {
    setStoredPages((prev) => prev.filter((p) => p.id !== id))
    setActive(0)
  }

  // Hidden entirely without the write permission (CreateBar's posture);
  // disabled with a hint until the record has an id (the picture widgets'
  // exact posture) when the permission IS granted.
  const showAdd = ops != null && canWrite
  const addButton = (
    <Button size="small" disabled={addBusy || !recordId} onClick={onAdd}>
      {t('+ Add page')}
    </Button>
  )

  return (
    <Box ref={rootRef}>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: 'center', borderBottom: 1, borderColor: 'divider', mb: 2 }}
      >
        <Tabs
          value={active}
          onChange={(_event, value: number) => setActive(value)}
          variant="scrollable"
          scrollButtons="auto"
          sx={{
            flexGrow: 1,
            minWidth: 0,
            minHeight: 0,
            borderBottom: 0,
            '& .MuiTabScrollButton-root.Mui-disabled': { display: 'none' },
          }}
        >
          {pages.map((page, i) =>
            pageShown[i] ? <Tab key={`d:${page.id ?? i}`} value={i} label={t(page.title ?? '')} /> : null,
          )}
          {storedPages.map((page, i) => (
            // Stored titles are user data, never translated (msgids are
            // static developer strings; a record's own page title is not).
            <Tab key={`s:${page.id}`} value={pages.length + i} label={page.title} />
          ))}
        </Tabs>
        {showAdd ? (
          recordId ? (
            addButton
          ) : (
            <Tooltip title={t('Available once the record has been saved.')}>
              <span>{addButton}</span>
            </Tooltip>
          )
        ) : null}
      </Stack>
      <ErrorAlert error={opsError} />
      {pages.map((page, i) => (
        <Box key={`d:${page.id ?? i}`} hidden={active !== i}>
          <Stack spacing={2.5}>
            {page.children.map((child, j) => (
              <LayoutNodeView
                key={child.kind === 'field' ? child.name : (child.id ?? j)}
                node={child}
                fieldsByName={fieldsByName}
                draft={draft}
                onFieldChange={onFieldChange}
                entity={entity}
                recordId={recordId}
                hidden={hidden}
              />
            ))}
          </Stack>
        </Box>
      ))}
      {ops
        ? storedPages.map((page, i) => (
            <StoredPageEditor
              key={`s:${page.id}`}
              page={page}
              hidden={active !== pages.length + i}
              ops={ops}
              onSaved={onPageSaved}
              onDeleted={onPageDeleted}
            />
          ))
        : null}
    </Box>
  )
}

/** Whether a layout subtree renders at least one field right now. A
 * page with no field leaf at all (pure structure) counts as shown. */
function hasVisibleField(
  node: LayoutNode,
  fieldsByName: Map<string, FieldDescriptor>,
  conditionRecord: Record<string, unknown>,
  callerGroups: string[],
  hidden?: ReadonlySet<string>,
): boolean {
  const leaves: LayoutFieldNode[] = []
  const walk = (n: LayoutNode) => (n.kind === 'field' ? leaves.push(n) : n.children.forEach(walk))
  walk(node)
  if (leaves.length === 0) return true
  return leaves.some((leaf) => {
    if (hidden?.has(leaf.name)) return false
    const field = fieldsByName.get(leaf.name)
    return field ? isFieldVisible(field, conditionRecord, callerGroups) : false
  })
}

/**
 * `offsetTop`'s own `mt`, forced with `!important`: a plain `sx.mt` on a
 * `Stack` child loses to Stack's OWN generated sibling-margin rule (`&
 * > :not(style) ~ :not(style)`, a higher-specificity selector than this
 * node's single emotion class) — without `!important` a negative offsetTop
 * meant to CLOSE the gap between two top-level nodes (both direct children
 * of the form's own outer `Stack spacing={2.5}`) would silently do nothing.
 * Harmless on a `columns` grid parent too: CSS Grid's `gap` is never
 * margin-based, so there's no rule to fight there in the first place.
 */
function offsetTopSx(node: LayoutContainerNode): string | undefined {
  return node.offsetTop !== undefined ? `${node.offsetTop}rem !important` : undefined
}

function LayoutNodeView({
  node,
  fieldsByName,
  draft,
  onFieldChange,
  entity,
  recordId,
  hidden,
}: {
  node: LayoutNode
  fieldsByName: Map<string, FieldDescriptor>
  draft: Record<string, unknown>
  onFieldChange: (name: string, value: unknown) => void
  entity: string
  recordId: string | null
  hidden?: ReadonlySet<string>
}) {
  const t = useT()
  const callerGroups = useSessionStore((s) => s.identity?.groups ?? NO_GROUPS)
  // What conditions read: the draft plus the form's context (form-context.tsx).
  const conditionRecord = useConditionRecord(draft)

  if (node.kind === 'field') {
    if (hidden?.has(node.name)) return null
    const field = fieldsByName.get(node.name)
    // normalizeLayout already guarantees every leaf resolves for a registered
    // descriptor — this can't actually be missing outside a test fixture bug.
    if (!field) return null
    // Declarative states (Phase 2), reevaluated against the CURRENT draft on
    // every render — draft changes re-render this component (Zustand
    // subscription), so visibility/readOnly react to the user's own edits
    // with zero extra plumbing. Hidden (static `invisible` or `states.visible:
    // false`) UNMOUNTS the field; its draft value is untouched, so toggling
    // states.visible back on shows it unchanged. `field.groups` is the same
    // static-hide family — see FieldDescriptor.groups's doc on why this is a
    // UX mirror, not the security boundary.
    if (!isFieldVisible(field, conditionRecord, callerGroups)) return null
    const stateReadOnly = field.states?.readOnly
      ? evaluateCondition(field.states.readOnly, conditionRecord)
      : false
    // Static readOnly (docs/roadmaps/app-store.md, Phase 2) OR's in alongside
    // compute and the declarative states.readOnly — static wins, since
    // nothing here can turn it back on.
    const disabled = Boolean(field.compute) || field.readOnly === true || stateReadOnly
    if (node.variant === 'title') {
      return (
        <Box data-field-name={node.name} sx={{ flex: '1 1 140px', minWidth: 0 }}>
          <TitleField
            field={field}
            value={draft[node.name]}
            onChange={(value) => onFieldChange(node.name, value)}
            disabled={disabled}
          />
        </Box>
      )
    }
    const Widget = fieldWidget(field)
    return (
      <Box data-field-name={node.name}>
        <Widget
          field={field}
          value={draft[node.name]}
          onChange={(value) => onFieldChange(node.name, value)}
          onChangeField={onFieldChange}
          disabled={disabled}
          entity={entity}
          recordId={recordId}
          draft={draft}
        />
      </Box>
    )
  }

  // `notebook` renders its `page` children itself (each needs its own tab +
  // visibility toggle, not the flat concatenated `children` every other
  // container kind uses below) — handled before that generic computation so
  // a notebook never pays for building an unused children array, and never
  // falls through to a kind-agnostic renderer that knows nothing about tabs.
  if (node.kind === 'notebook') {
    return (
      <NotebookNode
        node={node}
        fieldsByName={fieldsByName}
        draft={draft}
        onFieldChange={onFieldChange}
        entity={entity}
        recordId={recordId}
        hidden={hidden}
      />
    )
  }

  const children = node.children.map((child, i) => (
    <LayoutNodeView
      key={child.kind === 'field' ? child.name : (child.id ?? i)}
      node={child}
      fieldsByName={fieldsByName}
      draft={draft}
      onFieldChange={onFieldChange}
      entity={entity}
      recordId={recordId}
      hidden={hidden}
    />
  ))

  // `columns` is a rendering hint orthogonal to `kind` (docs/roadmaps/
  // responsive-displays.md, Phase 3): a CSS grid of up to `columns` columns,
  // collapsing to one when the container itself — never the viewport — is
  // narrower than `layout.formTwoColumnMinWidth`. `containerType` is set on
  // an OUTER wrapper (a container query can't target the element it sizes),
  // so this works self-contained wherever the node renders: full-width on
  // the form page, or single-column inside the relation wizard's narrow
  // dialog — no cooperation needed from the caller.
  if (node.columns) {
    // columnWidths (opt-in, e.g. propertymanagement's floor_area|uom_id
    // split): relative `fr` ratios instead of the default `repeat(N, 1fr)`
    // even split — "resizable" in the sense that a module DECLARES the
    // ratio it wants (2:1, 3:2, ...) rather than a live end-user drag
    // handle, matching every other rendering hint in this DSL being plain
    // JSON, not stateful UI. Length must match `columns`; falls back to the
    // even split otherwise (a mismatch is a descriptor bug, not something
    // to guess at render time).
    const gridTemplateColumns =
      node.columnWidths && node.columnWidths.length === node.columns
        ? node.columnWidths.map((w) => `${w}fr`).join(' ')
        : `repeat(${node.columns}, 1fr)`
    // minWidth (opt-in, e.g. a `columns` group NESTED inside another
    // column): overrides the 640px default, which never activates for a
    // sub-split that never reaches that width on its own — see
    // descriptor.ts's own doc comment on minWidth.
    const containerMinWidth = node.minWidth ?? layoutTokens.formTwoColumnMinWidth
    return (
      <Box sx={{ containerType: 'inline-size', mt: offsetTopSx(node) }}>
        {node.title ? (
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            {t(node.title)}
          </Typography>
        ) : null}
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: '1fr',
            // Same vertical rhythm as a single-column group (Stack spacing 2.5),
            // and a wider gutter so side-by-side fields don't touch.
            rowGap: 2.5,
            columnGap: 3,
            alignItems: 'start',
            [`@container (min-width: ${containerMinWidth}px)`]: {
              gridTemplateColumns,
            },
          }}
        >
          {children}
        </Box>
      </Box>
    )
  }

  if (node.kind === 'row') {
    // The synthesized form header is the one row that must NOT stack on
    // phone — a picture beside a big title reads fine side-by-side even at
    // 360px, and stacking it would bury the title below an avatar-sized
    // image for no benefit. Every OTHER row (hand-authored ones included,
    // e.g. crminheritdemo's) stacks below 640px of its OWN container width,
    // never the viewport: a narrow relation wizard on a wide screen stacks
    // like any other narrow container, exactly as `columns` groups do.
    const isHeader = node.id === FORM_HEADER_ID
    if (isHeader) {
      return (
        <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: offsetTopSx(node) }}>
          {node.title ? (
            <Typography variant="subtitle2" sx={{ width: '100%' }}>
              {t(node.title)}
            </Typography>
          ) : null}
          {children}
        </Stack>
      )
    }
    return (
      <Box sx={{ containerType: 'inline-size', mt: offsetTopSx(node) }}>
        <Stack
          direction="column"
          spacing={2}
          sx={{
            alignItems: 'stretch',
            [`@container (min-width: ${layoutTokens.formTwoColumnMinWidth}px)`]: {
              flexDirection: 'row',
              alignItems: 'flex-start',
            },
          }}
        >
          {node.title ? (
            <Typography variant="subtitle2" sx={{ width: '100%' }}>
              {t(node.title)}
            </Typography>
          ) : null}
          {children}
        </Stack>
      </Box>
    )
  }

  if (node.kind === 'section') {
    return (
      <Box sx={{ mt: offsetTopSx(node) }}>
        {node.title ? (
          <Typography variant="subtitle1" sx={{ mb: 1, fontWeight: 600 }}>
            {t(node.title)}
          </Typography>
        ) : null}
        <Stack spacing={2}>{children}</Stack>
      </Box>
    )
  }

  // group — spacing MATCHES the pre-layout-tree FormRenderer's flat Stack, so
  // the implicit (no explicit `layout`) case renders pixel-equivalent: the
  // outer form Stack (spacing 2.5) plus this inner one (spacing 2.5) produce
  // the exact same vertical rhythm as the old single flat Stack did — nesting
  // doesn't compound MUI's Stack spacing, it only adds a transparent wrapper.
  return (
    <Stack spacing={2.5} sx={{ mt: offsetTopSx(node) }}>
      {node.title ? <Typography variant="subtitle2">{t(node.title)}</Typography> : null}
      {children}
    </Stack>
  )
}
