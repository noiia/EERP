import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import type { FieldDescriptor } from './descriptor'
import { StatusBar } from './status-bar'
import { StatusBadge, statusTone } from './status-badge'

const statusField: FieldDescriptor = {
  name: 'status',
  label: 'Status',
  type: 'selection',
  selection: { options: ['draft', 'sent', 'paid', 'overdue', 'cancelled'] },
}

describe('StatusBar', () => {
  it('renders one chip per declared option, in declaration order', () => {
    render(<StatusBar field={statusField} value="sent" />)
    for (const option of ['draft', 'sent', 'paid', 'overdue', 'cancelled']) {
      expect(screen.getByText(option)).toBeInTheDocument()
    }
  })

  it('is read-only without onSelect: no button/link roles, just static chips', () => {
    render(<StatusBar field={statusField} value="sent" />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('renders nothing for a value the options list has never heard of, without crashing', () => {
    render(<StatusBar field={statusField} value="not-a-real-status" />)
    // Still renders every step — just none of them read as done/current.
    expect(screen.getByText('draft')).toBeInTheDocument()
  })

  it('renders nothing when the field declares no options', () => {
    const empty: FieldDescriptor = { name: 'status', label: 'Status', type: 'selection', selection: { options: [] } }
    const { container } = render(<StatusBar field={empty} value="x" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('has an accessible nav landmark labeled "Status"', () => {
    render(<StatusBar field={statusField} value="draft" />)
    expect(screen.getByRole('navigation', { name: 'Status' })).toBeInTheDocument()
  })

  it('lists only the given steps, in their order', () => {
    render(<StatusBar field={statusField} value="sent" steps={['paid', 'sent']} />)
    expect(screen.getByText('paid')).toBeInTheDocument()
    expect(screen.queryByText('draft')).not.toBeInTheDocument()
    const chips = screen.getAllByText(/paid|sent/).map((el) => el.textContent)
    expect(chips).toEqual(['paid', 'sent'])
  })

  it('still shows a real current value the steps leave out, last', () => {
    render(<StatusBar field={statusField} value="cancelled" steps={['draft', 'sent']} />)
    expect(screen.getByText('cancelled').closest('[aria-current="step"]')).not.toBeNull()
  })

  // The other steps are display:none below the mobile breakpoint (jsdom
  // applies only base styles), hence `hidden: true` to reach them.
  it('makes every other step a button with onSelect', () => {
    const onSelect = vi.fn()
    render(<StatusBar field={statusField} value="sent" onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: 'paid', hidden: true }))
    expect(onSelect).toHaveBeenCalledWith('paid')
  })

  it('the current step opens a menu of every step (how a phone changes it)', () => {
    const onSelect = vi.fn()
    render(<StatusBar field={statusField} value="sent" onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: 'sent' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'draft', 'sent', 'paid', 'overdue', 'cancelled',
    ])
    fireEvent.click(screen.getByRole('menuitem', { name: 'sent' }))
    expect(onSelect).not.toHaveBeenCalled() // picking the current one is a no-op
    fireEvent.click(screen.getByRole('button', { name: 'sent' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'overdue' }))
    expect(onSelect).toHaveBeenCalledWith('overdue')
  })

  it('keeps earlier steps quiet: no completion check or success tone inferred from order', () => {
    render(<StatusBar field={statusField} value="sent" />)
    const draft = screen.getByText('draft').closest('.MuiChip-root')!
    const sent = screen.getByText('sent').closest('.MuiChip-root')!
    expect(draft).not.toHaveClass(/MuiChip-colorSuccess/)
    expect(draft.querySelector('svg[data-icon="check"]')).toBeNull()
    expect(draft).not.toHaveAttribute('aria-current')
    expect(sent).toHaveAttribute('aria-current', 'step')
    expect(sent).toHaveClass(/MuiChip-colorPrimary/)
  })

  it('picking the current step in the menu commits nothing', () => {
    const onSelect = vi.fn()
    render(<StatusBar field={statusField} value="sent" onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: 'sent' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'sent' }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('disabled keeps the steps but makes them inert', () => {
    const onSelect = vi.fn()
    render(<StatusBar field={statusField} value="sent" onSelect={onSelect} disabled />)
    fireEvent.click(screen.getByRole('button', { name: 'paid', hidden: true }))
    fireEvent.click(screen.getByRole('button', { name: 'sent', hidden: true }))
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

describe('statusTone', () => {
  it.each([
    ['invoice', 'draft', 'neutral'],
    ['invoice', 'cancelled', 'neutral'],
    ['invoice', 'confirmed', 'info'],
    ['invoice', 'sent', 'info'],
    ['invoice', 'paid', 'success'],
    ['invoice', 'overdue', 'warning'],
    ['quote', 'draft', 'neutral'],
    ['quote', 'declined', 'neutral'],
    ['quote', 'confirmed', 'info'],
    ['quote', 'sent', 'info'],
    ['quote', 'accepted', 'success'],
    ['quote', 'expired', 'warning'],
    ['stock_move', 'cancelled', 'neutral'],
    ['stock_move', 'planned', 'info'],
    ['stock_move', 'done', 'success'],
    ['crm', 'closed', 'neutral'],
    ['crm', 'lost', 'neutral'],
    ['crm', 'incoming', 'info'],
    ['crm', 'running', 'info'],
    ['crm', 'won', 'success'],
  ] as const)('maps %s/%s to %s', (entity, value, tone) => {
    expect(statusTone(entity, value)).toBe(tone)
  })

  it('keeps overdue distinct from cancelled and unknown values stay neutral', () => {
    expect(statusTone('invoice', 'overdue')).toBe('warning')
    expect(statusTone('invoice', 'cancelled')).toBe('neutral')
    expect(statusTone('stock_move', 'done')).toBe('success')
    expect(statusTone('other', 'paid')).toBe('neutral')
    expect(statusTone('invoice', 'not-a-status')).toBe('neutral')
    expect(statusTone('invoice', '')).toBe('neutral')
    // No cross-entity leakage: a tone for one entity never implies another.
    expect(statusTone('quote', 'paid')).toBe('neutral')
    expect(statusTone('stock_move', 'overdue')).toBe('neutral')
    expect(statusTone('crm', 'done')).toBe('neutral')
  })
})

describe('StatusBadge', () => {
  it('renders the localized value with the mapped tone', () => {
    const { rerender } = render(<StatusBadge entity="invoice" value="overdue" />)
    const badge = screen.getByText('overdue').closest('[data-tone]')!
    expect(badge).toHaveAttribute('data-tone', 'warning')
    rerender(<StatusBadge entity="stock_move" value="done" />)
    expect(screen.getByText('done').closest('[data-tone]')).toHaveAttribute('data-tone', 'success')
    rerender(<StatusBadge entity="invoice" value="cancelled" />)
    expect(screen.getByText('cancelled').closest('[data-tone]')).toHaveAttribute('data-tone', 'neutral')
  })

  it('renders unknown values neutrally and missing values as nothing', () => {
    const { container } = render(<StatusBadge entity="invoice" value="not-a-status" />)
    expect(screen.getByText('not-a-status').closest('[data-tone]')).toHaveAttribute('data-tone', 'neutral')
    const { container: empty } = render(<StatusBadge entity="invoice" value="" />)
    expect(empty).toBeEmptyDOMElement()
    expect(container).not.toBeEmptyDOMElement()
  })
})
