import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, render, renderHook, screen } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it } from 'vitest'
import { setViewportWidth } from '../test/viewport'
import { layout } from './tokens'
import { useFillHeight, useGridMetrics, usePhone } from './use-phone'

// The viewport stub only evaluates width queries, so `(pointer: coarse)` would
// always read as matching. Override matchMedia for that one query only and
// delegate everything else to the stub; restore the previous implementation
// after the assertion.
function setPointerCoarse(coarse: boolean): () => void {
  const previous = window.matchMedia
  window.matchMedia = ((query: string) => {
    if (query.includes('(pointer: coarse)')) {
      return {
        get matches() { return coarse },
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList
    }
    return previous(query)
  }) as typeof window.matchMedia
  return () => { window.matchMedia = previous }
}

describe('useGridMetrics', () => {
  it('is 40/36 on a fine pointer at 1280px', () => {
    // setViewportWidth reinstalls the stub, so the pointer override goes after it.
    setViewportWidth(1280)
    const restore = setPointerCoarse(false)
    try {
      expect(renderHook(useGridMetrics).result.current).toEqual({ rowHeight: 40, columnHeaderHeight: 36 })
    } finally { restore() }
  })

  it('is 48/44 on a fine pointer at 390px (phone width)', () => {
    setViewportWidth(390)
    const restore = setPointerCoarse(false)
    try {
      expect(renderHook(useGridMetrics).result.current).toEqual({ rowHeight: 48, columnHeaderHeight: 44 })
    } finally { restore() }
  })

  it('is 48/44 on a coarse pointer at 1280px, independently of width', () => {
    setViewportWidth(1280)
    const restore = setPointerCoarse(true)
    try {
      expect(renderHook(useGridMetrics).result.current).toEqual({ rowHeight: 48, columnHeaderHeight: 44 })
    } finally { restore() }
  })

  it('dilates heights with the effective text scale (200% text at 1280px)', () => {
    // jsdom has no ResizeObserver: install a fake that captures the probe
    // callback, then report a 32px rem (2x the 16px browser default base).
    setViewportWidth(1280)
    const previous = globalThis.ResizeObserver
    let fire: ((entries: Array<{ contentRect: { height: number } }>) => void) | null = null
    class FakeResizeObserver {
      constructor(cb: typeof fire) { fire = cb as never }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as never
    const restore = setPointerCoarse(false)
    try {
      const { result } = renderHook(useGridMetrics)
      expect(result.current).toEqual({ rowHeight: 40, columnHeaderHeight: 36 })
      act(() => fire?.([{ contentRect: { height: 32 } }]))
      expect(result.current).toEqual({ rowHeight: 80, columnHeaderHeight: 72 })
    } finally {
      restore()
      if (previous === undefined) delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
      else globalThis.ResizeObserver = previous
    }
  })
})

describe('usePhone', () => {
  it('is false at 1280px and true at 390px', () => {
    setViewportWidth(1280)
    expect(renderHook(usePhone).result.current).toBe(false)
    setViewportWidth(390)
    expect(renderHook(usePhone).result.current).toBe(true)
  })

  it('updates without remounting when the viewport crosses 600px', () => {
    setViewportWidth(1280)
    let mounts = 0
    function Probe() {
      const once = useRef(false)
      if (!once.current) { once.current = true; mounts += 1 }
      return <span>{usePhone() ? 'phone' : 'desktop'}</span>
    }
    render(<Probe />)
    expect(screen.getByText('desktop')).toBeInTheDocument()
    act(() => setViewportWidth(390))
    expect(screen.getByText('phone')).toBeInTheDocument()
    expect(mounts).toBe(1)
  })

  it('useFillHeight leaves the phone inset at the bottom, not 8px', () => {
    const ref = { current: document.createElement('div') }
    const { result } = renderHook(() => useFillHeight(ref as never, true))
    expect(layout.pageInsetPhone).toBe('12px')
    expect(result.current).toBe('calc(100dvh - 0px - 12px)')
  })

  it('useFillHeight is undefined when off', () => {
    const ref = { current: document.createElement('div') }
    expect(renderHook(() => useFillHeight(ref as never, false)).result.current).toBeUndefined()
  })

  // Defect (390px live check): without the directive, the shell's server layout,
  // which imports the engine barrel, ran MUI's client-only useMediaQuery factory
  // on the server and every /app page answered HTTP 500.
  it('is marked use client so server components can import the engine', () => {
    expect(readFileSync(join(__dirname, 'use-phone.ts'), 'utf8')).toMatch(/^'use client'\n/)
  })
})
