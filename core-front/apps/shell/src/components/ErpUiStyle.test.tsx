import { afterEach, describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { useUiStore } from '@eerp/core-front'
import { ErpUiStyle } from './ErpUiStyle'

const css = () => Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n')

describe('ErpUiStyle', () => {
  afterEach(() => useUiStore.getState().setUiStyle('pretty'))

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
})
