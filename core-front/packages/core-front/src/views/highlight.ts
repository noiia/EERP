/** Opacity of the boxes, bars and links outside the hovered one's network. */
export const DIM_OPACITY = 0.25

/** `id`, every ancestor (walking links backwards) and every descendant (forwards), at
 * any depth: the network a hovered box highlights. Siblings and cousins are left out. */
export function relatedIds(id: string, links: readonly (readonly [from: string, to: string])[]): Set<string> {
  const out = new Map<string, string[]>()
  const into = new Map<string, string[]>()
  for (const [f, t] of links) {
    out.set(f, [...(out.get(f) ?? []), t])
    into.set(t, [...(into.get(t) ?? []), f])
  }
  const seen = new Set([id])
  const walk = (next: Map<string, string[]>) => {
    const stack = [id]
    const visited = new Set([id])
    while (stack.length) {
      for (const n of next.get(stack.pop()!) ?? []) {
        if (visited.has(n)) continue
        visited.add(n)
        seen.add(n)
        stack.push(n)
      }
    }
  }
  walk(out)
  walk(into)
  return seen
}
