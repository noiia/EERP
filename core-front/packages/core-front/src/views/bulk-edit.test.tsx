import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ViewDescriptor } from './descriptor'
import { bulkValues, BulkEditDialog, isBulkEditable } from './bulk-edit'

const descriptor: ViewDescriptor = {
  entity: 'sale_tax',
  viewType: 'tree',
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'rank', label: 'Rank', type: 'number', widget: 'int' },
    { name: 'total', label: 'Total', type: 'number', readOnly: true },
    { name: 'lines', label: 'Lines', type: 'relation', relation: { entity: 'x', kind: 'one2many', inverseField: 'y' } },
  ],
}
const rows = [
  { id: 'a', name: 'VAT', rank: 0 },
  { id: 'b', name: 'Parcel', rank: 3 },
]

describe('bulk edit', () => {
  it('offers only plain writable columns', () => {
    expect(descriptor.fields.filter(isBulkEditable).map((f) => f.name)).toEqual(['name', 'rank'])
  })

  it('computes one value, a shift keeping gaps, or one value per row', () => {
    expect([...bulkValues(rows, 'rank', 'same', 5, 0, {})]).toEqual([['a', 5], ['b', 5]])
    expect([...bulkValues(rows, 'rank', 'same', undefined, 2, {})]).toEqual([['a', 2], ['b', 5]])
    expect([...bulkValues(rows, 'rank', 'each', undefined, 0, { a: 0, b: 7 })]).toEqual([['b', 7]])
    expect(bulkValues(rows, 'rank', 'same', '', 0, {}).size).toBe(0)
  })

  it('shifts every rank with +, saves one update per row and lists refused rows', async () => {
    const update = vi.fn(async (id: string, patch: Record<string, unknown>) => {
      if (id === 'b') throw new Error('refused')
      return { ...rows.find((r) => r.id === id)!, ...patch }
    })
    const onSaved = vi.fn()
    const onClose = vi.fn()
    render(<BulkEditDialog descriptor={descriptor} rows={rows} update={update} onClose={onClose} onSaved={onSaved} />)
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Field' }))
    fireEvent.click(screen.getByRole('option', { name: 'Rank' }))
    fireEvent.click(screen.getByRole('button', { name: 'Increase Rank' }))
    fireEvent.click(screen.getByRole('button', { name: 'Increase Rank' }))
    expect(screen.getByText('Each value shifted by +2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([{ id: 'a', name: 'VAT', rank: 2 }]))
    expect(update).toHaveBeenCalledWith('b', { rank: 5 })
    expect(onClose).not.toHaveBeenCalled()
    expect(await screen.findByText('Not saved: Parcel')).toBeInTheDocument()
  })

  it('edits one value per row', async () => {
    const update = vi.fn(async (id: string, patch: Record<string, unknown>) => ({ id, ...patch }))
    const onClose = vi.fn()
    render(<BulkEditDialog descriptor={descriptor} rows={rows} update={update} onClose={onClose} onSaved={vi.fn()} />)
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Field' }))
    fireEvent.click(screen.getByRole('option', { name: 'Rank' }))
    fireEvent.click(screen.getByRole('button', { name: 'One value per record' }))
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Parcel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith('b', { rank: 2 })
  })
})
