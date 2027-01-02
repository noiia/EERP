'use client'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import ReactGridLayout, { getCompactor, useContainerWidth, verticalCompactor } from 'react-grid-layout'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Container from '@mui/material/Container'
import Drawer from '@mui/material/Drawer'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import Skeleton from '@mui/material/Skeleton'
import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import useMediaQuery from '@mui/material/useMediaQuery'
import { alpha, useTheme, type Theme } from '@mui/material/styles'
import { BannerScope, BannerSlot, byPrefixAndName, createPictureClient, erpPath, FontAwesomeIcon, IntentLink, useT, ViewBanner } from '@eerp/core-front'
import type { PublishedTable } from '@/lib/website-settings'
import { previewBlock } from '@/website/editor-actions'
import { addBlock, applyGeometry, geometryChanged, GRID, removeBlock, rowsPx, updateConfig } from '@/website/layout-ops'
import { SITE_PHONE_TYPE, SiteTheme } from '@/website/SiteTheme'
import { stackOrder, type Block } from '@/website/types'
import { BLOCK_LABELS, BlockIcon, BlockPalette, blockCaption } from './BlockPalette'
import { BlockSettings, PublishFields } from './BlockSettings'
import { InspectorHeader, InspectorSection } from './Inspector'

// The page builder: ERP chrome (toolbar, settings panel) around a pasteboard holding
// the page itself — rendered in the site's own theme (SiteTheme), so what is drawn on
// the sheet is the site as visitors see it and everything around it is the tool. The
// ERP accent marks the editor's own affordances only (hover, selection, block tags,
// resize handles); it never appears inside the page.

const PANEL_WIDTH = 340
/** The phone preview's width: a common phone's CSS width. */
const PHONE_WIDTH = 390
// With a background section on the page, blocks must be able to sit over it: free
// placement (no packing, overlap allowed) instead of the default vertical packing.
const OVERLAP = getCompactor(null, true)
const pictures = createPictureClient()

/** The page's background picture through the staff BFF (the public route would 404
 * on an unpublished page), or null. */
function useBackgroundUrl(pageId: string, on: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (on) pictures.find({ table: 'website_page', recordId: pageId, field: 'background' }).then((m) => live && setUrl(m ? pictures.url(m.id) : null), () => {})
    return () => { live = false }
  }, [pageId, on])
  return on ? url : null
}

/** Live preview: the public site's own BlockView, rendered server-side by a
 * Server Action (300 ms debounce, keyed by the block's type + config: moving or
 * resizing a block must not refetch its preview). */
function BlockPreview({ block, version }: { block: Block; version: number }) {
  const t = useT()
  // version: bumped when the editor publishes fields — the same config then reads more data.
  const key = JSON.stringify({ type: block.type, config: block.config, version })
  const [shown, setShown] = useState<{ key: string; node: ReactNode } | null>(null)
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      previewBlock(block, {}).then((node) => live && setShown({ key, node }), () => live && setShown({ key, node: null }))
    }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [key]) // `key` is what the preview depends on (type + config)
  if (shown?.key !== key) return <Skeleton variant="rectangular" height="100%" sx={{ minHeight: 48 }} />
  // Inert: a preview link must not navigate away from the editor nor take keyboard
  // focus (the block frame is the focus stop), and clicks select the block.
  return (
    <Box inert sx={{ pointerEvents: 'none', height: '100%' }}>
      {shown.node ?? (
        <Stack spacing={0.5} sx={{ height: '100%', minHeight: 48, alignItems: 'center', justifyContent: 'center', textAlign: 'center', p: 2, color: 'text.secondary' }}>
          <BlockIcon type={block.type} />
          <Typography variant="body2">{t('Nothing to show yet: configure this block.')}</Typography>
        </Stack>
      )}
    </Box>
  )
}

type Viewport = 'desktop' | 'phone'

