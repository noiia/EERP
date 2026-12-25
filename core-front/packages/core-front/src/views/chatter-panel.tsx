'use client'
import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useChatterOps, type ChatterMessageRecord } from './chatter-ops'
import { useT } from '../i18n/translate'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { AvatarWithPresence } from './presence-bubble'
import { layout } from './tokens'
import { useUiStore } from './ui-store'
import { CHATTER_REFRESH, useEntityRefreshStore } from './entity-refresh-store'
import { watchRecord } from './presence-store'
import { ReportChatterEntry } from './report-chatter-entry'
import { trackSave } from './save-feedback'
import { useSessionStore } from './session-store'
import { FeedSkeleton } from './skeletons'

const OPTIMISTIC_PREFIX = 'optimistic:'

interface FeedItem {
  // Stable React key so reconciling an optimistic message in place never unmounts it or replays .erp-appear.
  key: string
  record: ChatterMessageRecord
}

// The form chatter panel: a per-record activity feed — user-posted messages
// plus the form's own summary of an edit (renderers.tsx's FormRenderer posts
// a "log" entry after a successful update; see summarizeFieldChanges there).
// Sits beside the form on a wide screen, stacked below it on a narrow one
// (tokens.ts's `chatterBreakpoint`), resizable via a drag handle on its own
// left edge — a per-user layout preference persisted in useUiStore, shared
// across every entity (not per-entity like the list view's viewMode).
//
// Inert (renders nothing) with no ChatterOpsProvider mounted, the same
// "render inert, not a crash" posture every other Ops context takes.

const chatterMediaQuery = `@media (min-width:${layout.chatterBreakpoint}px)` as const

/**
 * Drag-to-resize the panel's own width from its LEFT edge (the panel sits at
 * the form's right). Plain mouse events — a single fixed-axis drag doesn't
 * earn a dependency; react-resizable ships only as react-grid-layout's own
 * internal, untyped-for-app-code peer (see layout.tsx's CSS-only import of
 * it), not a primitive this codebase's app code otherwise calls directly.
 */
function useHorizontalResize(width: number, setWidth: (w: number) => void, min: number, max: number) {
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null)

  useEffect(() => {
    function onMove(e: MouseEvent) {
      const drag = dragState.current
      if (!drag) return
      const next = drag.startWidth - (e.clientX - drag.startX)
      setWidth(Math.min(max, Math.max(min, next)))
    }
    function onUp() {
      dragState.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [min, max, setWidth])

  const setClamped = (next: number) => setWidth(Math.min(max, Math.max(min, next)))
  return {
    onMouseDown: (e: React.MouseEvent) => {
      dragState.current = { startX: e.clientX, startWidth: width }
      e.preventDefault()
    },
    // Keyboard equivalent of the drag (DESIGN.md: single-pointer actions
    // keep a keyboard equivalent). The handle sits on the panel's LEFT
    // edge, so ArrowLeft moves it left — widening, as a drag to the left
    // does — and ArrowRight narrows. Home/End hit the clamps.
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowLeft') setClamped(width + 8)
      else if (e.key === 'ArrowRight') setClamped(width - 8)
      else if (e.key === 'Home') setClamped(min)
      else if (e.key === 'End') setClamped(max)
      else return
      e.preventDefault()
    },
  }
}

// The separator summarizeFieldChanges (renderers.tsx) joins "<field> : <old>
// → <new>" changes on — one field per line. Splitting on it here is what
// turns the arrow back into a rendered icon at DISPLAY time; the stored body
// itself stays plain text (chatter_message.body is just a string column).
const ARROW = ' → '

/**
 * One changed-field line of a 'log' entry, in the "user - field : former
 * value -> new value" pattern: the arrow glyph is swapped for a rendered
 * FontAwesome icon. A line with no arrow (unexpected/legacy data) still
 * renders, plainly, rather than being dropped.
 */
