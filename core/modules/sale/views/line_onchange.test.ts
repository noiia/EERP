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

  it.each(['sale_line', 'quote_line'])('%s reloads on variant, quantity, unit and chosen taxes', (entity) => {
    expect(behaviorRegistry.onChangeFor(entity).find((h) => h.name === `${entity}.preview`)?.onChange).toEqual([
      'variant_id',
      'quantity',
      'uom_id',
      'tax_ids',
    ])
  })

  it("fills a new line's taxes with its variant's, then prices with the ones picked", async () => {
    const vat = { id: 't1', name: 'VAT' }
    const action = vi.fn(async () => ({ total: 12, tax_ids: [vat] }))
    const first = await previewLine({ invoice_id: 'i1', variant_id: 'v1', quantity: 1 }, { action }, 'invoice_id')
    expect(first).toEqual({ total: 12, tax_ids: [vat], tax_ids_variant: 'v1' })

    // The user removed VAT: the same variant keeps the pick and sends it.
    action.mockResolvedValueOnce({ total: 10, tax_ids: [] })
    const picked = await previewLine(
      { invoice_id: 'i1', variant_id: 'v1', quantity: 1, tax_ids: [], tax_ids_variant: 'v1' },
      { action },
      'invoice_id',
    )
    expect(action).toHaveBeenLastCalledWith('onchange', { invoice_id: 'i1', variant_id: 'v1', quantity: 1, uom_id: null, tax_ids: [] })
    expect(picked).toEqual({ total: 10 })

    // Another variant: its own taxes again.
    await previewLine({ invoice_id: 'i1', variant_id: 'v2', quantity: 1, tax_ids: [], tax_ids_variant: 'v1' }, { action }, 'invoice_id')
    expect(action).toHaveBeenLastCalledWith('onchange', { invoice_id: 'i1', variant_id: 'v2', quantity: 1, uom_id: null })
  })

  it("never touches a saved line's taxes", async () => {
    const action = vi.fn(async () => ({ total: 12, tax_ids: [{ id: 't1' }] }))
    expect(await previewLine({ id: 'l1', variant_id: 'v1', tax_ids: [] }, { action }, 'invoice_id')).toEqual({ total: 12 })
    expect(action).toHaveBeenCalledWith('onchange', { invoice_id: undefined, variant_id: 'v1', quantity: undefined, uom_id: null })
  })
})