export function PageEditor({ pageId, slug, title, layout: initial, background, published, save }: {
  pageId: string
  slug: string
  title: string
  layout: Block[]
  /** The page's background picture flag and parallax (set in the page form). */
  background?: { on: boolean; parallax: boolean }
  published: PublishedTable[]
  save: (layout: Block[]) => Promise<string | null>
}) {
  const t = useT()
  const theme = useTheme()
  const narrow = useMediaQuery((th: Theme) => th.breakpoints.down('md'))
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true })
  const [layout, setLayout] = useState(initial)
  const [savedJSON, setSavedJSON] = useState(() => JSON.stringify(initial))
  const [selected, setSelected] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [viewport, setViewport] = useState<Viewport>('desktop')
  const [pub, setPub] = useState(published) // updated in place when a block publishes fields
  const [pubVersion, setPubVersion] = useState(0)
  // Draft history: snapshots of the unsaved layout, so a move, add, delete or
  // settings edit can be undone without touching the saved page. Save never
  // clears it (undoing past a save simply makes the draft dirty again).
  const [past, setPast] = useState<string[]>([])
  const [future, setFuture] = useState<string[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false) // narrow: page settings in the drawer
  const lastRecordAtRef = useRef(0)
  const dragStartRef = useRef<Block[] | null>(null)
  // Element id to focus once the next layout render has mounted its frame.
  // Focusing synchronously in a delete/undo handler would target a frame
  // that is about to unmount, dropping focus to the body.
  const pendingFocusIdRef = useRef<string | null>(null)
  const dirty = JSON.stringify(layout) !== savedJSON
  const phone = narrow || viewport === 'phone' // the stacked projection: a real phone, or its preview
  const bgUrl = useBackgroundUrl(pageId, !!background?.on)
  const pagePub = pub.find((p) => p.table === 'website_page')
  // Sections first: later children paint on top, so blocks over a section stay clickable.
  const painted = [...layout.filter((b) => b.type === 'section'), ...layout.filter((b) => b.type !== 'section')]
  // The editor's own accent, read from the ERP theme here: inside the sheet the site theme rules.
  const accent = theme.palette.primary.main
  const onAccent = theme.palette.primary.contrastText

  useEffect(() => {
    if (!dirty) return
    const guard = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])

  useEffect(() => {
    const id = pendingFocusIdRef.current
    if (!id) return
    // A restored block's frame may mount a tick after this effect (the grid
    // mounts its children from its own state), so retry until it appears
    // instead of giving up on the first miss.
    let cancelled = false
    let attempts = 0
    const tryFocus = () => {
      if (cancelled) return
      const el = document.getElementById(id)
      if (el) {
        pendingFocusIdRef.current = null
        el.focus({ preventScroll: true })
        return
      }
      if (++attempts > 20) {
        pendingFocusIdRef.current = null
        return
      }
      setTimeout(tryFocus, 0)
    }
    tryFocus()
    return () => { cancelled = true }
  }, [layout])

  async function onSave() {
    if (saving) return
    setSaving(true)
    const err = await save(layout)
    setSaving(false)
    // '' = a failure with no server message: the fallback is translated here, client-side.
    if (err !== null) return setError(err || t('Could not save.'))
    setError(null)
    setSavedJSON(JSON.stringify(layout))
  }
  /** Records `prev` (the layout before a draft edit) on the undo stack. A
   * coalesced burst (typing in the settings, one drag) records once, at its
   * start, so undo returns to before the burst rather than a keystroke ago. */
  function recordHistory(prev: Block[], coalesce = false) {
    const now = Date.now()
    if (coalesce && now - lastRecordAtRef.current < 1000) return
    // Only coalesced (burst) records move the window: a discrete edit (add,
    // delete, drag stop) must not swallow a settings edit that follows it
    // within a second, which would merge two changes into one undo step.
    if (coalesce) lastRecordAtRef.current = now
    const json = JSON.stringify(prev)
    setPast((p) => (p[p.length - 1] === json ? p : [...p.slice(-49), json]))
    setFuture([])
  }
  /** The next block in `before` layout order after `removedId` that survives
   * in `after`, else the previous such block. */
  const survivingNeighbor = (before: Block[], after: Block[], removedId: string): Block | undefined => {
    const idx = before.findIndex((b) => b.id === removedId)
    if (idx < 0) return undefined
    const surviving = new Set(after.map((b) => b.id))
    for (let i = idx + 1; i < before.length; i++) if (surviving.has(before[i].id)) return before[i]
    for (let i = idx - 1; i >= 0; i--) if (surviving.has(before[i].id)) return before[i]
    return undefined
  }
  const restore = (json: string) => {
    const restored = JSON.parse(json) as Block[]
    lastRecordAtRef.current = 0
    const reAdded = restored.find((b) => !layout.some((prev) => prev.id === b.id))
    setLayout(restored)
    if (reAdded) {
      // Undoing a delete (or redoing an add) brings a block back: select it
      // and focus its frame once it has mounted.
      setSelected(reAdded.id)
      pendingFocusIdRef.current = `editor-frame-${reAdded.id}`
    } else if (selected && !restored.some((b) => b.id === selected)) {
      // The selected block leaves with this restore (e.g. redoing a delete):
      // move selection and focus to a surviving neighbour instead of the
      // frame that is about to unmount.
      const neighbor = survivingNeighbor(layout, restored, selected)
      setSelected(neighbor?.id ?? null)
      pendingFocusIdRef.current = neighbor ? `editor-frame-${neighbor.id}` : 'page-editor-save'
    }
  }
  const undo = () => {
    if (!past.length) return
    const prev = past[past.length - 1]
    setFuture((f) => [...f, JSON.stringify(layout)])
    setPast(past.slice(0, -1))
    restore(prev)
  }
  const redo = () => {
    if (!future.length) return
    const next = future[future.length - 1]
    setPast((p) => [...p, JSON.stringify(layout)])
    setFuture(future.slice(0, -1))
    restore(next)
  }

  /** Drag/resize stop: record the snapshot captured at the start, but only if
   * the final geometry differs from it. Decided against the captured snapshot
   * (not the current `layout`, which `onLayoutChange` already mutated), so a
   * drag ending back in place records nothing and undo never lands on an
   * intermediate position. */
  const onGeometryStop = (rgl: readonly { i: string; x: number; y: number; w: number; h: number }[]) => {
    const before = dragStartRef.current
    dragStartRef.current = null
    if (before && geometryChanged(before, rgl)) recordHistory(before)
  }

  // Focus bookkeeping: selecting a block focuses its frame, and deselecting
  // (Esc, panel close) returns focus to the frame instead of dropping it.
  const selectedRef = useRef<string | null>(null)
  selectedRef.current = selected
  const deselectRef = useRef<() => void>(() => {})
  deselectRef.current = () => {
    const id = selectedRef.current
    setSelected(null)
    if (id) document.getElementById(`editor-frame-${id}`)?.focus({ preventScroll: true })
  }

  // Shortcuts: Ctrl/Cmd+S saves, Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z / Ctrl/Cmd+Y
  // undo and redo draft edits (not in a field, where the native undo belongs),
  // Esc closes the block settings (not while a menu, a list or a dialog is
  // open, nor in a field — Esc belongs to those first).
  const saveRef = useRef(onSave)
  saveRef.current = onSave
  const undoRef = useRef(undo)
  undoRef.current = undo
  const redoRef = useRef(redo)
  redoRef.current = redo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveRef.current()
      } else if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')
        && !(e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]'))) {
        e.preventDefault()
        if (e.key.toLowerCase() === 'y' || e.shiftKey) redoRef.current()
        else undoRef.current()
      } else if (e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('input, textarea, [role="menu"], [role="listbox"], [role="dialog"]'))) {
        deselectRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /** Selects a block and brings it into view (from the block list). */
  const reveal = (id: string) => {
    setSelected(id)
    const el = document.getElementById(`editor-frame-${id}`)
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    el?.focus({ preventScroll: true })
  }

  const block = layout.find((b) => b.id === selected)
  const settings = (
    <Box data-testid="block-settings">
      {block ? (
        <>
          <InspectorHeader icon={<BlockIcon type={block.type} />} title={t(BLOCK_LABELS[block.type])} caption={blockCaption(block)} onClose={() => deselectRef.current()} />
          <Box sx={{ p: 2 }}>
            <BlockSettings
              block={block}
              published={pub}
              onPublished={(tb) => { setPub((p) => p.map((x) => (x.table === tb.table ? tb : x))); setPubVersion((v) => v + 1) }}
              onChange={(config) => { recordHistory(layout, true); setLayout((l) => updateConfig(l, block.id, config)) }}
              onDelete={() => {
                recordHistory(layout)
                const after = removeBlock(layout, block.id)
                const neighbor = survivingNeighbor(layout, after, block.id)
                setLayout(after)
                setSelected(neighbor?.id ?? null)
                // Focus the neighbour (or a stable toolbar control when no
                // blocks remain) after the deleted frame unmounts, never
                // synchronously on the frame being removed.
                pendingFocusIdRef.current = neighbor ? `editor-frame-${neighbor.id}` : 'page-editor-save'
              }}
            />
          </Box>
        </>
      ) : (
        <>
          <InspectorHeader icon={<FontAwesomeIcon icon={byPrefixAndName.fas.file} />} title={t('Page')} caption={`/${slug}`}
            onClose={narrow ? () => setSettingsOpen(false) : undefined} />
          <Stack spacing={2} sx={{ p: 2 }}>
            <InspectorSection title={t('Blocks')} hint={t('Select a block on the page or in this list to configure it.')}>
              {layout.length === 0 ? (
                <Typography variant="body2" color="text.secondary">{t('No blocks yet.')}</Typography>
              ) : (
                <List dense disablePadding aria-label={t('Blocks')} sx={{ mx: -1 }}>
                  {stackOrder(layout).map((b) => (
                    <ListItemButton key={b.id} onClick={() => reveal(b.id)} sx={{ borderRadius: 1, py: 0.25 }}>
                      <ListItemIcon sx={{ minWidth: 30, color: 'text.secondary' }}><BlockIcon type={b.type} /></ListItemIcon>
                      <ListItemText primary={t(BLOCK_LABELS[b.type])} secondary={blockCaption(b) || undefined}
                        slotProps={{ secondary: { noWrap: true } }} />
                    </ListItemButton>
                  ))}
                </List>
              )}
            </InspectorSection>
            <InspectorSection title={t('Page background')}
              hint={t('Set a background picture (and parallax) in the page form; add a Background section block for a colored band.')}>
              <Button size="small" variant="outlined" component={IntentLink} href={erpPath(`/website/pages/${pageId}`)} sx={{ alignSelf: 'flex-start' }}>
                {t('Open the page form')}
              </Button>
              {background?.on && pagePub && (
                <PublishFields table={pagePub} used={['background', 'background_parallax']}
                  onPublished={(tb) => setPub((p) => p.map((x) => (x.table === tb.table ? tb : x)))} />
              )}
            </InspectorSection>
            <Typography variant="caption" color="text.secondary">{t('Ctrl+S saves the page. Esc closes the block settings.')}</Typography>
          </Stack>
        </>
      )}
    </Box>
  )

  const frame = (b: Block, extra?: object) => {
    const on = selected === b.id
    const caption = blockCaption(b)
    return {
      id: `editor-frame-${b.id}`,
      onClick: (e: { currentTarget: HTMLElement }) => { setSelected(b.id); e.currentTarget.focus({ preventScroll: true }) },
      onKeyDown: (e: ReactKeyboardEvent) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setSelected(b.id) }
      },
      tabIndex: 0,
      role: 'button',
      'aria-pressed': on,
      'aria-label': caption ? `${t(BLOCK_LABELS[b.type])}: ${caption}` : t(BLOCK_LABELS[b.type]),
      'data-testid': `editor-block-${b.id}`,
      sx: {
        position: 'relative', overflow: 'hidden', cursor: on ? 'move' : 'pointer', borderRadius: '2px',
        // Idle: a faint dashed edge, so an empty or transparent block can still be found.
        // Hover: the accent edge and the block's tag. Selected: a thicker edge, tag kept.
        outline: on ? `2px solid ${accent}` : `1px dashed ${alpha(theme.palette.grey[600], 0.35)}`,
        outlineOffset: on ? 0 : -1,
        '&:hover, &:focus-visible': { outline: `${on ? 2 : 1}px solid ${accent}`, outlineOffset: 0 },
        '& > .block-tag': { opacity: on ? 1 : 0 },
        '&:hover > .block-tag, &:focus-visible > .block-tag': { opacity: 1 },
        ...extra,
      },
      tag: (
        <Box className="block-tag" aria-hidden sx={{
          position: 'absolute', top: 0, left: 0, zIndex: 3, pointerEvents: 'none', display: 'flex', alignItems: 'center', gap: 0.75,
          maxWidth: '100%', px: 0.75, py: 0.25, borderBottomRightRadius: 4, bgcolor: accent, color: onAccent,
          fontFamily: theme.typography.fontFamily, fontSize: 11, fontWeight: 600, lineHeight: 1.6, whiteSpace: 'nowrap',
          transition: 'opacity 120ms',
        }}>
          <BlockIcon type={b.type} />{t(BLOCK_LABELS[b.type])}
        </Box>
      ),
    }
  }
  const framed = (b: Block, extra?: object) => {
    const { tag, ...props } = frame(b, extra)
    return <Box key={b.id} {...props}>{tag}<BlockPreview block={b} version={pubVersion} /></Box>
  }

  const empty = layout.length === 0 && (
    <Stack spacing={1.5} sx={{ alignItems: 'center', textAlign: 'center', py: 10, px: 2, color: 'text.secondary' }}>
      <Box sx={{ fontSize: 28, opacity: 0.6 }}><FontAwesomeIcon icon={byPrefixAndName.fas['layer-group']} /></Box>
      <Typography variant="h5" component="p" color="text.primary">{t('This page has no blocks yet')}</Typography>
      <Typography variant="body2" sx={{ maxWidth: '44ch' }}>{t('Add a hero, a text or any other block, then drag it into place and resize it from its corner.')}</Typography>
    </Stack>
  )

  // The editor's own banner scope: its notices (save result, the settings panel's
  // warnings) show in the canvas column, between the screen's left edge and the
  // fixed settings panel — the ERP page's slot spans the full width, under it.
  return (
    <BannerScope>
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>
      <Box sx={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <Stack component="header" direction="row" spacing={1} sx={{
            // No side padding: the ERP layout already insets the page once,
            // so the toolbar aligns with the message slot and the work surface.
            py: 1, alignItems: 'center', flexWrap: 'wrap', rowGap: 1, borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper',
          }}>
            <Tooltip title={t('Back to the page form')}>
              <IconButton component={IntentLink} href={erpPath(`/website/pages/${pageId}`)} aria-label={t('Back')} size="small" sx={{ ml: -0.5 }}>
                <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-left']} />
              </IconButton>
            </Tooltip>
            <Box sx={{ flex: 1, minWidth: 160 }}>
              <Typography variant="h5" component="h1" noWrap>{title}</Typography>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="caption" color="text.secondary" noWrap>/{slug}</Typography>
                {/* The save state, announced politely: the one place a save's outcome shows when it succeeds. */}
                <Typography variant="caption" role="status" aria-live="polite" noWrap
                  sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: dirty ? 'warning.main' : 'text.secondary' }}>
                  <Box component="span" aria-hidden sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: dirty ? 'warning.main' : 'success.main' }} />
                  {saving ? t('Saving…') : dirty ? t('Unsaved changes') : t('All changes saved')}
                </Typography>
              </Stack>
            </Box>
            {!narrow && (
              <ToggleButtonGroup size="small" exclusive value={viewport} aria-label={t('Preview width')}
                onChange={(_, v: Viewport | null) => v && setViewport(v)}>
                <ToggleButton value="desktop" aria-label={t('Desktop')}>
                  <Tooltip title={t('Desktop: drag and resize blocks')}><Box component="span" sx={{ display: 'inline-flex' }}><FontAwesomeIcon icon={byPrefixAndName.fas.desktop} /></Box></Tooltip>
                </ToggleButton>
                <ToggleButton value="phone" aria-label={t('Phone')}>
                  <Tooltip title={t('Phone: blocks stacked as visitors see them')}><Box component="span" sx={{ display: 'inline-flex' }}><FontAwesomeIcon icon={byPrefixAndName.fas['mobile-screen']} /></Box></Tooltip>
                </ToggleButton>
              </ToggleButtonGroup>
            )}
            <Tooltip title={t('Undo')}>
              <span><IconButton size="small" aria-label={t('Undo')} disabled={!past.length} onClick={undo}>
                <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-rotate-left']} />
              </IconButton></span>
            </Tooltip>
            <Tooltip title={t('Redo')}>
              <span><IconButton size="small" aria-label={t('Redo')} disabled={!future.length} onClick={redo}>
                <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-rotate-right']} />
              </IconButton></span>
            </Tooltip>
            {narrow && (
              <Button onClick={() => setSettingsOpen(true)}>{t('Settings')}</Button>
            )}
            <BlockPalette onAdd={(type) => { recordHistory(layout); setLayout((l) => addBlock(l, type)) }} />
            <Button href={`/${slug}`} target="_blank" rel="noopener" endIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['arrow-up-right-from-square']} />}>
              {t('View on site')}
            </Button>
            <Button id="page-editor-save" variant="contained" onClick={() => void onSave()} disabled={saving}
              startIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['floppy-disk']} />}>{t('Save')}</Button>
          </Stack>
          {/* One slot, one inset: every banner the editor raises has the same width. */}
          <BannerSlot sx={{ mt: 1 }} />
          <ViewBanner status="error" open={error !== null} onClose={() => setError(null)}>{error}</ViewBanner>
          {/* The pasteboard: a recessed surface, so the page reads as an object being edited. */}
          <Box onClick={(e) => { if (e.target === e.currentTarget) setSelected(null) }} sx={{
            flex: 1, p: { xs: 1, md: 3 },
            bgcolor: theme.palette.mode === 'light' ? alpha(theme.palette.text.primary, 0.06) : alpha('#000', 0.35),
          }}>
            <SiteTheme sx={{
              mx: 'auto', maxWidth: phone ? PHONE_WIDTH : 1200, minHeight: 360, borderRadius: phone && !narrow ? 3 : 0.5,
              boxShadow: '0 1px 2px rgba(0,0,0,0.08), 0 12px 32px -16px rgba(0,0,0,0.35)', transition: 'max-width 200ms',
              ...(phone && !narrow && SITE_PHONE_TYPE),
              ...(bgUrl && { backgroundImage: `url("${bgUrl}")`, backgroundSize: 'cover', backgroundPosition: 'center', backgroundAttachment: background?.parallax ? 'fixed' : 'scroll' }),
            }}>
              {/* Same width as the public site's Container, so blocks wrap as they will there. */}
              <Container maxWidth="lg" sx={{ py: phone ? 2 : 4, px: phone ? 2 : undefined, minWidth: 0 }}>
                <Box ref={containerRef} sx={{
                  // react-grid-layout's own chrome, in the editor's accent.
                  '& .react-grid-placeholder': { bgcolor: accent, opacity: 0.18, borderRadius: '2px' },
                  '& .react-grid-item > .react-resizable-handle': { zIndex: 4 },
                  '& .react-grid-item > .react-resizable-handle::after': { borderColor: accent, width: 7, height: 7 },
                }}>
                  {empty}
                  {phone ? (
                    // Phones: the public site's stacked projection, (y, x) order, no drag.
                    <Stack spacing={2}>
                      {stackOrder(layout).map((b) => framed(b, { minHeight: rowsPx(b.h) }))}
                    </Stack>
                  ) : mounted ? (
                    <ReactGridLayout
                      layout={layout.map((b) => ({ i: b.id, x: b.x, y: b.y, w: b.w, h: b.h }))}
                      width={width}
                      // margin 8 = the public grid's gap (GRID.gap).
                      gridConfig={{ cols: GRID.cols, rowHeight: GRID.rowHeight, margin: [GRID.gap, GRID.gap], containerPadding: [0, 0] }}
                      dragConfig={{ enabled: true }}
                      resizeConfig={{ enabled: true, handles: ['se', 'e', 's'] }}
                      compactor={layout.some((b) => b.type === 'section') ? OVERLAP : verticalCompactor}
                      onLayoutChange={(rgl) => setLayout((l) => applyGeometry(l, rgl))}
                      onDragStart={() => { dragStartRef.current = layout }}
                      onResizeStart={() => { dragStartRef.current = layout }}
                              onDragStop={onGeometryStop}
                      onResizeStop={onGeometryStop}
                    >
                      {painted.map((b) => framed(b))}
                    </ReactGridLayout>
                  ) : null}
                </Box>
              </Container>
            </SiteTheme>
          </Box>
        </Box>
        {!narrow && (
          // Fixed below the top bar (dense Toolbar = 48px), so the settings stay beside
          // whatever the user scrolled to. Not `sticky`: the ERP layout's overflowX box
          // is a scroll container that never scrolls, which would pin it to the page top.
          // The empty spacer keeps the canvas from running under it; `right` matches
          // the ERP layout's page inset, so the fixed panel's edge lands exactly on
          // the spacer's edge instead of overlapping the canvas by the inset.
          <Box sx={{ width: PANEL_WIDTH, flexShrink: 0 }}>
            <Box component="aside" aria-label={t('Settings')} sx={{
              position: 'fixed', top: 48, right: { sm: '16px', lg: '24px' }, bottom: 0, width: PANEL_WIDTH, overflowY: 'auto',
              zIndex: (th) => th.zIndex.drawer, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper',
            }}>
              {settings}
            </Box>
          </Box>
        )}
      </Box>
      {narrow && (
        // Space ran out: the inspector reflows into a bottom drawer instead of
        // reserving 340px beside a phone-width canvas. It opens for a selected
        // block, and for the page settings via the toolbar's Settings button.
        <Drawer anchor="bottom" open={block != null || settingsOpen} onClose={() => { setSelected(null); setSettingsOpen(false) }}
          slotProps={{ paper: { sx: { maxHeight: '80vh' } } }}>
          {settings}
        </Drawer>
      )}
    </Box>
    </BannerScope>
  )
}
