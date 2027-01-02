'use client'
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import useMediaQuery from '@mui/material/useMediaQuery'
import { layout } from './tokens'

/** True below `layout.phoneMaxWidth` — the one JS phone switch (same query as AppTopBar).
 * Re-renders on a viewport change, never remounts. Server and first paint render desktop. */
export function usePhone(): boolean {
  return useMediaQuery(`(max-width:${layout.phoneMaxWidth - 0.05}px)`, { noSsr: false })
}

/** Effective `rem` size in px, relative to the browser default (16 px, what
 * the rendered root measures under buildAppTheme + CssBaseline). The type
 * scale is rem-based, so OS/browser text scaling that changes the effective
 * rem size would otherwise double cell text inside fixed px rows. A hidden
 * 1rem probe measured by ResizeObserver reads whatever rem size is actually
 * in effect, whatever its source (UA stylesheet, inline style, CSS); no
 * media query reports it. Falls back to 1 where ResizeObserver is
 * unavailable (SSR, jsdom). */
const BASE_FONT_PX = 16

function useTextScale(): number {
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const probe = document.createElement('div')
    probe.style.cssText =
      'position:absolute;visibility:hidden;height:1rem;width:0;pointer-events:none'
    document.body.appendChild(probe)
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height
      if (height && height > 0) {
        setScale((prev) => {
          const next = Math.round((height / BASE_FONT_PX) * 100) / 100
          return next === prev ? prev : next
        })
      }
    })
    observer.observe(probe)
    return () => {
      observer.disconnect()
      probe.remove()
    }
  }, [])
  return scale
}

/** Measured DataGrid geometry for the current input mode. Touch heights
 * (48/44) apply on a phone width OR a coarse pointer, each read through its
 * own media query so pointer and width stay independent: a coarse-pointer
 * tablet at 1280px gets touch density, a fine-pointer phone-width window
 * gets it through `usePhone`. Desktop is 40/36 (DESIGN.md Data tables and
 * trees). Heights dilate with the effective text scale (`useTextScale`), so
 * 200% text gets 80/72 rather than overflowing 40/36 rows. Call
 * unconditionally in grid-owning components. */
export function useGridMetrics(): { rowHeight: number; columnHeaderHeight: number } {
  const phone = usePhone()
  const coarse = useMediaQuery('(pointer: coarse)')
  const textScale = useTextScale()
  if (phone || coarse) {
    return {
      rowHeight: Math.round(layout.gridTouchRowHeight * textScale),
      columnHeaderHeight: Math.round(layout.gridTouchHeaderHeight * textScale),
    }
  }
  return {
    rowHeight: Math.round(layout.gridRowHeight * textScale),
    columnHeaderHeight: Math.round(layout.gridHeaderHeight * textScale),
  }
}

/** Phone only: a CSS height that fills the screen from the element's own top to the bottom
 * edge (its page offset, so scrolling doesn't change it), for canvases whose chrome above
 * varies. Re-measured after every render and on resize; `undefined` until measured. */
export function useFillHeight(ref: RefObject<HTMLElement | null>, on: boolean): string | undefined {
  const [top, setTop] = useState<number | null>(null)
  const measure = () => {
    const el = ref.current
    if (on && el) setTop(Math.round(el.getBoundingClientRect().top + window.scrollY))
  }
  useLayoutEffect(measure)
  useEffect(() => {
    if (!on) return
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [on])
  return on ? `calc(100dvh - ${top ?? 0}px - ${layout.pageInsetPhone})` : undefined
}
