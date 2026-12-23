'use client'
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { trackSave } from '@eerp/core-front'

// Locally ordered list: HTML5 drag-and-drop (as the Kanban renderer) or Alt + the prev/next
// key on a focused item reorders at once, then saves; a rejected save puts the old order back.
// Used by the Teams sidebar (vertical, ArrowUp/Down) and the home menu (tiles, ArrowLeft/Right).
export function useReorder<T extends { id: string }>(
  items: T[],
  save: (ids: string[]) => Promise<unknown>,
  onError: (e: unknown) => void,
  keys: { prev: string; next: string } = { prev: 'ArrowUp', next: 'ArrowDown' },
) {
  const [list, setList] = useState(items)
  useEffect(() => setList(items), [items])
  const dragged = useRef<string | null>(null)
  const moveTo = (id: string, to: number) => {
    const from = list.findIndex((x) => x.id === id)
    if (from < 0 || to < 0 || to >= list.length || from === to) return
    const next = [...list]
    next.splice(to, 0, next.splice(from, 1)[0])
    const prev = list
    setList(next)
    trackSave(() => save(next.map((x) => x.id))).catch((e: unknown) => { setList(prev); onError(e) })
  }
  const itemProps = (id: string) => ({
    draggable: true,
    onDragStart: () => { dragged.current = id },
    onDragOver: (e: DragEvent) => e.preventDefault(),
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      const from = dragged.current
      dragged.current = null
      if (from) moveTo(from, list.findIndex((x) => x.id === id))
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== keys.prev && e.key !== keys.next)) return
      e.preventDefault()
      moveTo(id, list.findIndex((x) => x.id === id) + (e.key === keys.prev ? -1 : 1))
    },
  })
  return { list, itemProps, moveTo }
}
