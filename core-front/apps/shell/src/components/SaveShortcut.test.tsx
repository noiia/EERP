import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { SaveShortcut } from './SaveShortcut'

// jsdom lays nothing out, so every element reports no box; give rendered ones one.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
    return (this.hidden ? [] : [{}]) as unknown as DOMRectList
  })
})
afterEach(() => vi.restoreAllMocks())

const ctrlEnter = (target: Element | Window = window, init: KeyboardEventInit = { ctrlKey: true }) =>
  fireEvent.keyDown(target, { key: 'Enter', ...init })

describe('SaveShortcut', () => {
  it('clicks the Save button on Ctrl+Enter and Cmd+Enter', () => {
    const onClick = vi.fn()
    render(<><SaveShortcut /><button aria-label="Save" onClick={onClick}>x</button></>)
    ctrlEnter()
    ctrlEnter(window, { metaKey: true })
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('submits the focused form through its submit button', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault())
    const { getByRole } = render(
      <><SaveShortcut /><form onSubmit={onSubmit}><input aria-label="name" /><button type="submit">Go</button></form></>,
    )
    const input = getByRole('textbox')
    input.focus()
    ctrlEnter(input)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('prefers the open dialog over the page behind it', () => {
    const page = vi.fn()
    const dialog = vi.fn()
    render(
      <><SaveShortcut />
        <button onClick={page}>Save</button>
        <div role="dialog"><button onClick={dialog}>Save</button></div>
      </>,
    )
    ctrlEnter()
    expect(dialog).toHaveBeenCalled()
    expect(page).not.toHaveBeenCalled()
  })

  it('ignores disabled or hidden buttons', () => {
    const onClick = vi.fn()
    render(
      <><SaveShortcut />
        <button aria-label="Save" disabled onClick={onClick}>x</button>
        <button aria-label="Save" hidden onClick={onClick}>x</button>
      </>,
    )
    ctrlEnter()
    expect(onClick).not.toHaveBeenCalled()
  })

  it('leaves plain Enter and chords another handler already took', () => {
    const onClick = vi.fn()
    const { getByLabelText } = render(
      <><SaveShortcut />
        <button aria-label="Save" onClick={onClick}>x</button>
        <textarea aria-label="chat" onKeyDown={(e) => { if (e.ctrlKey) e.preventDefault() }} />
      </>,
    )
    fireEvent.keyDown(window, { key: 'Enter' })
    ctrlEnter(getByLabelText('chat'))
    expect(onClick).not.toHaveBeenCalled()
  })
})
