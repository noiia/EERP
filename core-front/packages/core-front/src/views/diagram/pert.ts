export interface PertTaskInput { id: string; plannedHours?: number | null; dateStart?: string | null; deadline?: string | null; parentId?: string | null }
export interface PertLink { from: string; to: string } // from = blocker, to = dependent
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

export function offsetToDate(origin: Date, days: number): Date {
  return new Date(origin.getTime() + days * DAY_MS)
}

/**
 * The critical path method, mirrored by Go's `schedule` (core/modules/project/schedule.go)
 * and pinned to it by core/modules/project/testdata/cpm_fixture.json: leaf tasks are the
 * activities (a summary's links reach every leaf under it), a dateStart is a "start no earlier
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
      children.set(t.parentId, [...(children.get(t.parentId) ?? []), t.id])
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
  const out = new Map<string, string[]>()
  const inn = new Map<string, string[]>()
  for (const id of acts) { out.set(id, []); inn.set(id, []) }
  const seen = new Set<string>()
  for (const l of used) {
    for (const a of leaves(l.from)) {
      for (const b of leaves(l.to)) {
        if (a === b || seen.has(`${a}->${b}`)) continue
        seen.add(`${a}->${b}`)
        out.get(a)!.push(b)
        inn.get(b)!.push(a)
      }
    }
  }

  // Kahn
  const deg = new Map([...inn].map(([id, b]) => [id, b.length]))
  const order: string[] = []
  const queue = [...deg].filter(([, d]) => d === 0).map(([id]) => id)
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const n of out.get(id)!) {
      deg.set(n, deg.get(n)! - 1)
      if (deg.get(n) === 0) queue.push(n)
    }
  }
  if (order.length < acts.length) {
    // Leftovers include nodes merely downstream of a cycle; strip those (no leftover successor) to keep only the cycle.
    let rest = acts.filter((id) => !order.includes(id))
    for (let changed = true; changed; ) {
      const next = rest.filter((id) => out.get(id)!.some((s) => rest.includes(s)))
      changed = next.length !== rest.length
      rest = next
    }
    return { nodes, criticalLinks: new Set(), hiddenLinks, cycle: rest, origin, finish: 0 }
  }

  for (const id of order) {
    const n = nodes[id]
    n.es = Math.max(cons.get(id) ?? 0, ...inn.get(id)!.map((b) => nodes[b].ef))
    n.ef = n.es + n.duration
  }
  const finish = Math.max(0, ...order.map((id) => nodes[id].ef))
  for (const id of [...order].reverse()) {
    const n = nodes[id]
    n.lf = Math.min(finish, ...out.get(id)!.map((s) => nodes[s].ls))
    n.ls = n.lf - n.duration
    n.slack = n.ls - n.es
    n.freeSlack = Math.min(finish, ...out.get(id)!.map((s) => nodes[s].es)) - n.ef
  }

  // The longest path, traced back from the end point through the predecessors driving each start.
  const end = opts.end ? new Set(opts.end.filter((id) => nodes[id]).flatMap((id) => leaves(id))) : null
  const target = end ? Math.max(-1, ...[...end].map((id) => nodes[id].ef)) : finish
  const from = order.filter((id) => (!end || end.has(id)) && Math.abs(nodes[id].ef - target) < EPS)
  const path = new Set<string>()
  while (from.length) {
    const id = from.shift()!
    if (path.has(id)) continue
    path.add(id)
    for (const p of inn.get(id)!) if (Math.abs(nodes[p].ef - nodes[id].es) < EPS) from.push(p)
  }
  for (const id of order) nodes[id].critical = path.has(id) || (!end && nodes[id].slack < EPS)

  const reach = (id: string, next: Map<string, string[]>, into: Set<string>) => {
    const stack = [id]
    while (stack.length) for (const m of next.get(stack.pop()!)!) if (!into.has(m)) { into.add(m); stack.push(m) }
  }
  for (const id of order) {
    const n = nodes[id]
    if (!n.critical || n.slack >= EPS) continue
    const related = new Set([id])
    reach(id, out, related)
    reach(id, inn, related)
    n.drag = Math.min(n.duration, ...order.filter((o) => !related.has(o)).map((o) => Math.max(0, nodes[o].slack)))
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
    if (a.critical && b.critical && Math.abs(a.ef - b.es) < EPS) criticalLinks.add(`${l.from}->${l.to}`)
  }
  return { nodes, criticalLinks, hiddenLinks, cycle: null, origin, finish }
}
