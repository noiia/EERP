'use client'
import { useMemo, useState } from 'react'
import Autocomplete from '@mui/material/Autocomplete'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Step from '@mui/material/Step'
import StepButton from '@mui/material/StepButton'
import Stepper from '@mui/material/Stepper'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { serializeError, toApiError, type SerializedError } from '../api/errors'
import { useT } from '../i18n/translate'
import { BannerScope, BannerSlot } from './banner'
import { layout } from './tokens'
import { ErrorAlert } from './error-alert'

// The one place a dependency link is created or edited (task form, Gantt, PERT): three steps,
// relation type → linked task → lag. A link runs from its predecessor (depends_on_id) to its
// successor (task_id); Go re-checks every rule, the task step only keeps the obvious refusals
// (itself, a cycle, a pair already linked) out of the list.

export const RELATION_TYPES = ['fs', 'ss', 'ff', 'sf'] as const
export type RelationType = (typeof RELATION_TYPES)[number]
export const RELATION_LABELS: Record<string, string> = {
  fs: 'Finish to start',
  ss: 'Start to start',
  ff: 'Finish to finish',
  sf: 'Start to finish',
}
/** The lag bound Go enforces (days, both ways). */
export const MAX_LAG_DAYS = 365

/** The short label drawn on an arrow: '' for a plain finish-to-start link, else e.g. "SS +3d". */
export function linkLabel(type: string | null | undefined, lag: number | null | undefined): string {
  const kind = type && type !== 'fs' ? type.toUpperCase() : ''
  const n = Number(lag) || 0
  const shift = n ? `${n > 0 ? '+' : ''}${n}d` : ''
  return [kind, shift].filter(Boolean).join(' ')
}

/** The Gantt's drag pair → type: which edge the link leaves (predecessor) and enters (successor). */
export function typeFromEdges(from: 'start' | 'end', to: 'start' | 'end'): RelationType {
  if (from === 'end') return to === 'start' ? 'fs' : 'ff'
  return to === 'start' ? 'ss' : 'sf'
}

/** Two bars in whole days (`e` inclusive): where a link of `type` leaves and enters. */
export interface BarDays {
  s: number
  e: number
}
function linkEnds(type: string, pred: BarDays, succ: BarDays): [number, number] {
  return [type === 'ss' || type === 'sf' ? pred.s : pred.e + 1, type === 'ff' || type === 'sf' ? succ.e + 1 : succ.s]
}
/** The planned bars break a link of `type` with `lag` (the successor edge comes too early). */
export function linkBroken(type: string, lag: number, pred: BarDays, succ: BarDays): boolean {
  const [x1, x2] = linkEnds(type, pred, succ)
  return x2 < x1 + lag
}
/**
 * The type the bars suggest for a link they break: of the types they keep with the same
 * lag, the tightest (the successor edge closest to its bound), fs first on a tie. Null when
 * the current type holds or none does.
 */
export function suggestType(type: string, lag: number, pred: BarDays, succ: BarDays): RelationType | null {
  if (!linkBroken(type, lag, pred, succ)) return null
  let best: RelationType | null = null
  let room = Infinity
  for (const r of RELATION_TYPES) {
    const [x1, x2] = linkEnds(r, pred, succ)
    const gap = x2 - (x1 + lag)
    if (gap >= 0 && gap < room) {
      best = r
      room = gap
    }
  }
  return best
}

// One full sentence per type and sign, so a translation never assembles grammar.
const SUMMARY: Record<string, [zero: string, after: string, before: string]> = {
  fs: ['{b} can start when {a} finishes', '{b} can start {n} days after {a} finishes', '{b} can start {n} days before {a} finishes'],
  ss: ['{b} can start when {a} starts', '{b} can start {n} days after {a} starts', '{b} can start {n} days before {a} starts'],
  ff: ['{b} can finish when {a} finishes', '{b} can finish {n} days after {a} finishes', '{b} can finish {n} days before {a} finishes'],
  sf: ['{b} can finish when {a} starts', '{b} can finish {n} days after {a} starts', '{b} can finish {n} days before {a} starts'],
}

/** "Task B can finish 2 days after Task A finishes" (a = predecessor, b = successor). */
export function linkSummary(t: (s: string) => string, type: string, lag: number, a: string, b: string): string {
  const [zero, after, before] = SUMMARY[type] ?? SUMMARY.fs
  return t(lag === 0 ? zero : lag > 0 ? after : before)
    .replace('{a}', a)
    .replace('{b}', b)
    .replace('{n}', String(Math.abs(lag)))
}

export interface WizardTask {
  id: string
  name: string
}
/** An existing link, predecessor → successor. */
export interface WizardLink {
  from: string
  to: string
}
export interface WizardValue {
  /** The predecessor (depends_on_id). */
  from: string
  /** The successor (task_id). */
  to: string
  type: string
  lag: number
}
/** The anchor task's side of the link. */
export type WizardRole = 'successor' | 'predecessor'

