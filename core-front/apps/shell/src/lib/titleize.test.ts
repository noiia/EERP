import { describe, expect, it } from 'vitest'
import { titleize } from './titleize'

describe('titleize', () => {
  it('capitalises slug words', () => {
    expect(titleize('crm')).toBe('Crm')
    expect(titleize('stock_manager')).toBe('Stock Manager')
    expect(titleize('product-variant')).toBe('Product Variant')
    expect(titleize('')).toBe('')
  })
})
