import { describe, expect, it, vi } from 'vitest'
import { behaviorRegistry } from '@eerp/core-front'
import { previewLine } from './line_onchange'
import './sale_views'

describe('line on_change preview', () => {
  it('asks Go for the variant and keeps only the line columns it answers', async () => {
    const action = vi.fn(async () => ({ unit_price: 10, total: 12, subtotal: 10, unit: 'kg', other: 'x' }))
    const patch = await previewLine({ invoice_id: 'i1', variant_id: 'v1', quantity: 1 }, { action }, 'invoice_id')
    expect(action).toHaveBeenCalledWith('onchange', { invoice_id: 'i1', variant_id: 'v1', quantity: 1, uom_id: null })
    expect(patch).toEqual({ unit_price: 10, total: 12, subtotal: 10, unit: 'kg' })
  })

  it.each([
    [{ invoice_id: 'i1' }, { action: vi.fn() }],
    [{ variant_id: 'v1' }, {}],
  ])('does nothing without a variant or a server (%o)', async (draft, ctx) => {
    expect(await previewLine(draft, ctx, 'invoice_id')).toBeUndefined()
  })

  it.each(['sale_line', 'quote_line'])('%s reloads on variant, quantity and unit', (entity) => {
    expect(behaviorRegistry.onChangeFor(entity).find((h) => h.name === `${entity}.preview`)?.onChange).toEqual([
      'variant_id',
      'quantity',
      'uom_id',
    ])
  })
})
