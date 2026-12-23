import { describe, expect, it } from 'vitest'
import type { FieldDescriptor } from './descriptor'
import { isServerSortable, orderFromSortModel, sortModelFromOrder } from './list-sort'

const fields = new Map<string, FieldDescriptor>([
  ['number', { name: 'number', label: 'Number', type: 'text' }],
  ['total', { name: 'total', label: 'Total', type: 'number' }],
  ['customer_id', { name: 'customer_id', label: 'Customer', type: 'relation', relation: { entity: 'contact', kind: 'many2one' } }],
  ['lines', { name: 'lines', label: 'Lines', type: 'relation', relation: { entity: 'sale_line', kind: 'one2many', inverseField: 'invoice_id' } }],
  ['margin', { name: 'margin', label: 'Margin', type: 'number', compute: 'x.margin', store: false }],
])

describe('list sort', () => {
  it('builds order= from the grid model, many2one by label', () => {
    expect(
      orderFromSortModel(
        [{ field: 'total', sort: 'asc' }, { field: 'customer_id', sort: 'desc' }],
        fields,
      ),
    ).toBe('total,-customer_id:contact.name')
  })

  it('drops columns Go cannot sort and answers undefined for none', () => {
    expect(orderFromSortModel([{ field: 'lines', sort: 'asc' }, { field: 'margin', sort: 'desc' }], fields)).toBeUndefined()
    expect(isServerSortable(fields.get('number')!)).toBe(true)
  })

  it('reads order= back, ignoring labels and unknown fields', () => {
    expect(sortModelFromOrder('-number,customer_id:contact.name,nope', fields)).toEqual([
      { field: 'number', sort: 'desc' },
      { field: 'customer_id', sort: 'asc' },
    ])
    expect(sortModelFromOrder(null, fields)).toEqual([])
  })
})
