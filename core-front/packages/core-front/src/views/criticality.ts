import type { Theme } from '@mui/material/styles'
import type { Encodings, LegendMark } from './legend/legend'

// The critical path, as every diagram shows it (ADR-041 § Critical path classes). The
// server's schedule (`GET /project/:id/schedule`) is the only place criticality is
// computed: this module parses its answer and maps each class to its marks — the
// diagrams and their legends read them from here, never decide a class themselves.

/** critical = on the traced longest path; near = off it, slack above 0 and within the
 * threshold; normal = the rest. */
export type Criticality = 'critical' | 'near' | 'normal'
/** constrained = start dates hold tasks back (the default); logical = dependencies only. */
export type CriticalPathMode = 'constrained' | 'logical'

/** One task's figures, in days from the schedule's start. */
export interface ScheduleTask {
  id: string
  es: number
  ef: number
  ls: number
  lf: number
  slack: number
  freeSlack: number
  /** Set on zero-slack critical activities only. */
  drag: number | null
  critical: boolean
  /** A task with subtasks: its class is its worst subtask's. */
  summary: boolean
  criticality: Criticality
}

/** One dependency: its own slack and class (critical only when it drives its successor). */
export interface ScheduleLink { from: string; to: string; type: string; lag: number; slack: number; criticality: Criticality }

export interface Schedule {
  /** Day 0, `YYYY-MM-DD`. */
  start: string
  finish: number
  cycle: boolean
  mode: CriticalPathMode
  threshold: number
  tasks: Map<string, ScheduleTask>
  /** By `${from}->${to}`. */
  links: Map<string, ScheduleLink>
  /** The critical tasks in path order. */
  path: string[]
  pathDays: number
  pathHours: number
  /** The project's end date minus the finish (negative = late); null without an end date. */
  margin: number | null
  criticalCount: number
  nearCount: number
}

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0)
const cls = (v: unknown): Criticality => (v === 'critical' || v === 'near' ? v : 'normal')

/** The schedule from the endpoint's JSON. An answer from before the classes existed reads
 * its `critical` flag as the class, so an older server still draws. */
export function parseSchedule(body: unknown): Schedule {
  const b = (body ?? {}) as Record<string, unknown>
  const tasks = new Map<string, ScheduleTask>()
  for (const raw of (b.tasks as Record<string, unknown>[] | undefined) ?? []) {
    const id = String(raw.id)
    tasks.set(id, {
      id,
      es: num(raw.early_start),
      ef: num(raw.early_finish),
      ls: num(raw.late_start),
      lf: num(raw.late_finish),
      slack: num(raw.slack),
      freeSlack: num(raw.free_slack),
      drag: raw.drag == null ? null : num(raw.drag),
      critical: raw.critical === true,
      summary: raw.summary === true,
      criticality: raw.criticality ? cls(raw.criticality) : raw.critical === true ? 'critical' : 'normal',
    })
  }
  const links = new Map<string, ScheduleLink>()
  for (const raw of (b.links as Record<string, unknown>[] | undefined) ?? []) {
    const l: ScheduleLink = { from: String(raw.from), to: String(raw.to), type: String(raw.type || 'fs'), lag: num(raw.lag), slack: num(raw.slack), criticality: cls(raw.criticality) }
    links.set(`${l.from}->${l.to}`, l)
  }
  return {
    start: String(b.start ?? ''),
    finish: num(b.finish_days),
    cycle: b.cycle === true,
    mode: b.mode === 'logical' ? 'logical' : 'constrained',
    threshold: num(b.threshold_days),
    tasks,
    links,
    path: ((b.critical_path as unknown[] | undefined) ?? []).map(String),
    pathDays: num(b.critical_path_days),
    pathHours: num(b.critical_path_hours),
    margin: b.margin_days == null ? null : num(b.margin_days),
    criticalCount: num(b.critical_count),
    nearCount: num(b.near_count),
  }
}

// ── Encodings ────────────────────────────────────────────────────────────────

/** The slack hatch: a diagonal stripe over a light fill, so slack reads without color too. */
export const slackPattern = (color: string) => `repeating-linear-gradient(135deg, ${color} 0 2px, transparent 2px 6px)`

/** The task class marks: a thick solid outline (critical), a dashed one (near), the plain
 * divider (normal) — width and dash carry the class as well as the color. */
export function taskClassMark(c: Criticality, th: Theme, shape: 'box' | 'bar', fill: string): LegendMark {
  if (c === 'critical') return { shape, color: fill, outline: th.palette.error.main, width: 3 }
  if (c === 'near') return { shape, color: fill, outline: th.palette.warning.main, width: 2, dash: true }
  return { shape, color: fill, outline: th.palette.divider, width: 1 }
}

