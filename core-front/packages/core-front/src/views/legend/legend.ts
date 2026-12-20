import { alpha, type Theme } from '@mui/material/styles'
import type { DisplayMode } from '../../api/view-fields'

// Diagram legends, generated from the same encodings the diagrams draw with: a renderer
// reads a mark's color, width and dash from these definitions (never a literal of its own),
// so the legend cannot drift from the picture. Each diagram lists the keys present in the
// current view; the panel shows those (or every entry, with "Show all").

/** How the legend draws one entry: a small copy of the diagram's own mark. */
export interface LegendMark {
  /** box = a node or card, bar = a timeline bar, line = a link, diamond = a milestone, text = a label. */
  shape: 'box' | 'bar' | 'line' | 'diamond' | 'text'
  /** Fill (box, bar, diamond), stroke (line) or text color. */
  color: string
  /** A box/bar outline (e.g. the critical outline) and its width. */
  outline?: string
  width?: number
  /** Dashed line or outline: the non-color cue for states drawn in color. */
  dash?: boolean
  arrow?: boolean
  opacity?: number
  /** The text a `text` mark shows, or a label drawn on a line ("SS +2d"). */
  text?: string
  italic?: boolean
  /** A CSS background-image over the color (a hatch), box marks only. */
  pattern?: string
}

/** One legend row as shown: translated label and reason. */
export interface LegendItem {
  key: string
  label: string
  /** Why the diagram draws it this way: the rule, with its threshold when computed. */
  reason?: string
  mark: LegendMark
}

/** One encoding of a diagram: its msgids and the mark it draws, resolved per theme. */
export interface Encoding {
  label: string
  reason?: string
  mark: (th: Theme) => LegendMark
}

export type Encodings = Record<string, Encoding>

const LINK_REASONS: Record<'fs' | 'ss' | 'ff' | 'sf', [string, string]> = {
  fs: ['Finish to start', 'The successor starts once the predecessor finishes (no label on the link)'],
  ss: ['Start to start', 'The successor starts once the predecessor starts'],
  ff: ['Finish to finish', 'The successor finishes once the predecessor finishes'],
  sf: ['Start to finish', 'The successor finishes once the predecessor starts'],
}

/** The four link types and the lag, shared by every diagram drawing dependencies. */
function linkTypes(prefix: string, color: (th: Theme) => string): Encodings {
  const out: Encodings = {}
  for (const [type, [label, reason]] of Object.entries(LINK_REASONS)) {
    out[`${prefix}.link.${type}`] = { label, reason, mark: (th) => ({ shape: 'line', color: color(th), arrow: true, text: type === 'fs' ? '' : type.toUpperCase() }) }
  }
  out[`${prefix}.lag`] = {
    label: 'Lag',
    reason: 'Days added after the link type (+2d); a negative lag is a lead (-1d)',
    mark: (th) => ({ shape: 'line', color: color(th), arrow: true, text: '+2d' }),
  }
  return out
}

/** Gantt timeline and roadmap. */
export const GANTT = {
  'gantt.task': { label: 'Task', reason: 'From its start date to its end date', mark: (th) => ({ shape: 'bar', color: th.palette.primary.main }) },
  'gantt.critical': {
    label: 'Critical task',
    reason: 'On the critical path: zero total slack, so any delay moves the finish',
    mark: (th) => ({ shape: 'bar', color: th.palette.primary.main, outline: th.palette.error.main, width: 2 }),
  },
  'gantt.baseline': { label: 'Baseline', reason: 'The dates saved in the selected baseline', mark: (th) => ({ shape: 'bar', color: th.palette.action.disabled, width: 6 }) },
  'gantt.today': { label: 'Today', mark: (th) => ({ shape: 'line', color: th.palette.error.main, width: 2 }) },
  'gantt.link': { label: 'Dependency', reason: 'The successor waits for its predecessor', mark: (th) => ({ shape: 'line', color: th.palette.text.secondary, width: 1.5, arrow: true }) },
  ...linkTypes('gantt', (th) => th.palette.text.secondary),
  'gantt.violated': {
    label: 'Link not met',
    reason: "The bars' dates no longer satisfy the link type and lag",
    mark: (th) => ({ shape: 'line', color: th.palette.warning.main, width: 1.5, dash: true, arrow: true }),
  },
  'gantt.milestone.reached': { label: 'Reached', reason: 'Milestone marked reached', mark: (th) => ({ shape: 'diamond', color: th.palette.success.main }) },
  'gantt.milestone.late': { label: 'Late', reason: 'Not reached and its deadline is past', mark: (th) => ({ shape: 'diamond', color: th.palette.error.main }) },
  'gantt.milestone.upcoming': { label: 'Upcoming', reason: 'Not reached, deadline still ahead', mark: (th) => ({ shape: 'diamond', color: th.palette.primary.main }) },
} satisfies Encodings

