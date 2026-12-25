import { describe, expect, it, vi } from 'vitest'
import { behaviorRegistry } from '@eerp/core-front'
import { fillFromCustomer } from './customer_onchange'
import './sale_views'

describe('Customer on_change', () => {
  it("patches the draft with the contact's address and payment method", async () => {
    const answer = { customer_address_city: 'Toulouse', payment_method: 'Bank transfer' }
    const action = vi.fn(async () => answer)
    expect(await fillFromCustomer({ customer_id: 'c1' }, { action })).toEqual(answer)
    expect(action).toHaveBeenCalledWith('onchange', { customer_id: 'c1' })
  })

  it('does nothing when the customer is cleared or without a server', async () => {
    const action = vi.fn()
    expect(await fillFromCustomer({ customer_id: null }, { action })).toBeUndefined()
    expect(await fillFromCustomer({ customer_id: 'c1' }, {})).toBeUndefined()
    expect(action).not.toHaveBeenCalled()
  })

  it.each(['quote', 'invoice'])('%s fires it on the Customer only', (entity) => {
    expect(behaviorRegistry.onChangeFor(entity).map((h) => h.onChange)).toEqual([['customer_id']])
  })
})
