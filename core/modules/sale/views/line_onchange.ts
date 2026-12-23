import { registerOnChange, type DraftRecord, type OnChangeContext } from '@eerp/core-front'

// A line's form, invoice or quote, reloads what depends on its variant when the
// variant, quantity or unit changes: Go's preview (onchange.go) answers the
// name, unit, price (price lists), price list and totals a save would store,
// writing nothing — so the wizard shows the real figures before Save.
const PREVIEW_KEYS = ['variant_name', 'uom_id', 'unit', 'unit_price', 'price_list_id', 'subtotal', 'total'] as const

export async function previewLine(draft: Readonly<DraftRecord>, ctx: OnChangeContext, parent: 'invoice_id' | 'quote_id') {
  if (!draft.variant_id || !ctx.action) return
  const answer = await ctx.action('onchange', {
    [parent]: draft[parent],
    variant_id: draft.variant_id,
    quantity: draft.quantity,
    uom_id: draft.uom_id ?? null,
  })
  const patch: Partial<DraftRecord> = {}
  for (const key of PREVIEW_KEYS) if (key in answer) patch[key] = answer[key]
  return patch
}

for (const [entity, parent] of [['sale_line', 'invoice_id'], ['quote_line', 'quote_id']] as const) {
  registerOnChange({
    entity,
    name: `${entity}.preview`,
    onChange: ['variant_id', 'quantity', 'uom_id'],
    handler: (draft, ctx) => previewLine(draft, ctx, parent),
  })
}