function reaches(links: WizardLink[], start: string, target: string): boolean {
  const out = new Map<string, string[]>()
  for (const l of links) out.set(l.from, [...(out.get(l.from) ?? []), l.to])
  const seen = new Set([start])
  const queue = [start]
  while (queue.length) {
    const id = queue.shift() as string
    if (id === target) return true
    for (const next of out.get(id) ?? []) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return false
}

/** The tasks `task` may link to on `role`'s side: not itself, not already linked, no cycle. */
export function linkCandidates(task: string, role: WizardRole, tasks: WizardTask[], links: WizardLink[]): WizardTask[] {
  return tasks.filter((o) => {
    if (o.id === task) return false
    if (links.some((l) => (l.from === task && l.to === o.id) || (l.from === o.id && l.to === task))) return false
    // other → task needs task not to reach other already, and the other way round.
    return role === 'successor' ? !reaches(links, task, o.id) : !reaches(links, o.id, task)
  })
}

/** Two bars and the arrow between the edges `type` links. */
function TypeGlyph({ type }: { type: string }) {
  const g: Record<string, { a: [number, number]; b: [number, number]; path: string }> = {
    fs: { a: [4, 24], b: [32, 52], path: 'M24 9 H28 V25 H31' },
    ss: { a: [12, 36], b: [12, 44], path: 'M12 9 H6 V25 H11' },
    ff: { a: [4, 36], b: [16, 36], path: 'M36 9 H44 V25 H37' },
    sf: { a: [32, 52], b: [4, 28], path: 'M32 9 H30 V25 H29' },
  }
  const { a, b, path } = g[type] ?? g.fs
  const id = `dep-glyph-${type}`
  return (
    <svg width={56} height={32} viewBox="0 0 56 32" aria-hidden="true" focusable="false">
      <defs>
        <marker id={id} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0 0 L6 3 L0 6 z" fill="currentColor" />
        </marker>
      </defs>
      <rect x={a[0]} y={5} width={a[1] - a[0]} height={8} rx={2} fill="currentColor" opacity={0.45} />
      <rect x={b[0]} y={21} width={b[1] - b[0]} height={8} rx={2} fill="currentColor" opacity={0.45} />
      <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} markerEnd={`url(#${id})`} />
    </svg>
  )
}