function ChatterLogLine({ author, line }: { author: string; line: string }) {
  const arrowAt = line.indexOf(ARROW)
  if (arrowAt === -1) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {author} - {line}
      </Typography>
    )
  }
  return (
    <Typography
      variant="body2"
      component="div"
      sx={{ color: 'text.secondary', display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', minWidth: 0 }}
    >
      <span style={{ overflowWrap: 'anywhere' }}>
        {author} - {line.slice(0, arrowAt)}
      </span>
      <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-right-long']} size="xs" />
      <span style={{ overflowWrap: 'anywhere' }}>{line.slice(arrowAt + ARROW.length)}</span>
    </Typography>
  )
}

function ChatterEntry({ message }: { message: ChatterMessageRecord }) {
  if (message.kind === 'report') return <ReportChatterEntry message={message} />
  const isLog = message.kind === 'log'
  // Only real messages get an avatar — a "log" entry is the form's own
  // summary of an edit, not really "from" someone the way a posted comment
  // is, so it keeps its plain text-only look. Every entry is one flat block:
  // the author first, its content, then the timestamp in secondary text.
  // Muted entries use the secondary text role, never a whole-entry opacity
  // (DESIGN.md Colors).
  const body = (
    <Box className="erp-appear" sx={{ minWidth: 0, overflowWrap: 'anywhere', flex: 1 }}>
      {isLog ? (
        <Stack spacing={0.25}>
          {message.body.split('\n').map((line, i) => (
            <ChatterLogLine key={i} author={message.author} line={line} />
          ))}
        </Stack>
      ) : (
        <Typography
          variant="body2"
          sx={{ whiteSpace: 'pre-wrap', fontSize: '1rem', lineHeight: '1.5rem' }}
        >
          {message.body}
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {new Date(message.createdAt).toLocaleString()}
      </Typography>
    </Box>
  )
  if (isLog) return body
  return (
    <Stack direction="row" spacing={1}>
      <AvatarWithPresence userId={message.authorId} label={message.author} size={24} />
      <Stack spacing={0.25} sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {message.author}
        </Typography>
        {body}
      </Stack>
    </Stack>
  )
}

export function ChatterPanel({ entity, recordId }: { entity: string; recordId?: string | null }) {
  const t = useT()
  const ops = useChatterOps()
  const identity = useSessionStore((s) => s.identity)
  const width = useUiStore((s) => s.chatterWidth)
  const setWidth = useUiStore((s) => s.setChatterWidth)
  const { onMouseDown, onKeyDown } = useHorizontalResize(
    width,
    setWidth,
    layout.chatterWidthMin,
    layout.chatterWidthMax,
  )
  const recordKey = ops && recordId ? `${entity}\0${recordId}` : null
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [messagesState, setMessagesState] = useState<{ key: string | null; items: FeedItem[] }>({
    key: recordKey,
    items: [],
  })
  const [draft, setDraft] = useState('')
  const [sendError, setSendError] = useState('')
  const draftRef = useRef('')
  const optimisticSeq = useRef(0)
  const recordKeyRef = useRef(recordKey)
  // Monotonic sequence so a slow ops.list cannot wipe a message created after it started.
  const feedSeqRef = useRef(0)
  const recentCreatedRef = useRef<{ key: string; seq: number; record: ChatterMessageRecord }[]>([])
  // Bumped when a report PDF was generated (here, or by anyone: the socket's
  // chatter_refresh frame) or a server step ran: re-read the feed.
  const refresh = useEntityRefreshStore((s) => s.bumps[CHATTER_REFRESH] ?? 0)

  const messages = messagesState.key === recordKey ? messagesState.items : []
  const loading = recordKey !== null && loadedKey !== recordKey

  function setComposerDraft(value: string) {
    draftRef.current = value
    setDraft(value)
  }

  useEffect(() => {
    recordKeyRef.current = recordKey
  }, [recordKey])

  useEffect(() => {
    if (!ops || !recordId || !recordKey) return
    let cancelled = false
    const startedAt = ++feedSeqRef.current
    ops
      .list(entity, recordId)
      .then((found) => {
        if (cancelled) return
        // Preserve in-flight optimistic entries and records created after this list started.
        const seen = new Set(found.map((m) => m.id))
        const newer = recentCreatedRef.current
          .filter((c) => c.key === recordKey && c.seq > startedAt && !seen.has(c.record.id))
          .map((c) => c.record)
        recentCreatedRef.current = recentCreatedRef.current.filter((c) => c.key !== recordKey || c.seq > startedAt)
        setMessagesState((prev) => {
          const sameKey = prev.key === recordKey ? prev.items : []
          const existingKeys = new Map(sameKey.map((item) => [item.record.id, item.key]))
          const pending = sameKey.filter((item) => item.record.id.startsWith(OPTIMISTIC_PREFIX))
          const merged = [...newer, ...found].map((record) => ({
            key: existingKeys.get(record.id) ?? record.id,
            record,
          }))
          return { key: recordKey, items: [...pending, ...merged] }
        })
        setLoadedKey(recordKey)
      })
      .catch(() => {
        if (cancelled) return
        setMessagesState((prev) => ({ key: recordKey, items: prev.key === recordKey ? prev.items : [] }))
        setLoadedKey(recordKey)
      })
    return () => {
      cancelled = true
    }
  }, [ops, entity, recordId, recordKey, refresh])

  // Anyone generating a PDF of this record makes Go send this tab a chatter_refresh frame.
  useEffect(() => (ops && recordId ? watchRecord(entity, recordId) : undefined), [ops, entity, recordId])

  if (!ops) return null

  async function send() {
    // Read draftRef synchronously so a second Ctrl+Enter in the same tick
    // after clearing the composer cannot submit the same message twice.
    const body = draftRef.current.trim()
    if (!ops || !recordId || !recordKey || !body) return
    const targetKey = recordKey
    const tempId = `${OPTIMISTIC_PREFIX}${++optimisticSeq.current}`
    const optimistic: ChatterMessageRecord = {
      id: tempId,
      author: '',
      authorId: identity?.userId ?? '',
      kind: 'message',
      body,
      createdAt: new Date().toISOString(),
    }
    setSendError('')
    setComposerDraft('')
    setMessagesState((prev) => ({
      key: targetKey,
      items: [{ key: tempId, record: optimistic }, ...(prev.key === targetKey ? prev.items : [])],
    }))
    try {
      const created = await trackSave(() => ops.create(entity, recordId, 'message', body))
      recentCreatedRef.current.push({ key: targetKey, seq: ++feedSeqRef.current, record: created })
      setMessagesState((prev) => {
        if (prev.key !== targetKey) return prev
        // Drop any duplicate if a chatter_refresh already fetched the created record.
        const items = prev.items.flatMap((item) =>
          item.record.id === tempId
            ? [{ key: item.key, record: created }]
            : item.record.id === created.id
              ? []
              : [item],
        )
        return { key: targetKey, items }
      })
    } catch (e) {
      setMessagesState((prev) =>
        prev.key !== targetKey
          ? prev
          : { key: targetKey, items: prev.items.filter((item) => item.record.id !== tempId) },
      )
      if (recordKeyRef.current !== targetKey) return
      // Restore the failed draft only if the user hasn't started typing a new one.
      if (draftRef.current === '') setComposerDraft(body)
      setSendError(e instanceof Error && e.message ? e.message : t('The message could not be sent.'))
    }
  }

  return (
    <Box
      sx={{
        position: 'relative',
        width: '100%',
        [chatterMediaQuery]: { width, flexShrink: 0 },
      }}
    >
      {/* Resize handle — only meaningful (and shown) once the panel sits
          beside the form; stacked below it on a narrow screen, dragging
          would have nothing to widen against. */}
      <Box
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t('Resize chatter panel')}
        aria-valuemin={layout.chatterWidthMin}
        aria-valuemax={layout.chatterWidthMax}
        aria-valuenow={width}
        onMouseDown={onMouseDown}
        onKeyDown={onKeyDown}
        sx={{
          display: 'none',
          [chatterMediaQuery]: {
            display: 'block',
            position: 'absolute',
            left: -6,
            top: 0,
            bottom: 0,
            width: 10,
            cursor: 'col-resize',
            zIndex: 1,
          },
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 },
        }}
      />
      {/* No margin: the flex row's own 16px gap (renderers.tsx) is the one
          and only form-to-chatter gap at >=1500px. */}
      <Card sx={{ height: '100%' }}>
        <CardContent>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1.5 }}>
            <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>
              {t('Activity')}
            </Typography>
            {recordId ? (
              /* type="button": the panel now renders INSIDE FormRenderer's
                  <form> (so its Card lines up with the form Card's own top
                  border) — without an explicit type, a plain <button>
                  defaults to "submit" and would also trigger the record's
                  own save. */
              <Button
                type="button"
                variant="contained"
                size="small"
                disabled={!draft.trim()}
                onClick={() => void send()}
              >
                {t('Send')}
              </Button>
            ) : null}
          </Stack>
          {!recordId ? (
            <Typography variant="body2" color="text.secondary">
              {t('Available once the record has been saved.')}
            </Typography>
          ) : (
            <Stack spacing={2}>
              <TextField
                multiline
                minRows={2}
                maxRows={6}
                fullWidth
                size="small"
                placeholder={t('Write a message…')}
                value={draft}
                onChange={(e) => {
                  setComposerDraft(e.target.value)
                  setSendError('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              {sendError ? (
                <Typography variant="body2" color="error" role="alert">
                  {sendError}
                </Typography>
              ) : null}
              {loading && messages.length === 0 ? (
                <FeedSkeleton items={3} label={t('Loading')} />
              ) : messages.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  {t('No activity yet.')}
                </Typography>
              ) : (
                <Stack spacing={1.5} divider={<Box sx={{ borderTop: 1, borderColor: 'divider' }} />}>
                  {messages.map((item) => (
                    <ChatterEntry key={item.key} message={item.record} />
                  ))}
                </Stack>
              )}
            </Stack>
          )}
        </CardContent>
      </Card>
    </Box>
  )
}
