import { registerOnChange, type DraftRecord, type OnChangeContext } from '@eerp/core-front'

// Choosing a quote's or invoice's Customer copies the contact's billing address
// and default payment method: Go's preview (customer_onchange.go) answers them
// under the document's own column names, writing nothing. They stay editable.
export async function fillFromCustomer(draft: Readonly<DraftRecord>, ctx: OnChangeContext) {
  if (!draft.customer_id || !ctx.action) return
  return (await ctx.action('onchange', { customer_id: draft.customer_id })) as Partial<DraftRecord>
}

for (const entity of ['quote', 'invoice']) {
  registerOnChange({ entity, name: `${entity}.customer`, onChange: ['customer_id'], handler: fillFromCustomer })
}
