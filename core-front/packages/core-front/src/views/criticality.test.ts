import { describe, expect, it } from 'vitest'
import { createTheme } from '@mui/material/styles'
import {
  criticalityEncodings,
  criticalityPresent,
  criticalityReason,
  criticalityVars,
  linkClassMark,
  parseSchedule,
  scheduleDate,
  scheduleSummary,
  taskClassMark,
} from './criticality'

const light = createTheme()
const dark = createTheme({ palette: { mode: 'dark' } })
const t = (s: string) => s

const body = {
  start: '2026-01-05', finish_days: 10, cycle: false, mode: 'logical', threshold_days: 1.25,
  tasks: [
    { id: 1, early_start: 0, early_finish: 2, late_start: 0, late_finish: 2, slack: 0, free_slack: 0, drag: 2, critical: true, summary: false, criticality: 'critical' },
    { id: 'n', early_start: 0, early_finish: 1, late_start: 1, late_finish: 2, slack: 1, free_slack: 1, drag: null, critical: false, criticality: 'near' },
    { id: 'o', early_start: 0, early_finish: 1, late_start: 5, late_finish: 6, slack: 5, free_slack: 5, critical: false, criticality: 'bogus' },
  ],
  links: [{ from: 1, to: 'n', type: '', lag: 2, slack: 0, criticality: 'critical' }],
  critical_path: [1], critical_path_days: 2, critical_path_hours: 16, margin_days: -3, critical_count: 1, near_count: 1,
}

describe('parseSchedule', () => {
  it('reads every field, ids as strings, unknown classes as normal', () => {
    const s = parseSchedule(body)
    expect(s).toMatchObject({ start: '2026-01-05', finish: 10, mode: 'logical', threshold: 1.25, path: ['1'], pathDays: 2, pathHours: 16, margin: -3, criticalCount: 1, nearCount: 1 })
    expect(s.tasks.get('1')).toMatchObject({ es: 0, ef: 2, drag: 2, critical: true, criticality: 'critical' })
    expect(s.tasks.get('o')?.criticality).toBe('normal')
    expect(s.links.get('1->n')).toMatchObject({ type: 'fs', lag: 2, criticality: 'critical' })
  })

  it('reads an answer from before the classes: critical flag only, no links, defaults', () => {
    const s = parseSchedule({ tasks: [{ id: 'a', slack: 0, critical: true }, { id: 'b', slack: 3, critical: false }] })
    expect(s.tasks.get('a')?.criticality).toBe('critical')
    expect(s.tasks.get('b')?.criticality).toBe('normal')
    expect(s).toMatchObject({ mode: 'constrained', margin: null, path: [], cycle: false })
    expect(parseSchedule(null).tasks.size).toBe(0)
  })
})

describe('marks', () => {
  it('never relies on color alone: width and dash carry the class, in both themes', () => {
    for (const th of [light, dark]) {
      expect(taskClassMark('critical', th, 'bar', '#000')).toMatchObject({ outline: th.palette.error.main, width: 3 })
      expect(taskClassMark('near', th, 'box', '#fff')).toMatchObject({ outline: th.palette.warning.main, width: 2, dash: true })
      expect(taskClassMark('normal', th, 'box', '#fff')).toMatchObject({ outline: th.palette.divider, width: 1 })
      expect(linkClassMark('critical', th)).toMatchObject({ color: th.palette.error.main, width: 3 })
      expect(linkClassMark('near', th)).toMatchObject({ color: th.palette.warning.main, dash: true })
      expect(linkClassMark('normal', th).width).toBe(1)
    }
  })

  it('builds the legend entries, links optional, and lists those present', () => {
    expect(Object.keys(criticalityEncodings('x', 'box', () => '#fff'))).toEqual([
      'x.crit.critical', 'x.crit.near', 'x.crit.normal', 'x.crit.link.critical', 'x.crit.link.near', 'x.crit.mode.constrained', 'x.crit.mode.logical',
    ])
    expect(Object.keys(criticalityEncodings('x', 'box', () => '#fff', false))).not.toContain('x.crit.link.near')
    const s = parseSchedule(body)
    expect(criticalityPresent('x', s, ['1', 'n', 'missing'], ['1->n', 'nope'])).toEqual(['x.crit.mode.logical', 'x.crit.critical', 'x.crit.near', 'x.crit.link.critical'])
    expect(criticalityVars(s)).toEqual({ n: 1.3 })
    expect(criticalityVars(null)).toEqual({ n: 0 })
  })
})

describe('reasons and summary', () => {
  const s = parseSchedule(body)
  it('explains each class with the threshold', () => {
    expect(criticalityReason(s.tasks.get('1')!, s, t)).toBe('Critical: zero slack, any delay moves the finish')
    expect(criticalityReason(s.tasks.get('n')!, s, t)).toBe('Near-critical: slack within {n} days'.replace('{n}', '1.3'))
    expect(criticalityReason(s.tasks.get('o')!, s, t)).toBe('Slack above 1.3 days')
    // On a milestone's path, a critical task may carry slack toward the finish.
    expect(criticalityReason({ ...s.tasks.get('1')!, slack: 2 }, s, t)).toBe('On the path to the chosen milestone')
  })

  it('lists the figures then the reason, dates from the schedule start', () => {
    expect(scheduleDate(s, 2).toISOString().slice(0, 10)).toBe('2026-01-07')
    const line = scheduleSummary(s.tasks.get('1')!, s, t, (d) => String(d))
    expect(line).toBe('ES 0, EF 2, LS 0, LF 2, Slack: 0 d, Free slack: 0 d, Drag: 2 d, Critical: zero slack, any delay moves the finish')
    expect(scheduleSummary(s.tasks.get('n')!, s, t, String)).not.toMatch(/Drag/)
  })
})
