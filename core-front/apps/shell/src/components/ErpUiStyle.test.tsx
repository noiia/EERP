import { afterEach, describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { useUiStore } from '@eerp/core-front'
import { ErpUiStyle } from './ErpUiStyle'

const css = () => Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n')

describe('ErpUiStyle', () => {
  afterEach(() => {
    act(() => useUiStore.getState().setUiStyle('pretty'))
  })

  it('injects no decorative motion in pretty or performance and swaps to performance rules', () => {
    const { unmount } = render(<ErpUiStyle />)
    // Pretty keeps only 120 ms state transitions on foreground/fill: no
    // entrance keyframes, stagger, pulse, hover displacement or shadows.
    expect(css()).not.toContain('erp-enter')
    expect(css()).not.toContain('erp-rise')
    expect(css()).not.toContain('erp-pop')
    expect(css()).not.toContain('erp-fade')
    expect(css()).not.toContain('erp-breathe')
    expect(css()).not.toContain('translateY')
    expect(css()).not.toContain('scale(0.94)')
    expect(css()).toContain('120ms')
    act(() => useUiStore.getState().setUiStyle('performance'))
    expect(css()).not.toContain('erp-enter')
    expect(css()).not.toContain('erp-breathe')
    expect(css()).toContain('MuiTouchRipple-root')
    expect(css()).toContain('0.01ms')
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
