import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../api/errors'
import { DependencyWizard, linkBroken, linkCandidates, linkLabel, linkSummary, suggestType, typeFromEdges } from './dependency-wizard'

const id = (s: string) => s
const tasks = [
  { id: 'a', name: 'Alpha' },
  { id: 'b', name: 'Beta' },
  { id: 'c', name: 'Gamma' },
  { id: 'd', name: 'Delta' },
]

describe('linkLabel', () => {
  it.each([
    ['fs', 0, ''],
    [null, 0, ''],
    ['fs', 3, '+3d'],
    ['ss', 0, 'SS'],
    ['ff', -2, 'FF -2d'],
    ['sf', 1, 'SF +1d'],
  ])('%s lag %s is %j', (type, lag, want) => expect(linkLabel(type, lag)).toBe(want))
})

describe('typeFromEdges', () => {
  it.each([
    ['end', 'start', 'fs'],
    ['start', 'start', 'ss'],
    ['end', 'end', 'ff'],
    ['start', 'end', 'sf'],
  ] as const)('%s → %s is %s', (from, to, want) => expect(typeFromEdges(from, to)).toBe(want))
})

describe('suggestType', () => {
  // A days 0-6, B days 7-8.
  const a = { s: 0, e: 6 }
  const b = { s: 7, e: 8 }
  it('keeps a link the bars still fit', () => {
    expect(linkBroken('fs', 0, a, b)).toBe(false)
    expect(suggestType('fs', 0, a, b)).toBeNull()
  })
  it('suggests the tightest type that holds once the bars break the link', () => {
    const late = { s: 1, e: 7 }
    expect(linkBroken('fs', 0, late, b)).toBe(true)
    expect(suggestType('fs', 0, late, b)).toBe('ff')
    // A lag shifts every type's bound alike: B's end lands exactly on A's end + 2.
    expect(suggestType('fs', 2, a, b)).toBe('ff')
  })
  it('suggests nothing when no type holds', () => {
    expect(suggestType('fs', 30, a, b)).toBeNull()
  })
})

describe('linkSummary', () => {
  it.each([
    ['fs', 0, 'B can start when A finishes'],
    ['fs', 3, 'B can start 3 days after A finishes'],
    ['ss', -2, 'B can start 2 days before A starts'],
    ['ff', 2, 'B can finish 2 days after A finishes'],
    ['sf', 0, 'B can finish when A starts'],
  ])('%s lag %s', (type, lag, want) => expect(linkSummary(id, type, lag, 'A', 'B')).toBe(want))
})

describe('linkCandidates', () => {
  // a → b → c: d is free.
  const links = [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'c' },
  ]
  it('as successor, drops itself, linked tasks and those it already leads to', () => {
    expect(linkCandidates('b', 'successor', tasks, links).map((t) => t.id)).toEqual(['d'])
    expect(linkCandidates('a', 'successor', tasks, links).map((t) => t.id)).toEqual(['d'])
  })
  it('as predecessor, drops the tasks already leading to it', () => {
    expect(linkCandidates('c', 'predecessor', tasks, links).map((t) => t.id)).toEqual(['d'])
    expect(linkCandidates('a', 'predecessor', tasks, links).map((t) => t.id)).toEqual(['c', 'd'])
  })
})

describe('DependencyWizard', () => {
  it('creates a link in three steps: type, task (either side), lag with its summary', async () => {
    const onSave = vi.fn(async () => {})
    const onClose = vi.fn()
    render(<DependencyWizard open task={tasks[0]} tasks={tasks} links={[]} onSave={onSave} onClose={onClose} />)
    const fs = screen.getByRole('radio', { name: /Finish to start/ })
    expect(fs).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: /Finish to finish/ }))
    expect(screen.getByRole('radio', { name: /Finish to finish/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    // No task picked yet: Next waits.
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Predecessor' }))
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Successor' }))
    const list = await screen.findByRole('listbox')
    expect(within(list).queryByText('Alpha')).toBeNull()
    fireEvent.click(within(list).getByText('Gamma'))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.change(screen.getByLabelText('Lag (days)'), { target: { value: '2' } })
    expect(screen.getByTestId('dependency-summary')).toHaveTextContent('Gamma can finish 2 days after Alpha finishes')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith({ from: 'a', to: 'c', type: 'ff', lag: 2 })
  })

  it('opens on the lag when a drag prefilled the type and the tasks', () => {
    render(
      <DependencyWizard
        open
        task={tasks[0]}
        tasks={tasks}
        links={[]}
        initial={{ type: 'ss', role: 'predecessor', other: 'b' }}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    expect(screen.getByTestId('dependency-summary')).toHaveTextContent('Beta can start when Alpha starts')
  })

  it('edits a link: its tasks fixed, an invalid lag blocks Save, a refusal stays shown, Delete offered', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new ApiError({ code: 'VALIDATION_ERROR', message: 'this dependency would create a cycle', status: 422 })).mockResolvedValue(undefined)
    const onDelete = vi.fn(async () => {})
    const onClose = vi.fn()
    render(
      <DependencyWizard
        open
        editing
        task={tasks[1]}
        tasks={tasks}
        links={[]}
        initial={{ type: 'fs', lag: 0, role: 'successor', other: 'a' }}
        onSave={onSave}
        onDelete={onDelete}
        onClose={onClose}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Alpha → Beta')).toBeInTheDocument()
    // The steps are tabs one can jump between.
    fireEvent.click(screen.getByRole('tab', { name: /Lag$/ }))
    const lag = screen.getByLabelText('Lag (days)')
    fireEvent.change(lag, { target: { value: '400' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.change(lag, { target: { value: '-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/would create a cycle/)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onDelete).toHaveBeenCalled()
  })

  it('returns focus to the opener when cancelled', async () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open dependency wizard
          </button>
          <DependencyWizard open={open} task={tasks[0]} tasks={tasks} links={[]} onSave={vi.fn(async () => {})} onClose={() => setOpen(false)} />
        </>
      )
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open dependency wizard' })
    opener.focus()
    fireEvent.click(opener)
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(opener)
  })

  it('shows a pending indicator and blocks dismissal while saving', async () => {
    let resolveSave: () => void = () => {}
    const onSave = vi.fn(() => new Promise<void>((resolve) => (resolveSave = resolve)))
    const onClose = vi.fn()
    render(<DependencyWizard open task={tasks[0]} tasks={tasks} links={[]} onSave={onSave} onClose={onClose} />)
    fireEvent.click(screen.getByRole('radio', { name: /Finish to finish/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Predecessor' }))
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Successor' }))
    fireEvent.click(within(await screen.findByRole('listbox')).getByText('Gamma'))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(await screen.findByRole('progressbar')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(onClose).not.toHaveBeenCalled()
    resolveSave()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('sizes the paper as a wizard (95% of the viewport), not the 480 px standard dialog', () => {
    render(<DependencyWizard open task={tasks[0]} tasks={tasks} links={[]} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(window.getComputedStyle(screen.getByRole('dialog')).maxWidth).toBe('95%')
  })
})
