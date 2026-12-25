import { describe, expect, it } from 'vitest'
import fixture from '../../../../../../core/modules/project/testdata/risk_pert_fixture.json'
import cpm from '../../../../../../core/modules/project/testdata/cpm_fixture.json'
import { computePert, offsetToDate, taskDuration } from './pert'

const t = (id: string, days: number) => ({ id, plannedHours: days * 8 })

describe('taskDuration', () => {
  it('uses planned hours', () => expect(taskDuration({ id: 'a', plannedHours: 16 })).toEqual({ days: 2, noEstimate: false }))
  it('hours win over dates', () =>
    expect(taskDuration({ id: 'a', plannedHours: 8, dateStart: '2026-01-01T00:00:00Z', deadline: '2026-01-10T00:00:00Z' }).days).toBe(1))
  it('falls back to dates', () =>
    expect(taskDuration({ id: 'a', dateStart: '2026-01-01T00:00:00Z', deadline: '2026-01-04T00:00:00Z' })).toEqual({ days: 3, noEstimate: false }))
  it.each([
    ['inverted', { dateStart: '2026-01-04T00:00:00Z', deadline: '2026-01-01T00:00:00Z' }],
    ['equal', { dateStart: '2026-01-04T00:00:00Z', deadline: '2026-01-04T00:00:00Z' }],
    ['only start', { dateStart: '2026-01-04T00:00:00Z' }],
    ['only deadline', { deadline: '2026-01-04T00:00:00Z' }],
    ['zero hours', { plannedHours: 0 }],
  ])('%s is no estimate', (_n, extra) => expect(taskDuration({ id: 'a', ...extra })).toEqual({ days: 1, noEstimate: true }))
})

describe('computePert', () => {
  it('chain', () => {
    const r = computePert([t('A', 2), t('B', 3), t('C', 1)], [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }])
    expect(r.finish).toBe(6)
    for (const n of Object.values(r.nodes)) expect(n.critical && n.slack === 0).toBe(true)
    expect([...r.criticalLinks].sort()).toEqual(['A->B', 'B->C'])
  })
  it('diamond', () => {
    const r = computePert(
      [t('A', 1), t('B', 5), t('C', 2), t('D', 1)],
      [{ from: 'A', to: 'B' }, { from: 'B', to: 'D' }, { from: 'A', to: 'C' }, { from: 'C', to: 'D' }],
    )
    expect(r.nodes.C.slack).toBe(3)
    expect(r.nodes.B.critical).toBe(true)
    expect(r.nodes.C.critical).toBe(false)
    expect(r.criticalLinks.has('A->C')).toBe(false)
    expect(r.criticalLinks.has('A->B')).toBe(true)
  })
  it('parallel critical chains', () => {
    const r = computePert([t('A', 2), t('B', 2), t('C', 2), t('D', 2)], [{ from: 'A', to: 'B' }, { from: 'C', to: 'D' }])
    expect(Object.values(r.nodes).every((n) => n.critical)).toBe(true)
  })
  it('ignores links to tasks outside the set', () => {
    const r = computePert([t('A', 2)], [{ from: 'A', to: 'Z' }])
    expect(r.hiddenLinks).toBe(1)
    expect(r.nodes.A.critical).toBe(true)
  })
  it('cycle', () => {
    const r = computePert([t('A', 1), t('B', 1), t('C', 1)], [{ from: 'A', to: 'B' }, { from: 'B', to: 'A' }, { from: 'B', to: 'C' }])
    expect([...(r.cycle ?? [])].sort()).toEqual(['A', 'B'])
    expect(Object.values(r.nodes).some((n) => n.critical)).toBe(false)
  })
  it('origin', () => {
    const r = computePert([{ id: 'A', dateStart: '2026-03-02T00:00:00Z' }, { id: 'B', dateStart: '2026-02-01T00:00:00Z' }], [])
    expect(r.origin.toISOString()).toBe('2026-02-01T00:00:00.000Z')
    const today = new Date(2026, 5, 7, 15, 30)
    expect(computePert([t('A', 1)], [], today).origin).toEqual(new Date(2026, 5, 7))
    expect(offsetToDate(new Date(Date.UTC(2026, 0, 1)), 2).toISOString()).toBe('2026-01-03T00:00:00.000Z')
  })
  it('matches the shared Go fixture', () => {
    expect(computePert(fixture.tasks, fixture.links).finish).toBeCloseTo(fixture.finish, 6)
  })
})

describe('computePert matches Go on the shared CPM fixture', () => {
  for (const c of cpm.cases) {
    it(c.name, () => {
      const r = computePert(c.tasks, c.links, new Date(2026, 0, 1), { end: c.end })
      expect(r.finish).toBeCloseTo(c.finish, 9)
      for (const [id, w] of Object.entries(c.expect)) {
        const n = r.nodes[id]
        expect({ id, es: n.es, ef: n.ef, ls: n.ls, lf: n.lf, slack: n.slack, free: n.freeSlack, drag: n.drag, critical: n.critical }).toEqual({ id, ...w })
      }
    })
  }
})

