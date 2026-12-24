export interface PertTaskInput { id: string; plannedHours?: number | null; dateStart?: string | null; deadline?: string | null; parentId?: string | null }
/** A dependency's relation: which end of the predecessor constrains which end of the successor. */
export type RelationType = 'fs' | 'ss' | 'ff' | 'sf'
/** from = predecessor, to = successor; `type` defaults to fs, `lag` (days, negative = lead) to 0. */
export interface PertLink { from: string; to: string; type?: RelationType | string | null; lag?: number | null }
/** A task's figures, in days from the origin. `slack` is the total float, `freeSlack` the free float; `drag` is set on zero-float critical activities only; a `summary` (a task with subtasks) rolls its leaves up. */
export interface PertNode { id: string; duration: number; noEstimate: boolean; es: number; ef: number; ls: number; lf: number; slack: number; freeSlack: number; drag: number | null; summary: boolean; critical: boolean }
export interface PertResult { nodes: Record<string, PertNode>; criticalLinks: Set<string>; hiddenLinks: number; cycle: string[] | null; origin: Date; finish: number }
/** `end`: the tasks whose longest path is traced (a milestone's tasks); omitted = the project finish. */
export interface PertOptions { end?: string[] | null }

export const HOURS_PER_DAY = 8
const DAY_MS = 86_400_000
const EPS = 1e-6

// Dates are absolute instants (ISO with offset), so ms / 86400000 never drifts with local DST.
export function taskDuration(t: PertTaskInput): { days: number; noEstimate: boolean } {
  if (t.plannedHours != null && t.plannedHours > 0) return { days: t.plannedHours / HOURS_PER_DAY, noEstimate: false }
  if (t.dateStart && t.deadline) {
    const d = (Date.parse(t.deadline) - Date.parse(t.dateStart)) / DAY_MS
    if (d > 0) return { days: d, noEstimate: false }
  }
  return { days: 1, noEstimate: true }
}

/**
 * The earliest start a link allows its successor (Go's linkBound): the predecessor's start (ss, sf)
 * or finish (fs, ff) plus the lag, minus the successor's duration when the link binds its finish.
 */
export function linkBound(type: string | null | undefined, lag: number, predEs: number, predEf: number, succDur: number): number {
  switch (type) {
    case 'ss': return predEs + lag
    case 'ff': return predEf + lag - succDur
    case 'sf': return predEs + lag - succDur
    default: return predEf + lag
  }
}

/** The latest finish a link allows its predecessor (Go's linkLateFinish), the backward mirror of linkBound. */
export function linkLateFinish(type: string | null | undefined, lag: number, succLs: number, succLf: number, predDur: number): number {
  switch (type) {
    case 'ss': return succLs - lag + predDur
    case 'ff': return succLf - lag
    case 'sf': return succLf - lag + predDur
    default: return succLs - lag
  }
}

export function offsetToDate(origin: Date, days: number): Date {
  return new Date(origin.getTime() + days * DAY_MS)
}

/**
 * Go's parallelSlack: for every zero-slack task, the least slack among the tasks in parallel with
 * it (neither upstream nor downstream; Infinity when none), in O(V log V + E). A zero-slack task off
 * the longest chain of zero-slack tasks is in parallel with one of that chain, so its answer is 0.
 */
function parallelSlack(order: string[], out: Map<string, { to: string }[]>, slack: (id: string) => number): Map<string, number> {
  const zero = (id: string) => slack(id) < EPS
  const reversed = [...order].reverse()
  // length: how many zero-slack tasks the longest chain from a task on holds; next: its continuation.
  const length = new Map<string, number>()
  const next = new Map<string, string>()
  let head: string | undefined
  for (const id of reversed) {
    let len = 0
    for (const { to } of out.get(id)!) if (length.get(to)! > len) { len = length.get(to)!; next.set(id, to) }
    length.set(id, zero(id) ? len + 1 : len)
    if (length.get(id)! > (head === undefined ? 0 : length.get(head)!)) head = id
  }
  const chain: string[] = []
  const pos = new Map<string, number>() // 1-based position on the chain
  for (let id = head; id !== undefined; id = next.get(id)) if (zero(id)) pos.set(id, chain.push(id))
  // after: the last chain position upstream of a task (or its own); before: the first downstream.
  const after = new Map<string, number>()
  const before = new Map<string, number>()
  for (const id of order) {
    const at = Math.max(after.get(id) ?? 0, pos.get(id) ?? 0)
    after.set(id, at)
    for (const { to } of out.get(id)!) after.set(to, Math.max(after.get(to) ?? 0, at))
  }
  for (const id of reversed) {
    let at = pos.get(id) ?? chain.length + 1
    for (const { to } of out.get(id)!) at = Math.min(at, before.get(to)!)
    before.set(id, at)
  }
  // Least slack first, each task settles the still open positions between the two; open[p] leads to the first open one from p on.
  const least = new Map(order.filter(zero).map((id) => [id, pos.has(id) ? Infinity : 0]))
  const open = Array.from({ length: chain.length + 2 }, (_, p) => p)
  const find = (p: number) => {
    while (open[p] !== p) p = open[p] = open[open[p]]
    return p
  }
  for (const id of [...order].sort((a, b) => slack(a) - slack(b))) {
    for (let p = find(after.get(id)! + 1); p < before.get(id)!; p = find(p)) {
      least.set(chain[p - 1], Math.max(0, slack(id)))
      open[p] = p + 1
    }
  }
  return least
}