/** PERT network. */
export const PERT = {
  'pert.task': { label: 'Task', reason: 'Its earliest/latest start and finish and its slack', mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider }) },
  'pert.critical': {
    label: 'Critical task',
    reason: 'Zero total slack: any delay moves the project end',
    mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.error.main, width: 2 }),
  },
  'pert.criticalLink': {
    label: 'Critical path',
    reason: 'Links between critical tasks with zero slack',
    mark: (th) => ({ shape: 'line', color: th.palette.error.main, width: 2, arrow: true }),
  },
  'pert.link': { label: 'Other dependencies', reason: 'Links with slack to spare', mark: (th) => ({ shape: 'line', color: th.palette.text.secondary, width: 1, arrow: true }) },
  ...linkTypes('pert', (th) => th.palette.text.secondary),
  'pert.noEstimate': { label: 'No estimate', reason: 'No planned hours: the task counts as zero days', mark: (th) => ({ shape: 'box', color: th.palette.warning.main }) },
  'pert.closed': { label: 'Closed', reason: 'Task in a closed stage', mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider, opacity: 0.5 }) },
  'pert.note': { label: 'Note', mark: (th) => ({ shape: 'box', color: th.palette.action.hover, outline: th.palette.divider, dash: true }) },
} satisfies Encodings

/** The WBS milestone tiles' yellow. */
const MILESTONE_TILE = '#fbc02d'

/** WBS tree. */
export const WBS = {
  'wbs.task': { label: 'Task', mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider }) },
  'wbs.group': { label: 'Group', reason: 'Tasks grouped by the group field', mark: (th) => ({ shape: 'box', color: th.palette.action.hover, outline: th.palette.divider }) },
  'wbs.link': { label: 'Subtask', reason: 'From a task to its subtasks', mark: (th) => ({ shape: 'line', color: th.palette.text.secondary }) },
  'wbs.folded': { label: 'Folded branch', reason: 'Its subtasks are hidden: their count and hours', mark: () => ({ shape: 'text', color: '#ed6c02', text: '+3' }) },
  'wbs.deliverable': {
    label: 'Milestone',
    reason: 'The milestone the task leads to, with its done / total tasks',
    mark: () => ({ shape: 'box', color: alpha(MILESTONE_TILE, 0.15), outline: alpha(MILESTONE_TILE, 0.7) }),
  },
  'wbs.deliverableEmpty': { label: 'No milestone yet', reason: 'Click it to create the milestone of this task', mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider, dash: true }) },
} satisfies Encodings

/** OBS chart. Box colors are free choices, so only the shapes are explained. */
export const OBS = {
  'obs.box': { label: 'Organization box', reason: 'A person, a contact or free text', mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider }) },
  'obs.link': { label: 'Reports to', reason: 'From a box to the box above it', mark: (th) => ({ shape: 'line', color: th.palette.text.secondary }) },
} satisfies Encodings

/** PBS tree. */
export const PBS = {
  'pbs.box': { label: 'Deliverable', mark: (th) => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider }) },
  'pbs.progress': { label: 'Tasks done', reason: 'Share of the tasks producing it that are closed', mark: (th) => ({ shape: 'bar', color: th.palette.primary.main }) },
  'pbs.noTask': { label: 'No task produces this', reason: 'A leaf deliverable no task is linked to', mark: (th) => ({ shape: 'text', color: th.palette.warning.main, text: '!' }) },
  'pbs.link': { label: 'Part of', reason: 'From a deliverable to its parts', mark: (th) => ({ shape: 'line', color: th.palette.text.secondary }) },
} satisfies Encodings

/** Risk matrix and Ishikawa. The bands' cut-offs are scoring.ts' `band`. */
export const RISK = {
  'risk.low': { label: 'Low', reason: 'Criticity 4 or less (likelihood × severity × detectability)', mark: (th) => ({ shape: 'box', color: th.palette.success.main }) },
  'risk.medium': { label: 'Medium', reason: 'Criticity 5 to 12', mark: (th) => ({ shape: 'box', color: th.palette.warning.main }) },
  'risk.high': { label: 'High', reason: 'Criticity above 12', mark: (th) => ({ shape: 'box', color: th.palette.error.main }) },
  'risk.unscored': { label: 'Not scored', reason: 'A score is missing', mark: (th) => ({ shape: 'box', color: th.palette.text.disabled }) },
  'risk.effect': { label: 'Effect', reason: 'The project the causes act on', mark: (th) => ({ shape: 'box', color: th.palette.primary.main }) },
  'risk.bone': { label: 'Category', reason: 'Risks grouped by their category', mark: (th) => ({ shape: 'line', color: th.palette.text.secondary }) },
} satisfies Encodings

