import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createTheme } from '@mui/material/styles'
import { describe, expect, it } from 'vitest'
import { DISPLAY_MODES } from '../../api/view-fields'
import { colorGroupItems, GANTT, LEGENDS, legendItems, markOf, PERT, RISK, type Encodings } from './legend'
import { linkClassMark } from '../criticality'

const light = createTheme()
const dark = createTheme({ palette: { mode: 'dark' } })
const t = (s: string) => `<${s}>`

// The display modes that draw a diagram: each must explain its marks.
const DIAGRAM_MODES = ['gantt', 'wbs', 'pert', 'obs', 'pbs', 'risk', 'matrix']

describe('LEGENDS registry', () => {
  it('names every display mode: a new one must register its legend (or an explicit null)', () => {
    for (const mode of DISPLAY_MODES) expect(LEGENDS, `display mode "${mode}" has no LEGENDS entry`).toHaveProperty(mode)
  })

  it('gives every diagram mode a non-empty set of encodings', () => {
    for (const mode of DIAGRAM_MODES) expect(Object.keys(LEGENDS[mode as keyof typeof LEGENDS] ?? {}).length, mode).toBeGreaterThan(0)
  })

  it('resolves every mark in light and dark mode, never color alone for a line', () => {
    for (const defs of Object.values(LEGENDS).filter((d): d is Encodings => !!d)) {
      for (const [key, def] of Object.entries(defs)) {
        for (const th of [light, dark]) {
          const m = def.mark(th)
          expect(m.color, key).toMatch(/\S/)
          if (m.shape === 'text') expect(m.text, key).toBeTruthy()
        }
      }
    }
  })

  it('translates every label and reason in French (the shell and module catalogs)', () => {
    // vitest runs from packages/core-front; every catalog merges into one registry at runtime.
    const root = resolve(process.cwd(), '../../..')
    const files = [resolve(root, 'core-front/apps/shell/i18n/fr.po'), ...readdirSync(resolve(root, 'core/modules')).map((m) => resolve(root, 'core/modules', m, 'i18n/fr.po')).filter(existsSync)]
    const po = files.map((f) => readFileSync(f, 'utf8')).join('\n')
    const translated = new Set<string>()
    for (const m of po.matchAll(/^msgid "((?:[^"\\]|\\.)*)"\nmsgstr "((?:[^"\\]|\\.)+)"/gm)) translated.add(m[1].replace(/\\"/g, '"'))
    const msgids = new Set<string>(['Legend', 'Show all', 'Legend position', 'Top left', 'Top right', 'Bottom left', 'Bottom right', 'Nothing to explain in this view', 'Color group'])
    for (const defs of Object.values(LEGENDS).filter((d): d is Encodings => !!d)) {
      for (const def of Object.values(defs)) {
        msgids.add(def.label)
        if (def.reason) msgids.add(def.reason)
      }
    }
    expect([...msgids].filter((id) => !translated.has(id))).toEqual([])
  })
})

describe('legendItems', () => {
  it('lists only the present keys, in definition order, translated', () => {
    const items = legendItems(PERT, light, t, { present: ['pert.link', 'pert.crit.link.critical'] })
    expect(items.map((i) => i.key)).toEqual(['pert.crit.link.critical', 'pert.link'])
    expect(items[0]).toMatchObject({ label: '<Critical link>', reason: '<Drives its successor with zero slack>' })
    // The mark is the one the PERT renderer draws its critical links with (criticality.ts).
    expect(items[0].mark).toEqual(linkClassMark('critical', light))
    expect(items[0].mark).toMatchObject({ shape: 'line', color: light.palette.error.main, width: 3 })
    expect(markOf(PERT, 'pert.link', light).width).toBe(1)
  })

  it('lists every entry with showAll, and every entry when no presence is given', () => {
    expect(legendItems(RISK, light, t, { present: [], showAll: true })).toHaveLength(Object.keys(RISK).length)
    expect(legendItems(RISK, light, t)).toHaveLength(Object.keys(RISK).length)
    expect(legendItems(RISK, light, t, { present: [] })).toEqual([])
  })

  it('fills {n} in reasons and appends the data-driven rows', () => {
    const defs: Encodings = { a: { label: 'A', reason: 'within {n} days, {missing}', mark: () => ({ shape: 'box', color: '#000' }) } }
    const extra = colorGroupItems(new Map([['#ff0000', 'Design'], ['#00ff00', '']]), t)
    const items = legendItems(defs, light, (s) => s, { vars: { n: 7 }, extra })
    expect(items.map((i) => i.reason)).toEqual(['within 7 days, {missing}', '<Color group>', '<Color group>'])
    expect(items.slice(1).map((i) => [i.key, i.label, i.mark.color])).toEqual([
      ['color:#ff0000', 'Design', '#ff0000'],
      ['color:#00ff00', '#00ff00', '#00ff00'],
    ])
  })

  it('explains the critical path with its criterion and gives a broken link a dash, not only a color', () => {
    const items = legendItems(GANTT, light, (s) => s, { present: ['gantt.crit.critical', 'gantt.violated'] })
    expect(items[0].reason).toMatch(/zero slack/)
    expect(items[0].mark).toMatchObject({ outline: light.palette.error.main, width: 3 })
    expect(items[1].mark).toMatchObject({ dash: true, color: light.palette.warning.main })
  })
})