/**
 * The critical path method, mirrored by Go's `schedule` (core/modules/project/schedule.go)
 * and pinned to it by core/modules/project/testdata/cpm_fixture.json: a link is fs/ss/ff/sf with a
 * lag in days (linkBound, linkLateFinish), leaf tasks are the activities (a summary's links reach every leaf under it), a dateStart is a "start no earlier
 * than" constraint, critical = on the longest path traced back to the end point (or, with no end
 * point, zero total float), and a zero-float critical activity's drag is its duration capped by
 * the least total float of the activities in parallel with it.
 */
export function computePert(tasks: PertTaskInput[], links: PertLink[], today: Date = new Date(), opts: PertOptions = {}): PertResult {
  const starts = tasks.map((t) => (t.dateStart ? Date.parse(t.dateStart) : NaN)).filter((n) => !Number.isNaN(n))
  const origin = starts.length
    ? new Date(Math.min(...starts))
    : new Date(today.getFullYear(), today.getMonth(), today.getDate())

  const nodes: Record<string, PertNode> = {}
  const children = new Map<string, string[]>()
  for (const t of tasks) {
    const { days, noEstimate } = taskDuration(t)
    nodes[t.id] = { id: t.id, duration: days, noEstimate, es: 0, ef: 0, ls: 0, lf: 0, slack: 0, freeSlack: 0, drag: null, summary: false, critical: false }
  }
  for (const t of tasks) {
    if (t.parentId && nodes[t.parentId] && t.parentId !== t.id) {
      const kids = children.get(t.parentId)
      if (kids) kids.push(t.id)
      else children.set(t.parentId, [t.id])
      nodes[t.parentId].summary = true
    }
  }
  const leafMemo = new Map<string, string[]>()
  const leaves = (id: string, depth = 0): string[] => {
    const known = leafMemo.get(id)
    if (known) return known
    const kids = children.get(id)
    // depth guards a parent loop
    const out = !kids || depth > tasks.length ? [id] : kids.flatMap((k) => leaves(k, depth + 1))
    leafMemo.set(id, out)
    return out
  }
  const cons = new Map<string, number>()
  for (const t of tasks) {
    const at = t.dateStart ? Date.parse(t.dateStart) : NaN
    if (!Number.isNaN(at)) cons.set(t.id, Math.max(0, (at - origin.getTime()) / DAY_MS))
  }
  const acts = Object.keys(nodes).filter((id) => !nodes[id].summary)

  const used: PertLink[] = []
  let hiddenLinks = 0
  for (const l of links) {
    if (nodes[l.from] && nodes[l.to]) used.push(l)
    else hiddenLinks++
  }
  // outL/inL: the links between activities. Between two summaries the leaves meet at a join point, an
  // activity of no duration at the latest start (ss, sf) or finish (fs, ff) of the from leaves: A+B
  // links do the work of A*B (Go's joinLink).
  type Leaf = { from: string; to: string; type: string; lag: number }
  const outL = new Map<string, Leaf[]>()
  const inL = new Map<string, Leaf[]>()
  for (const id of acts) { outL.set(id, []); inL.set(id, []) }
  const add = (from: string, to: string, type: string, lag: number) => {
    const leaf = { from, to, type, lag }
    outL.get(from)!.push(leaf)
    inL.get(to)!.push(leaf)
  }
  const joins = new Map<string, PertNode>()
  for (const l of used) {
    const type = l.type || 'fs', lag = l.lag ?? 0
    const from = leaves(l.from), to = leaves(l.to)
    if (from.length > 1 && to.length > 1) {
      const id = `join:${joins.size}`
      joins.set(id, { id, duration: 0, noEstimate: false, es: 0, ef: 0, ls: 0, lf: 0, slack: Infinity, freeSlack: 0, drag: null, summary: false, critical: false })
      acts.push(id)
      outL.set(id, [])
      inL.set(id, [])
      for (const a of from) add(a, id, type === 'ss' || type === 'sf' ? 'ss' : 'fs', 0)
      for (const b of to) add(id, b, type === 'ff' || type === 'sf' ? 'ff' : 'fs', lag)
      continue
    }
    for (const a of from) for (const b of to) if (a !== b) add(a, b, type, lag)
  }
  const node = (id: string) => joins.get(id) ?? nodes[id]

  // Kahn
  const deg = new Map([...inL].map(([id, ls]) => [id, ls.length]))
  const order: string[] = []
  const queue = [...deg].filter(([, d]) => d === 0).map(([id]) => id)
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const { to } of outL.get(id)!) {
      deg.set(to, deg.get(to)! - 1)
      if (deg.get(to) === 0) queue.push(to)
    }
  }
  if (order.length < acts.length) {
    // Leftovers include nodes merely downstream of a cycle; strip those (no leftover successor) to keep only the cycle.
    const done = new Set(order)
    const rest = new Set(acts.filter((id) => !done.has(id)))
    const ahead = new Map([...rest].map((id) => [id, outL.get(id)!.filter((l) => rest.has(l.to)).length]))
    const loose = [...rest].filter((id) => ahead.get(id) === 0)
    while (loose.length) {
      const id = loose.pop()!
      rest.delete(id)
      for (const { from: p } of inL.get(id)!) {
        if (!rest.has(p)) continue
        ahead.set(p, ahead.get(p)! - 1)
        if (ahead.get(p) === 0) loose.push(p)
      }
    }
    return { nodes, criticalLinks: new Set(), hiddenLinks, cycle: [...rest].filter((id) => !joins.has(id)), origin, finish: 0 }
  }

  const bound = (l: Leaf) => linkBound(l.type, l.lag, node(l.from).es, node(l.from).ef, node(l.to).duration)
  for (const id of order) {
    const n = node(id)
    // >= 0: a lead or a finish link never starts a task before the origin
    n.es = Math.max(cons.get(id) ?? 0, ...inL.get(id)!.map(bound))
    n.ef = n.es + n.duration
  }
  const finish = Math.max(0, ...order.map((id) => node(id).ef))
  for (const id of [...order].reverse()) {
    const n = node(id)
    n.lf = Math.min(finish, ...outL.get(id)!.map((l) => linkLateFinish(l.type, l.lag, node(l.to).ls, node(l.to).lf, n.duration)))
    n.ls = n.lf - n.duration
    if (!joins.has(id)) n.slack = n.ls - n.es // a join point is never critical, nor what caps a drag
    // Free float: the room before a successor's early start (or the finish) moves; through a join point, the room behind it.
    n.freeSlack = Math.min(finish - n.ef, ...outL.get(id)!.map((l) => node(l.to).es - bound(l) + (joins.get(l.to)?.freeSlack ?? 0)))
  }

  // The longest path, traced back from the end point through the predecessors driving each start.
  const end = opts.end ? new Set(opts.end.filter((id) => nodes[id]).flatMap((id) => leaves(id))) : null
  const target = end ? Math.max(-1, ...[...end].map((id) => nodes[id].ef)) : finish
  const from = order.filter((id) => (!end || end.has(id)) && Math.abs(node(id).ef - target) < EPS)
  const path = new Set<string>()
  while (from.length) {
    const id = from.shift()!
    if (path.has(id)) continue
    path.add(id)
    for (const l of inL.get(id)!) if (Math.abs(bound(l) - node(id).es) < EPS) from.push(l.from)
  }
  for (const id of order) node(id).critical = path.has(id) || (!end && node(id).slack < EPS)

  const parallel = parallelSlack(order, outL, (id) => node(id).slack)
  for (const id of order) {
    const n = node(id)
    if (n.critical && n.slack < EPS) n.drag = Math.min(n.duration, parallel.get(id)!)
  }

  for (const n of Object.values(nodes)) {
    if (!n.summary) continue
    const ls = leaves(n.id).map((id) => nodes[id])
    n.es = Math.min(...ls.map((l) => l.es))
    n.ef = Math.max(...ls.map((l) => l.ef))
    n.ls = Math.min(...ls.map((l) => l.ls))
    n.lf = Math.max(...ls.map((l) => l.lf))
    n.slack = Math.min(...ls.map((l) => l.slack))
    n.freeSlack = Math.min(...ls.map((l) => l.freeSlack))
    // Only the leaves are activities: a summary already spans its chapter, so it is never on the path itself.
    n.critical = false
  }

  const criticalLinks = new Set<string>()
  for (const l of used) {
    const a = nodes[l.from], b = nodes[l.to]
    if (a.critical && b.critical && Math.abs(linkBound(l.type, l.lag ?? 0, a.es, a.ef, b.duration) - b.es) < EPS) criticalLinks.add(`${l.from}->${l.to}`)
  }
  return { nodes, criticalLinks, hiddenLinks, cycle: null, origin, finish }
}