describe('computePert on random plans', () => {
  // A seeded generator (mulberry32): the same plans on every run.
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  const plan = (r: () => number, back: boolean) => {
    const n = 3 + Math.floor(r() * 10)
    const tasks = Array.from({ length: n }, (_, i) => t(`T${i}`, 1 + Math.floor(r() * 3)))
    const links = Array.from({ length: Math.floor(r() * 2 * n) }, () => {
      const a = Math.floor(r() * n), b = Math.floor(r() * n)
      const [from, to] = back ? [a, b] : [Math.min(a, b), Math.max(a, b)]
      return { from: `T${from}`, to: `T${to}`, type: ['fs', 'fs', 'ss', 'ff', 'sf'][Math.floor(r() * 5)], lag: Math.floor(r() * 4) - 1 }
    }).filter((l) => l.from !== l.to)
    const reach = new Set(links.map((l) => `${l.from}>${l.to}`))
    for (const k of tasks) for (const a of tasks) for (const b of tasks) if (reach.has(`${a.id}>${k.id}`) && reach.has(`${k.id}>${b.id}`)) reach.add(`${a.id}>${b.id}`)
    return { tasks, links, reach }
  }

  it('drag = the duration capped by the least slack in parallel', () => {
    const r = random(1)
    for (let i = 0; i < 1000; i++) {
      const { tasks, links, reach } = plan(r, false)
      const all = Object.values(computePert(tasks, links).nodes)
      for (const n of all) {
        const parallel = all.filter((o) => o.id !== n.id && !reach.has(`${n.id}>${o.id}`) && !reach.has(`${o.id}>${n.id}`))
        const want = n.critical && n.slack < 1e-6 ? Math.min(n.duration, ...parallel.map((o) => Math.max(0, o.slack))) : null
        expect({ plan: i, id: n.id, drag: n.drag }).toEqual({ plan: i, id: n.id, drag: want })
      }
    }
  })

  it('cycle = the tasks on a loop or between two loops', () => {
    const r = random(2)
    let cycles = 0
    for (let i = 0; i < 1000; i++) {
      const { tasks, links, reach } = plan(r, true)
      const loops = tasks.map((x) => x.id).filter((id) => reach.has(`${id}>${id}`))
      const from = (id: string, to: boolean) => loops.some((l) => l === id || reach.has(to ? `${id}>${l}` : `${l}>${id}`))
      const got = computePert(tasks, links).cycle
      expect(got && [...got].sort()).toEqual(loops.length ? tasks.map((x) => x.id).filter((id) => from(id, true) && from(id, false)).sort() : null)
      if (got) cycles++
    }
    expect(cycles).toBeGreaterThan(100)
  })

  it('a link between summaries schedules like the links between their subtasks', () => {
    const r = random(3)
    let cycles = 0
    for (let i = 0; i < 1000; i++) {
      const groups = Array.from({ length: 4 }, (_, g) => ({ id: `S${g}`, kids: Array.from({ length: 1 + Math.floor(r() * 4) }, (_, k) => `S${g}.${k}`) }))
      const tasks = groups.flatMap((g) => [t(g.id, 1), ...g.kids.map((k) => ({ ...t(k, 1 + Math.floor(r() * 3)), parentId: g.id }))])
      const links = Array.from({ length: 1 + Math.floor(r() * 5) }, () => {
        const a = Math.floor(r() * 4), b = r() < 0.05 ? a : Math.floor(r() * 4)
        const from = groups[Math.min(a, b)], to = groups[Math.max(a, b)]
        return { from: r() < 0.7 ? from.id : from.kids[0], to: r() < 0.7 ? to.id : to.kids[0], type: ['fs', 'ss', 'ff', 'sf'][Math.floor(r() * 4)], lag: Math.floor(r() * 4) - 1 }
      })
      const under = (id: string) => groups.find((g) => g.id === id)?.kids ?? [id]
      const pairs = links.flatMap((l) => under(l.from).flatMap((from) => under(l.to).filter((to) => to !== from).map((to) => ({ ...l, from, to }))))
      const got = computePert(tasks, links), want = computePert(tasks, pairs)
      expect({ plan: i, finish: got.finish, nodes: got.nodes }).toEqual({ plan: i, finish: want.finish, nodes: want.nodes })
      expect(got.cycle && [...got.cycle].sort()).toEqual(want.cycle && [...want.cycle].sort())
      if (got.cycle) cycles++
    }
    expect(cycles).toBeGreaterThan(20)
    expect(cycles).toBeLessThan(800)
  })
})
