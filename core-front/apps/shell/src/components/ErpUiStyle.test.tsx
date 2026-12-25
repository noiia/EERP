import { afterEach, describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { useUiStore } from '@eerp/core-front'
import { ErpUiStyle } from './ErpUiStyle'

const css = () => Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n')

describe('ErpUiStyle', () => {
  afterEach(() => {
    act(() => useUiStore.getState().setUiStyle('pretty'))
  })

  it('emits GPU-composited tactile rules in pretty mode and disables them in performance mode', () => {
    const { unmount } = render(<ErpUiStyle />)
    const prettySheet = css()
    // Pretty keeps 120 ms state transitions and adds subtle, GPU-only tactile
    // press/hover/bell cues with no entrance keyframes, stagger, or infinite pulse.
    expect(prettySheet).not.toContain('erp-enter')
    expect(prettySheet).not.toContain('erp-rise')
    expect(prettySheet).not.toContain('erp-pop')
    expect(prettySheet).not.toContain('erp-fade')
    expect(prettySheet).not.toContain('erp-breathe')
    expect(prettySheet).not.toContain('translateY')
    expect(prettySheet).not.toContain('scale(0.94)')
    expect(prettySheet).toContain('120ms')
    expect(prettySheet).toContain('cubic-bezier(0.22, 1, 0.36, 1)')
    expect(prettySheet).toContain('@media (prefers-reduced-motion: no-preference)')
    expect(prettySheet).toMatch(/:is\([^)]*\.erp-page[^)]*\)[^{]*:active[^{]*\{[^}]*scale\(0\.97\)/)
    expect(prettySheet).toMatch(/:is\([^)]*\.erp-page[^)]*\)[^{]*\.erp-launcher-tile:hover[^{]*\.erp-tile-icon\{[^}]*scale\(1\.08\)/)
    expect(prettySheet).toMatch(/:is\([^)]*\.erp-page[^)]*\)[^{]*\.erp-hub-tile:hover[^{]*\.erp-tile-icon\{[^}]*scale\(1\.08\)/)
    expect(prettySheet).toMatch(/:is\([^)]*\.erp-page[^)]*\)\s+\.erp-bell-has-new\{[^}]*animation-iteration-count:1/)
    expect(prettySheet).toContain('erp-bell-nudge')
    expect(prettySheet).not.toMatch(/\.erp-bell-has-new\{[^}]*infinite/)

    act(() => useUiStore.getState().setUiStyle('performance'))
    const perfSheet = css()
    expect(perfSheet).not.toContain('erp-enter')
    expect(perfSheet).not.toContain('erp-breathe')
    expect(perfSheet).not.toContain('erp-bell-nudge')
    expect(perfSheet).not.toContain('scale(0.97)')
    expect(perfSheet).not.toContain('scale(1.08)')
    expect(perfSheet).toContain('MuiTouchRipple-root')
    expect(perfSheet).toMatch(/animation-duration:\s*0\.01ms\s*!important/)
    expect(perfSheet).toMatch(/transition-duration:\s*0\.01ms\s*!important/)
    unmount()
  })

  it('scopes the global rules to the ERP page and overlay portals, not the document', () => {
    render(<ErpUiStyle />)
    expect(css()).not.toContain('\n* {')
    expect(css()).not.toMatch(/^\s*\*::before/m)
    expect(css()).toContain('.erp-page')
    expect(css()).toContain('.MuiDialog-root')
  })

  it('never hides .erp-page or overlay roots in performance mode — only their touch ripples', () => {
    useUiStore.getState().setUiStyle('performance')
    const { container } = render(
      <>
        <ErpUiStyle />
        <div className="erp-page" data-testid="erp-page">
          <span className="MuiTouchRipple-root" data-testid="ripple" />
        </div>
        <div className="MuiDialog-root" data-testid="dialog-root" />
      </>,
    )
    const sheet = css()
    // Regression: concatenating a comma-separated scope with a descendant
    // (`.erp-page, ..., .MuiSnackbar-root .MuiTouchRipple-root`) turned
    // `.erp-page` and every overlay root into standalone `display: none` rules.
    expect(sheet).toMatch(/:is\([^)]*\.erp-page[^)]*\)\s+\.MuiTouchRipple-root\{display:none;?\}/)
    expect(getComputedStyle(container.querySelector('[data-testid="erp-page"]')!).display).not.toBe('none')
    expect(getComputedStyle(container.querySelector('[data-testid="dialog-root"]')!).display).not.toBe('none')
    expect(getComputedStyle(container.querySelector('[data-testid="ripple"]')!).display).toBe('none')
  })
})
