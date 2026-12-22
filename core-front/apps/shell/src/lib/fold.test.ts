import { describe, expect, it } from 'vitest'
import { fold } from './fold'

describe('fold', () => {
  it('lowercases and strips accents', () => {
    expect(fold('Crème BRÛLÉE')).toBe('creme brulee')
    expect(fold('École')).toBe('ecole')
    expect(fold('Sale')).toBe('sale')
  })
})