/** A dependency's mark by class: thick red, dashed amber, thin neutral. */
export function linkClassMark(c: Criticality, th: Theme): LegendMark {
  if (c === 'critical') return { shape: 'line', color: th.palette.error.main, width: 3, arrow: true }
  if (c === 'near') return { shape: 'line', color: th.palette.warning.main, width: 2, dash: true, arrow: true }
  return { shape: 'line', color: th.palette.text.secondary, width: 1, arrow: true }
}

/** The critical path entries of a diagram's legend, `prefix`ed to the diagram (`gantt`,
 * `pert`, `wbs`, `pbs`); `{n}` is the near-critical threshold in days. */
export function criticalityEncodings(prefix: string, shape: 'box' | 'bar', fill: (th: Theme) => string, withLinks = true): Encodings {
  const out: Encodings = {
    [`${prefix}.crit.critical`]: { label: 'Critical task', reason: 'On the critical path: zero slack, so any delay moves the finish', mark: (th) => taskClassMark('critical', th, shape, fill(th)) },
    [`${prefix}.crit.near`]: { label: 'Near-critical task', reason: 'Slack of {n} days or less', mark: (th) => taskClassMark('near', th, shape, fill(th)) },
    [`${prefix}.crit.normal`]: { label: 'Other task', reason: 'More than {n} days of slack', mark: (th) => taskClassMark('normal', th, shape, fill(th)) },
  }
  if (withLinks) {
    out[`${prefix}.crit.link.critical`] = { label: 'Critical link', reason: 'Drives its successor with zero slack', mark: (th) => linkClassMark('critical', th) }
    out[`${prefix}.crit.link.near`] = { label: 'Near-critical link', reason: 'Slack of {n} days or less', mark: (th) => linkClassMark('near', th) }
  }
  out[`${prefix}.crit.mode.constrained`] = {
    label: 'Constrained mode',
    reason: 'Start dates hold tasks back: a task pinned by its date can drive the finish',
    mark: (th) => ({ shape: 'text', color: th.palette.text.secondary, text: 'C' }),
  }
  out[`${prefix}.crit.mode.logical`] = {
    label: 'Logical mode',
    reason: 'Dependencies only: start dates are ignored, the path is the longest chain of links',
    mark: (th) => ({ shape: 'text', color: th.palette.text.secondary, text: 'L' }),
  }
  return out
}

/** The legend keys a diagram showing `schedule` lists, for the classes it draws. */
export function criticalityPresent(prefix: string, schedule: Schedule, taskIds: Iterable<string>, linkKeys: Iterable<string> = []): string[] {
  const keys = new Set<string>([`${prefix}.crit.mode.${schedule.mode}`])
  for (const id of taskIds) {
    const task = schedule.tasks.get(id)
    if (task) keys.add(`${prefix}.crit.${task.criticality}`)
  }
  for (const k of linkKeys) {
    const c = schedule.links.get(k)?.criticality
    if (c && c !== 'normal') keys.add(`${prefix}.crit.link.${c}`)
  }
  return [...keys]
}

/** `{n}` for the legend reasons. */
export const criticalityVars = (schedule: Schedule | null) => ({ n: round1(schedule?.threshold ?? 0) })

export const round1 = (n: number) => Math.round(n * 10) / 10

/** Why a task has its class, in words (tooltips, aria-labels). */
export function criticalityReason(task: ScheduleTask, schedule: Schedule, t: (msgid: string) => string): string {
  const n = String(round1(schedule.threshold))
  if (task.criticality === 'critical') {
    return task.slack > 1e-6 ? t('On the path to the chosen milestone') : t('Critical: zero slack, any delay moves the finish')
  }
  if (task.criticality === 'near') return t('Near-critical: slack within {n} days').replace('{n}', n)
  return t('Slack above {n} days').replace('{n}', n)
}

/** The figures of a task as one line: ES/EF/LS/LF (day offsets as dates through `date`),
 * total and free slack, drag, then the reason for its class. */
export function scheduleSummary(task: ScheduleTask, schedule: Schedule, t: (msgid: string) => string, date: (days: number) => string): string {
  const parts = [
    `${t('ES')} ${date(task.es)}`,
    `${t('EF')} ${date(task.ef)}`,
    `${t('LS')} ${date(task.ls)}`,
    `${t('LF')} ${date(task.lf)}`,
    t('Slack: {n} d').replace('{n}', String(round1(task.slack))),
    t('Free slack: {n} d').replace('{n}', String(round1(task.freeSlack))),
  ]
  if (task.drag != null) parts.push(t('Drag: {n} d').replace('{n}', String(round1(task.drag))))
  parts.push(criticalityReason(task, schedule, t))
  return parts.join(', ')
}

/** A day offset of `schedule` as a date. */
export function scheduleDate(schedule: Schedule, days: number): Date {
  const [y, m, d] = schedule.start.split('-').map(Number)
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1) + days * 86_400_000)
}
