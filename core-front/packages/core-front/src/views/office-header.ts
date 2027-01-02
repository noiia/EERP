import { useCallback, useEffect, useRef, useState, type FocusEvent } from 'react'

const HIDE_AFTER_LEAVE_MS = 600
const HIDE_AFTER_UNPIN_MS = 1500

/** Reveal state of the Euro-Office viewer's top bar (#115): hidden unless
 *  pinned (document opening, an error shown), pointed at, toggled from the
 *  touch pull tab, or holding keyboard focus. */
export function useAutoHideHeader(pinned: boolean) {
  const [pointed, setPointed] = useState(false)
  const [toggled, setToggled] = useState(false)
  const [focused, setFocused] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const wasPinned = useRef(pinned)

  const clear = () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }
  const hideAfter = useCallback((ms: number) => {
    clear()
    timer.current = setTimeout(() => {
      timer.current = undefined
      setPointed(false)
    }, ms)
  }, [])

  // Unpinned (the document just opened): let it be seen, then slide away.
  useEffect(() => {
    if (wasPinned.current && !pinned) {
      setPointed(true)
      hideAfter(HIDE_AFTER_UNPIN_MS)
    }
    wasPinned.current = pinned
  }, [pinned, hideAfter])
  useEffect(() => clear, [])

  return {
    shown: pinned || pointed || toggled || focused,
    reveal: useCallback(() => {
      clear()
      setPointed(true)
    }, []),
    scheduleHide: useCallback(() => hideAfter(HIDE_AFTER_LEAVE_MS), [hideAfter]),
    // The chevron must hide even while the pointer is over the bar or it holds
    // focus: hiding clears those too, so a click while hovering/focused
    // reliably hides and the next click re-reveals.
    toggle: useCallback(() => {
      const hide = pinned || pointed || toggled || focused
      setToggled(!hide)
      if (hide) {
        setPointed(false)
        setFocused(false)
      }
    }, [pinned, pointed, toggled, focused]),
    focusProps: {
      onFocus: useCallback(() => setFocused(true), []),
      onBlur: useCallback((e: FocusEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }, []),
    },
  }
}
