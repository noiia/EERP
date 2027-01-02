import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { GraphField, GraphFieldDraft } from '../api/graph'
import { CalcFieldDialog, CalcFieldsPanel } from './graph-calc-fields'

const field: GraphField = { id: 'f1', key: 'calc_margin_ab12', label: 'Margin', formula: 'price - cost', roles: ['sales', 'admin'], dated: true }

describe('CalcFieldsPanel', () => {
  it('hides the Variables bloc when the host has no calculated-field support', () => {
    const onAddWidget = vi.fn()
    render(<CalcFieldsPanel fields={[field]} onAddWidget={onAddWidget} onEdit={vi.fn()} onDelete={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '+ Add widget' }))
    expect(onAddWidget).toHaveBeenCalled()
    expect(screen.queryByText('Variables')).toBeNull()
  })

  it('edits a field from the keyboard: the label is focusable and Enter/Space open it', () => {
    const onEdit = vi.fn()
    render(<CalcFieldsPanel fields={[field]} onAddWidget={vi.fn()} onAdd={vi.fn()} onEdit={onEdit} onDelete={vi.fn()} />)
    const label = screen.getByRole('button', { name: 'Margin' })
    expect(label).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(label, { key: 'Enter' })
    expect(onEdit).toHaveBeenCalledWith(field)
    fireEvent.keyDown(label, { key: ' ' })
    expect(onEdit).toHaveBeenCalledTimes(2)
  })

  it('keying the delete button does not edit the field', () => {
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(<CalcFieldsPanel fields={[field]} onAddWidget={vi.fn()} onAdd={vi.fn()} onEdit={onEdit} onDelete={onDelete} />)
    const deleteButton = screen.getByLabelText('Delete field')
    fireEvent.keyDown(deleteButton, { key: 'Enter' })
    fireEvent.keyDown(deleteButton, { key: ' ' })
    expect(onEdit).not.toHaveBeenCalled()
    // The button itself still deletes on activation (its click).
    fireEvent.click(deleteButton)
    expect(onDelete).toHaveBeenCalledWith(field)
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('lists the fields: a click edits one, its × deletes it without editing', () => {
    const onAdd = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(<CalcFieldsPanel fields={[field]} onAddWidget={vi.fn()} onAdd={onAdd} onEdit={onEdit} onDelete={onDelete} />)
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }))
    expect(onAdd).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Margin' }).getAttribute('title')).toBe('price - cost')
    fireEvent.click(screen.getByText('Margin'))
    expect(onEdit).toHaveBeenCalledWith(field)
    fireEvent.click(screen.getByLabelText('Delete field')) // shown on hover only
    expect(onDelete).toHaveBeenCalledWith(field)
    expect(onEdit).toHaveBeenCalledTimes(1)
  })
})

describe('CalcFieldDialog: closing focus', () => {
  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open field dialog
        </button>
        <CalcFieldDialog
          open={open}
          numberFieldNames={[]}
          onClose={() => setOpen(false)}
          onSubmit={async () => null}
        />
      </>
    )
  }

  it('returns focus to the opener when cancelled', async () => {
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open field dialog' })
    opener.focus()
    fireEvent.click(opener)
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(opener)
  })
})

describe('CalcFieldDialog', () => {
  it('creates a field: a key from the label, the formula built from the chips, trimmed roles', async () => {
    const onSubmit = vi.fn<(d: GraphFieldDraft) => Promise<string | null>>(async () => null)
    render(<CalcFieldDialog open numberFieldNames={['price', 'cost']} onClose={vi.fn()} onSubmit={onSubmit} />)
    expect(screen.getByText('Add calculated field')).toBeTruthy()
    const add = screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement
    expect(add.disabled).toBe(true) // no label, no formula
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: ' Gross profit! ' } })
    fireEvent.click(screen.getByText('price'))
    fireEvent.change(screen.getByLabelText('Formula'), { target: { value: 'price -' } })
    fireEvent.click(screen.getByText('cost'))
    fireEvent.change(screen.getByLabelText(/Roles allowed/), { target: { value: 'sales, , admin ' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(add)
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    const draft = onSubmit.mock.calls[0]![0]
    expect(draft).toMatchObject({ label: 'Gross profit!', formula: 'price - cost', roles: ['sales', 'admin'], dated: true })
    expect(draft.key).toMatch(/^calc_gross_profit_[a-z0-9]{1,4}$/)
  })

  it('a label with no letters still gets a key', async () => {
    const onSubmit = vi.fn<(d: GraphFieldDraft) => Promise<string | null>>(async () => null)
    render(<CalcFieldDialog open numberFieldNames={[]} onClose={vi.fn()} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: '!!!' } })
    fireEvent.change(screen.getByLabelText('Formula'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(onSubmit.mock.calls[0]![0].key).toMatch(/^calc_field_/))
  })

  it('edits a field under its own key, and shows a refusal', async () => {
    const onSubmit = vi.fn<(d: GraphFieldDraft) => Promise<string | null>>(async () => 'Unknown field: cost')
    const onClose = vi.fn()
    render(<CalcFieldDialog open initial={field} numberFieldNames={[]} onClose={onClose} onSubmit={onSubmit} />)
    expect(screen.getByText('Edit calculated field')).toBeTruthy()
    expect((screen.getByLabelText(/Roles allowed/) as HTMLInputElement).value).toBe('sales, admin')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Unknown field: cost')).toBeTruthy()
    expect(onSubmit.mock.calls[0]![0].key).toBe('calc_margin_ab12')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
  })
})