/** Eisenhower quadrants: important = the priority flag is set, urgent = a deadline within
 * {n} days (the view's urgentDays) or overdue; closed tasks are left out. */
function eisenhower(): Encodings {
  const box = (th: Theme): LegendMark => ({ shape: 'box', color: th.palette.background.paper, outline: th.palette.divider })
  return {
    'eis.do': { label: 'Do', reason: 'Priority set and deadline within {n} days (or overdue)', mark: box },
    'eis.schedule': { label: 'Schedule', reason: 'Priority set, no deadline within {n} days', mark: box },
    'eis.delegate': { label: 'Delegate', reason: 'No priority, deadline within {n} days (or overdue)', mark: box },
    'eis.eliminate': { label: 'Eliminate', reason: 'No priority and no deadline within {n} days', mark: box },
  }
}

/** Eisenhower, RACI and dependency structure matrices. */
export const MATRIX = {
  ...eisenhower(),
  'raci.R': { label: 'Responsible', reason: 'Does the work', mark: (th) => ({ shape: 'text', color: th.palette.text.primary, text: 'R' }) },
  'raci.A': { label: 'Accountable', reason: 'Answers for the result (one per task)', mark: (th) => ({ shape: 'text', color: th.palette.text.primary, text: 'A' }) },
  'raci.C': { label: 'Consulted', reason: 'Gives input before the work', mark: (th) => ({ shape: 'text', color: th.palette.text.primary, text: 'C' }) },
  'raci.I': { label: 'Informed', reason: 'Told of the result', mark: (th) => ({ shape: 'text', color: th.palette.text.primary, text: 'I' }) },
  'raci.noAccountable': { label: 'No one accountable', reason: 'Every task needs one accountable person', mark: (th) => ({ shape: 'text', color: th.palette.warning.main, text: '!' }) },
  'raci.computed': { label: 'From subtasks', reason: "Italic: the union of its subtasks' roles", mark: (th) => ({ shape: 'text', color: th.palette.text.secondary, text: 'R', italic: true }) },
  'dsm.dependency': { label: 'Depends on', reason: 'The row task depends on the column task', mark: (th) => ({ shape: 'box', color: th.palette.primary.main }) },
  'dsm.diagonal': { label: 'Same task', mark: (th) => ({ shape: 'box', color: th.palette.action.disabled }) },
} satisfies Encodings

/** Every display mode, with its diagram's encodings, or null when it has no legend of its
 * own: list and kanban are not diagrams, and graph tiles and insights charts draw their
 * own data legends. A new display mode must be added here (the type and a test say so). */
export const LEGENDS: Record<DisplayMode, Encodings | null> = {
  list: null,
  kanban: null,
  calendar: null,
  graph: null,
  insights: null,
  gantt: GANTT,
  wbs: WBS,
  pert: PERT,
  obs: OBS,
  pbs: PBS,
  risk: RISK,
  matrix: MATRIX,
}

/** The legend rows for `present` keys of `defs` (every key with `showAll`), in definition
 * order, then the `extra` rows (data-driven: color groups, zones). `{n}` in a reason takes `vars.n`. */
export function legendItems(
  defs: Encodings,
  theme: Theme,
  t: (msgid: string) => string,
  opts: { present?: Iterable<string>; showAll?: boolean; extra?: LegendItem[]; vars?: Record<string, string | number> } = {},
): LegendItem[] {
  const present = opts.present ? new Set(opts.present) : null
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (m, k: string) => (opts.vars?.[k] != null ? String(opts.vars[k]) : m))
  const out: LegendItem[] = []
  for (const [key, def] of Object.entries(defs)) {
    if (!opts.showAll && present && !present.has(key)) continue
    out.push({ key, label: t(def.label), ...(def.reason ? { reason: fill(t(def.reason)) } : {}), mark: def.mark(theme) })
  }
  return [...out, ...(opts.extra ?? [])]
}

/** The rows for color groups: one swatch per distinct color, named after its group. */
export function colorGroupItems(groups: Map<string, string>, t: (msgid: string) => string): LegendItem[] {
  return [...groups].map(([color, name]) => ({ key: `color:${color}`, label: name || color, reason: t('Color group'), mark: { shape: 'box', color } }))
}

/** The mark of `key` in `defs`, for the renderer that draws it. */
export const markOf = <E extends Encodings>(defs: E, key: keyof E & string, theme: Theme): LegendMark => defs[key].mark(theme)
