'use client'
import { useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import { ApiError } from '../api/errors'
import { hasPermission } from '../auth/permissions'
import { useSessionStore } from './session-store'
import { useT } from '../i18n/translate'
import { ViewBanner } from './banner'
import { evaluateCondition, type HeaderButtonDescriptor } from './descriptor'
import {
  headerButtonRegistry,
  type HeaderButtonContext,
  type PromptFormConfig,
} from './header-button-actions'
import { useRelationOps } from './relation-ops'

/** The editable form dialog behind HeaderButtonContext.promptForm. Values are
 * held as strings and coerced on Confirm (numbers via Number); Cancel answers
 * null so the handler posts nothing. */
function PromptFormDialog({
  config,
  onAnswer,
}: {
  config: PromptFormConfig
  onAnswer: (values: Record<string, unknown> | null) => void
}) {
  const t = useT()
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      config.fields.map((f) => [f.name, config.initial?.[f.name] == null ? '' : String(config.initial[f.name])]),
    ),
  )
  const incomplete = config.fields.some((f) => f.required && values[f.name]?.trim() === '')
  return (
    <Dialog open onClose={() => onAnswer(null)}>
      <DialogTitle>{t(config.title)}</DialogTitle>
      <DialogContent sx={{ pt: 2 }}>
        <Stack spacing={2}>
          {config.fields.map((f) => (
            <TextField
              key={f.name}
              label={t(f.label)}
              required={f.required}
              fullWidth
              value={values[f.name] ?? ''}
              type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
              select={f.type === 'selection'}
              onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
            >
              {f.type === 'selection'
                ? f.options?.map((option) => (
                    <MenuItem key={option} value={option}>
                      {t(option)}
                    </MenuItem>
                  ))
                : null}
            </TextField>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => onAnswer(null)}>{t('Cancel')}</Button>
        <Button
          variant="contained"
          disabled={incomplete}
          onClick={() =>
            onAnswer(
              Object.fromEntries(
                config.fields.map((f) => [
                  f.name,
                  f.type === 'number' && values[f.name] !== '' ? Number(values[f.name]) : values[f.name] ?? '',
                ]),
              ),
            )
          }
        >
          {t('Confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

// The header-button-container (docs — sale's Quote Confirm/Send/Accept/
// Decline is the first user): real, always-visible workflow buttons in the
// form's top toolbar, right of the options menu (FormActionsMenu) — as
// opposed to a menu item behind a click, these are meant to be the primary
// next action on the record. Content comes entirely from
// ViewDescriptor.headerButtons; each entry's `states.visible` (the SAME
// Condition DSL FieldDescriptor.states already uses) is reevaluated against
// the CURRENT DRAFT on every render, so several entries with different
// conditions is how one visual slot appears to "change label" across a
// workflow — only the entries whose condition currently holds render at all.

export interface HeaderButtonContainerProps {
  entity: string
  buttons: HeaderButtonDescriptor[]
  /** The form route's :id — 'new' for an unsaved draft, which renders
   * nothing: every header button acts on a real, saved record (same posture
   * FormActionsMenu takes for its options menu). */
  recordId: string
  draft: Record<string, unknown>
  /** Patch field(s) on the current record and commit via the form's own
   * commit path — see HeaderButtonContext.setFieldAndCommit. */
  onFieldsCommit: (patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>
  /** HeaderButtonContext.runAction — omitted when the host binds none. */
  onRunAction?: HeaderButtonContext['runAction']
  /** HeaderButtonContext.navigate. */
  onNavigate?: HeaderButtonContext['navigate']
  /**
   * True when the form's Save button leads (a dirty, writable record): the
   * Save button is the single filled priority action, so every workflow
   * button here renders outlined. Otherwise the first visible primary
   * workflow button is the filled one. Visual priority only — never gates
   * visibility, permissions, readOnly or busy state. Defaults to false.
   */
  saveHasPriority?: boolean
}

export function HeaderButtonContainer({
  entity,
  buttons,
  recordId,
  draft,
  onFieldsCommit,
  onRunAction,
  onNavigate,
  saveHasPriority = false,
}: HeaderButtonContainerProps) {
  const t = useT()
  const relationOps = useRelationOps()
  const [runningName, setRunningName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState<HeaderButtonDescriptor | null>(null)
  // A handler's own question (HeaderButtonContext.confirm), answered by the same dialog.
  const [question, setQuestion] = useState<{ message: string; answer: (yes: boolean) => void } | null>(null)
  const [formQuestion, setFormQuestion] = useState<{
    config: PromptFormConfig
    answer: (values: Record<string, unknown> | null) => void
  } | null>(null)
  const permissions = useSessionStore((s) => s.identity?.permissions ?? NO_PERMISSIONS)

  if (recordId === 'new' || buttons.length === 0) return null

  const visible = buttons.filter(
    (b) =>
      (!b.permission || hasPermission(permissions, b.permission)) &&
      (b.states?.visible ? evaluateCondition(b.states.visible, draft) : true),
  )
  if (visible.length === 0) return null

  // The single filled workflow action when Save does not lead: the first
  // visible primary (non-secondary) button, in descriptor order.
  const firstPrimaryIndex = visible.findIndex((b) => b.variant !== 'secondary')

  const run = (name: string) => {
    const registered = headerButtonRegistry.get(name)
    if (!registered) return
    setRunningName(name)
    setError(null)
    void Promise.resolve(
      registered.handler({
        entity,
        recordId,
        draft,
        setFieldAndCommit: onFieldsCommit,
        relationOps,
        runAction: onRunAction,
        navigate: onNavigate,
        confirm: (message) => new Promise<boolean>((answer) => setQuestion({ message, answer })),
        promptForm: (config) =>
          new Promise<Record<string, unknown> | null>((answer) => setFormQuestion({ config, answer })),
      }),
    )
      // Go's refusal says why (e.g. "Add at least one line…"); anything
      // else gets the generic line.
      .catch((e: unknown) => setError(e instanceof ApiError && e.message ? e.message : t('Action failed.')))
      .finally(() => setRunningName(null))
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {/* Shown in the view's banner slot (banner.tsx), not inline. */}
      <ViewBanner status="error" open={Boolean(error)}>
        {error}
      </ViewBanner>
      {visible.map((button, index) => {
        // readOnly renders DISABLED, not omitted — unlike visible, which
        // unmounts. "Already generated this month" should still be seen,
        // just not clickable, until the condition clears on its own.
        const readOnly = button.states?.readOnly ? evaluateCondition(button.states.readOnly, draft) : false
        // Priority changes fill only: a demoted primary stays enabled and
        // clickable, and a secondary stays outlined either way.
        const emphasized = !saveHasPriority && button.variant !== 'secondary' && index === firstPrimaryIndex
        return (
          <Button
            key={button.name}
            variant={emphasized ? 'contained' : 'outlined'}
            disabled={runningName !== null || readOnly}
            onClick={() => (button.confirm ? setAsking(button) : run(button.name))}
            sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
          >
            {runningName === button.name && (
              <CircularProgress size={16} color="inherit" thickness={5} />
            )}
            {t(button.label)}
          </Button>
        )
      })}
      <Dialog
        open={question !== null}
        onClose={() => {
          question?.answer(false)
          setQuestion(null)
        }}
      >
        <DialogContent sx={{ whiteSpace: 'pre-line' }}>{question?.message}</DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              question?.answer(false)
              setQuestion(null)
            }}
          >
            {t('Cancel')}
          </Button>
          <Button
            variant="contained"
            onClick={() => {
              question?.answer(true)
              setQuestion(null)
            }}
          >
            {t('Confirm')}
          </Button>
        </DialogActions>
      </Dialog>
      {formQuestion && (
        <PromptFormDialog
          config={formQuestion.config}
          onAnswer={(values) => {
            formQuestion.answer(values)
            setFormQuestion(null)
          }}
        />
      )}
      <Dialog open={asking !== null} onClose={() => setAsking(null)}>
        <DialogContent>{asking?.confirm ? t(asking.confirm) : null}</DialogContent>
        <DialogActions>
          <Button onClick={() => setAsking(null)}>{t('Cancel')}</Button>
          <Button
            variant="contained"
            onClick={() => {
              const name = asking?.name
              setAsking(null)
              if (name) run(name)
            }}
          >
            {t('Confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

// Stable empty list: a fresh [] in the selector would loop zustand.
const NO_PERMISSIONS: string[] = []