export function DependencyWizard({
  open,
  task,
  tasks,
  links,
  initial,
  editing = false,
  onSave,
  onDelete,
  onClose,
}: {
  open: boolean
  /** The task the wizard was opened from. */
  task: WizardTask
  /** The project's tasks (names for display, candidates for the task step). */
  tasks: WizardTask[]
  /** The project's links, for the task step's exclusions (the edited one is ignored). */
  links: WizardLink[]
  initial?: { type?: string; lag?: number; role?: WizardRole; other?: string }
  /** Editing an existing link: its two tasks are fixed, Delete is offered. */
  editing?: boolean
  onSave: (v: WizardValue) => Promise<unknown>
  /** Omitted: no Delete button. */
  onDelete?: () => Promise<unknown>
  onClose: () => void
}) {
  const t = useT()
  const [type, setType] = useState(initial?.type || 'fs')
  const [role, setRole] = useState<WizardRole>(initial?.role ?? 'successor')
  const [other, setOther] = useState<string | null>(initial?.other ?? null)
  const [lag, setLag] = useState(String(initial?.lag ?? 0))
  // A link prefilled by a Gantt drag only lacks its lag: open on that step.
  const [step, setStep] = useState(!editing && initial?.other ? 2 : 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<SerializedError | null>(null)

  const n = Number(lag)
  const lagValid = lag.trim() !== '' && Number.isInteger(n) && Math.abs(n) <= MAX_LAG_DAYS
  const nameOf = (id: string | null) => tasks.find((x) => x.id === id)?.name ?? (id === task.id ? task.name : '')
  const candidates = useMemo(() => {
    if (editing) return []
    return linkCandidates(task.id, role, tasks, links)
  }, [editing, task.id, role, tasks, links])
  const otherValid = editing ? other != null : candidates.some((c) => c.id === other)
  const [from, to] = role === 'successor' ? [other ?? '', task.id] : [task.id, other ?? '']

  const run = (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    fn().then(
      () => onClose(),
      (e: unknown) => {
        setBusy(false)
        setError(serializeError(toApiError(e)))
      },
    )
  }
  const steps = [t('Relation type'), t('Linked task'), t('Lag')]
  const reachable = (i: number) => i === 0 || (i === 1 ? true : otherValid)

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onClose}
      aria-labelledby="dependency-wizard-title"
      aria-busy={busy}
      slotProps={{ paper: { 'aria-busy': busy } }}
      maxWidth={false}
      fullWidth
      sx={{
        '& .MuiDialog-paper': {
          width: layout.wizardWidth,
          maxWidth: layout.wizardWidth,
          [`@media (min-width: ${layout.wizardWideBreakpoint}px)`]: { width: layout.wizardWideWidth, maxWidth: layout.wizardWideWidth },
        },
      }}
    >
      <DialogTitle id="dependency-wizard-title">{editing ? t('Edit dependency') : t('Add dependency')}</DialogTitle>
      <BannerScope>
        <BannerSlot />
        <DialogContent>
          <Stepper nonLinear activeStep={step} sx={{ mb: 3 }}>
            {steps.map((label, i) => (
              <Step key={label} completed={i < step}>
                <StepButton disabled={busy || !reachable(i)} onClick={() => setStep(i)}>
                  {label}
                </StepButton>
              </Step>
            ))}
          </Stepper>

          {step === 0 ? (
            <Box role="radiogroup" aria-label={t('Relation type')} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, 1fr)' }, gap: 1 }}>
              {RELATION_TYPES.map((r) => {
                const on = r === type
                return (
                  <ButtonBase
                    key={r}
                    role="radio"
                    aria-checked={on}
                    data-testid={`dependency-type-${r}`}
                    onClick={() => setType(r)}
                    sx={{
                      flexDirection: 'column',
                      gap: 0.5,
                      p: 1.5,
                      minHeight: 44,
                      borderRadius: 1,
                      border: 2,
                      borderColor: on ? 'primary.main' : 'divider',
                      color: on ? 'primary.main' : 'text.secondary',
                      '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
                    }}
                  >
                    <TypeGlyph type={r} />
                    <Typography variant="subtitle2" component="span">
                      {r.toUpperCase()}
                    </Typography>
                    <Typography variant="caption" component="span" color="text.primary">
                      {t(RELATION_LABELS[r])}
                    </Typography>
                  </ButtonBase>
                )
              })}
            </Box>
          ) : null}

          {step === 1 ? (
            editing ? (
              <Typography>
                {nameOf(from)} → {nameOf(to)}
              </Typography>
            ) : (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <Box>
                  <Typography variant="body2" id="dependency-role-label" sx={{ mb: 0.5 }}>
                    {t('{task} is the:').replace('{task}', task.name)}
                  </Typography>
                  <ToggleButtonGroup
                    exclusive
                    size="small"
                    value={role}
                    aria-labelledby="dependency-role-label"
                    onChange={(_, v: WizardRole | null) => {
                      if (v) setRole(v)
                    }}
                  >
                    <ToggleButton value="successor">{t('Successor')}</ToggleButton>
                    <ToggleButton value="predecessor">{t('Predecessor')}</ToggleButton>
                  </ToggleButtonGroup>
                </Box>
                <Autocomplete
                  options={candidates}
                  getOptionLabel={(o) => o.name}
                  isOptionEqualToValue={(a, b) => a.id === b.id}
                  value={candidates.find((c) => c.id === other) ?? null}
                  onChange={(_, v) => setOther(v?.id ?? null)}
                  noOptionsText={t('No task can be linked')}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      autoFocus
                      size="small"
                      label={role === 'successor' ? t('Predecessor') : t('Successor')}
                    />
                  )}
                />
              </Box>
            )
          ) : null}

          {step === 2 ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <TextField
                label={t('Lag (days)')}
                type="number"
                size="small"
                autoFocus
                value={lag}
                onChange={(e) => setLag(e.target.value)}
                error={!lagValid}
                helperText={lagValid ? t('Negative for a lead') : t('A whole number from -365 to 365')}
                slotProps={{ htmlInput: { step: 1, min: -MAX_LAG_DAYS, max: MAX_LAG_DAYS } }}
              />
              {lagValid && otherValid ? (
                <Typography variant="body2" aria-live="polite" data-testid="dependency-summary">
                  {linkSummary(t, type, n, nameOf(from), nameOf(to))}
                </Typography>
              ) : null}
            </Box>
          ) : null}
          <ErrorAlert error={error} />
        </DialogContent>
      </BannerScope>
      <DialogActions>
        {busy ? <CircularProgress size={16} aria-label={t('Saving…')} sx={{ alignSelf: 'center' }} /> : null}
        {onDelete ? (
          <Button color="error" disabled={busy} onClick={() => run(onDelete)} sx={{ mr: 'auto' }}>
            {t('Delete')}
          </Button>
        ) : null}
        <Button disabled={busy} onClick={onClose}>
          {t('Cancel')}
        </Button>
        {step > 0 ? (
          <Button disabled={busy} onClick={() => setStep(step - 1)}>
            {t('Back')}
          </Button>
        ) : null}
        {step < 2 ? (
          <Button variant="contained" disabled={busy || (step === 1 && !otherValid)} onClick={() => setStep(step + 1)}>
            {t('Next')}
          </Button>
        ) : (
          <Button
            variant="contained"
            disabled={busy || !lagValid || !otherValid}
            onClick={() => run(() => onSave({ from, to, type, lag: n }))}
          >
            {editing ? t('Save') : t('Create')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
