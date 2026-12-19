import { describe, expect, it } from 'vitest'
import { relatedIds } from './highlight'

describe('relatedIds', () => {
  it('walks every ancestor and descendant, never siblings, and survives a cycle', () => {
    const links = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 's'], ['p', 'a'], ['x', 'y'], ['d', 'b']] as const
    expect([...relatedIds('b', links)].sort()).toEqual(['a', 'b', 'c', 'd', 'p'])
    expect([...relatedIds('z', links)]).toEqual(['z'])
  })
})
